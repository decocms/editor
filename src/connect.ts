// OAuth 2.1 in front of /mcp (workers-oauth-provider: dynamic client registration, PKCE), so any MCP client connects
// with the person's own login: Claude Desktop, Claude Code, Cursor, and deco Studio itself.
// /authorize signs the person in with deco Studio (the same login as the app) and asks for consent. The grant's props
// carry only a session id: that session (in KV) holds the person's Studio tokens, which never leave the Worker.
import { AuthorizationError, OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { Hono } from "hono";
import { freshSession } from "./auth";
import type { Env } from "./env";
import { handleMcp } from "./mcp";
import { escapeHtml, randomId, readSession, writeSessionKv } from "./session";

export const SCOPE = "sites";

export interface GrantProps {
  email: string;
  /** KV `session:<sid>`: this grant's own copy of the person's Studio tokens. */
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
          const session = props?.sid ? await freshSession(env, new URL(req.url).origin, props.sid) : null;
          return handleMcp(req, env, session ? { bearer: session.accessToken } : null);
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

connect.get("/authorize", async (c) => {
  const url = new URL(c.req.url);
  const found = await readSession(c);
  if (!found) return c.redirect(`/auth/studio/start?next=${encodeURIComponent(url.pathname + url.search)}`);
  try {
    const request = await c.env.OAUTH_PROVIDER.parseAuthRequest(c.req.raw);
    const client = await c.env.OAUTH_PROVIDER.lookupClient(request.clientId);
    const name = escapeHtml((client?.clientName || request.clientId).slice(0, 80));
    const redirectHost = escapeHtml(new URL(request.redirectUri).host);
    return c.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Connect to deco Editor</title><link rel="stylesheet" href="/app.css"></head>
<body><div class="center"><h1>Connect ${name}?</h1>
<p class="muted">${name} (${redirectHost}) will open and edit the v8 sites you can access in deco Studio, as <strong>${escapeHtml(found.session.email)}</strong>.</p>
<form method="post" style="display:flex;gap:8px;margin-top:24px"><input type="hidden" name="q" value="${escapeHtml(url.search)}">
<button class="primary" name="decision" value="approve">Allow</button><button name="decision" value="deny">Cancel</button></form></div></body></html>`);
  } catch (e) {
    if (e instanceof AuthorizationError && e.redirectTo) return c.redirect(e.redirectTo, 302);
    return c.text("Invalid authorization request.", 400);
  }
});

connect.post("/authorize", async (c) => {
  const found = await readSession(c);
  const form = await c.req.formData();
  const q = String(form.get("q") ?? "");
  if (!found) return c.redirect(`/auth/studio/start?next=${encodeURIComponent(`/authorize${q}`)}`);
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
    // The grant gets its own copy of the Studio tokens, so signing out of the browser does not cut the agent off.
    const sid = randomId();
    await writeSessionKv(c.env, sid, found.session);
    const client = await c.env.OAUTH_PROVIDER.lookupClient(request.clientId);
    const { redirectTo } = await c.env.OAUTH_PROVIDER.completeAuthorization({
      request,
      userId: found.session.email,
      metadata: { client: (client?.clientName || request.clientId).slice(0, 80), at: Date.now() },
      scope: request.scope,
      props: { email: found.session.email, sid } satisfies GrantProps,
    });
    return c.redirect(redirectTo);
  } catch (e) {
    if (e instanceof AuthorizationError && e.redirectTo) return c.redirect(e.redirectTo, 302);
    return c.text("Invalid authorization request.", 400);
  }
});
