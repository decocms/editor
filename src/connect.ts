// OAuth 2.1 in front of /mcp (workers-oauth-provider: dynamic client registration, PKCE), so any MCP client connects
// with the person's own login: Claude Desktop, Claude Code, Cursor, and deco Studio itself.
// /authorize signs the person in with deco Studio (the same login as the app) and asks for consent. The grant's props
// carry only a session id: that session (in KV) holds the person's Studio tokens, which never leave the Worker.
import { AuthorizationError, OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { Hono } from "hono";
import { acceptedSession, freshSession, shareSession } from "./auth";
import type { Env } from "./env";
import { handleMcp, type NoGrant } from "./mcp";
import { page } from "./page";
import { signInLink } from "./renew";
import { escapeHtml, randomId, sameOrigin, type Session } from "./session";
import { StudioError } from "./studio";

export const SCOPE = "sites";

export interface GrantProps {
  email: string;
  /** KV `session:<sid>`: this grant's record of the person's Studio login. */
  sid: string;
}

const providers = new Map<string, OAuthProvider<Env>>();
/** One provider per origin, so production, previews and local dev each are their own resource. */
export function providerFor(origin: string, defaultHandler: ExportedHandler<Env>) {
  let p = providers.get(origin);
  if (!p) {
    p = new OAuthProvider<Env>({
      apiRoute: "/mcp",
      apiHandler: {
        fetch: async (req: Request, env: Env, ctx: ExecutionContext) => {
          const props = (ctx as ExecutionContext & { props?: GrantProps }).props;
          if (!props?.sid) return handleMcp(req, env, null);
          const origin = new URL(req.url).origin;
          const none: NoGrant = { signIn: () => signInLink(env, origin, props), silent: false };
          const session: Session | null = await freshSession(env, origin, props.sid).catch((e: unknown) => {
            if (!(e instanceof StudioError)) throw e;
            none.silent = true;
            return null;
          });
          return handleMcp(req, env, session ? { bearer: session.accessToken } : null, none);
        },
      },
      defaultHandler,
      authorizeEndpoint: "/authorize",
      tokenEndpoint: "/oauth/token",
      clientRegistrationEndpoint: "/oauth/register",
      scopesSupported: [SCOPE, "offline_access"],
      resourceMetadata: { resource: `${origin}/mcp`, authorization_servers: [origin] },
      refreshTokenIdleTTL: 30 * 24 * 60 * 60,
    });
    providers.set(origin, p);
  }
  return p;
}

export const connect = new Hono<{ Bindings: Env }>();

connect.onError((e, c) => {
  if (e instanceof StudioError) return c.text(e.message, 503);
  console.error(e);
  return c.text("Internal Server Error", 500);
});

connect.get("/authorize", async (c) => {
  const url = new URL(c.req.url);
  const session = await acceptedSession(c);
  if (!session) return c.redirect(`/auth/studio/start?next=${encodeURIComponent(url.pathname + url.search)}`);
  try {
    const request = await c.env.OAUTH_PROVIDER.parseAuthRequest(c.req.raw);
    const client = await c.env.OAUTH_PROVIDER.lookupClient(request.clientId);
    return c.html(
      consentPage({
        client: client?.clientName || request.clientId,
        redirectHost: new URL(request.redirectUri).host,
        email: session.email,
        scopes: request.scope,
        q: url.search,
      }),
    );
  } catch (e) {
    if (e instanceof AuthorizationError && e.redirectTo) return c.redirect(e.redirectTo, 302);
    return c.text("Invalid authorization request.", 400);
  }
});

connect.post("/authorize", async (c) => {
  // Only the consent page itself may approve: a same-site page (an SVG on assets.decocms.com) could post with the cookie.
  if (!sameOrigin(c)) return c.text("Invalid authorization request.", 403);
  const session = await acceptedSession(c);
  const form = await c.req.formData();
  const q = String(form.get("q") ?? "");
  if (!session) return c.redirect(`/auth/studio/start?next=${encodeURIComponent(`/authorize${q}`)}`);
  // Rebuild the original authorize request (the provider only parses requests at its authorize endpoint).
  const original = new Request(new URL(`/authorize${q}`, c.req.url), { headers: c.req.raw.headers });
  try {
    const request = await c.env.OAUTH_PROVIDER.parseAuthRequest(original);
    if (form.get("decision") !== "approve") {
      const back = new URL(request.redirectUri);
      back.searchParams.set("error", "access_denied");
      if (request.state) back.searchParams.set("state", request.state);
      return c.redirect(back.toString());
    }
    // The grant gets its own record of the login, so signing out of the browser does not cut the agent off.
    const sid = randomId();
    if (!(await shareSession(c, sid))) return c.redirect(`/auth/studio/start?next=${encodeURIComponent(`/authorize${q}`)}`);
    const client = await c.env.OAUTH_PROVIDER.lookupClient(request.clientId);
    const { redirectTo } = await c.env.OAUTH_PROVIDER.completeAuthorization({
      request,
      userId: session.email,
      metadata: { client: (client?.clientName || request.clientId).slice(0, 80), at: Date.now() },
      scope: request.scope,
      props: { email: session.email, sid } satisfies GrantProps,
    });
    return c.redirect(redirectTo);
  } catch (e) {
    if (e instanceof AuthorizationError && e.redirectTo) return c.redirect(e.redirectTo, 302);
    return c.text("Invalid authorization request.", 400);
  }
});

export interface ConsentView {
  client: string;
  redirectHost: string;
  email: string;
  scopes: string[];
  /** The original authorize query string, posted back so the request can be rebuilt. */
  q: string;
}

export function consentPage(v: ConsentView): string {
  const name = escapeHtml(v.client.slice(0, 80));
  const scopes = v.scopes.length ? escapeHtml(v.scopes.join(", ")) : "";
  return page(
    "Connect to deco Editor",
    `<h1>Connect ${name}?</h1>
<p>${name} will open and edit the v8 sites you can access in deco Studio, as <strong>${escapeHtml(v.email)}</strong>.</p>
<div class="field"><span class="label">Redirects to</span><code class="value">${escapeHtml(v.redirectHost)}</code></div>
${scopes ? `<div class="field"><span class="label">Permissions</span><span class="value">${scopes}</span></div>\n` : ""}<div class="field"><span class="label">Signed in as</span><span class="value">${escapeHtml(v.email)}</span></div>
<form method="post"><input type="hidden" name="q" value="${escapeHtml(v.q)}">
<button class="primary" name="decision" value="approve">Allow</button><button class="outline" name="decision" value="deny">Cancel</button></form>`,
  );
}
