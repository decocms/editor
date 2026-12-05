// OAuth 2.1 in front of /mcp (workers-oauth-provider: dynamic client registration, PKCE), so any MCP client connects
// with the person's own login: Claude Desktop, Claude Code, Cursor, and deco Studio itself.
// /authorize signs the person in with deco Studio (the same login as the app) and asks for consent. The grant's props
// carry only a session id: that session (in KV) holds the person's Studio tokens, which never leave the Worker.
import { AuthorizationError, OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { Hono } from "hono";
import { freshSession } from "./auth";
import type { Env } from "./env";
import { handleMcp } from "./mcp";
import { escapeHtml, randomId, readSession, sameOrigin, writeSessionKv } from "./session";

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
    return c.html(
      consentPage({
        client: client?.clientName || request.clientId,
        redirectHost: new URL(request.redirectUri).host,
        email: found.session.email,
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

// deco Studio's mark (apps/web/public/favicon.svg in decocms/studio).
const LOGO = `<svg width="40" height="40" viewBox="0 0 200 200" fill="none" xmlns="http://www.w3.org/2000/svg" aria-label="deco"><rect width="200" height="200" rx="40" fill="#D0EC1A"/><path d="M79.8643 161.651C64.1138 161.651 51.606 155.629 44.194 144.974C36.3187 133.856 35.3922 118.106 41.4145 101.429C49.753 79.6558 69.6728 66.2216 93.7618 66.2216H94.2251C94.2251 65.7583 94.2251 65.2951 94.2251 64.3685C93.7618 56.4933 98.8576 49.5445 106.27 47.2283L128.042 38.8898C130.359 37.9633 132.675 37.5 134.991 37.5C141.94 37.5 148.425 41.206 151.668 47.6915L160.47 66.2216C163.249 71.7806 163.249 78.7293 160.007 83.8251C156.764 88.9208 151.668 91.7003 146.109 92.1636C144.719 94.9431 143.793 97.7226 142.403 100.039C139.624 106.524 136.844 113.01 133.601 119.959C121.557 144.974 108.123 161.651 79.8643 161.651Z" fill="#07401A"/><path d="M79.8641 145.438C97.4676 145.438 107.196 137.562 118.777 113.01C125.263 99.5758 130.358 86.1415 136.381 73.1705L143.793 75.4867C145.646 75.95 147.035 75.0235 146.109 73.1705L136.844 55.1037C136.381 53.714 134.528 53.714 133.601 54.1772L111.365 62.5157C109.512 62.979 109.512 64.832 111.365 65.2952L117.851 67.6115C112.292 79.656 105.806 98.186 100.247 109.767C94.2249 122.738 91.4454 131.54 80.7906 131.54C70.1359 131.54 68.7461 123.665 73.3786 112.084C78.4744 98.6493 86.8129 94.9433 96.0779 97.7228C98.8574 94.0168 100.71 88.4578 101.637 83.362C98.8574 82.4355 95.6146 82.4355 92.8351 82.4355C77.5479 82.4355 62.2606 90.3108 55.7751 106.988C48.8263 128.761 56.2383 145.438 79.8641 145.438Z" fill="#D0EC1A"/></svg>`;

// Studio's tokens (packages/ui/src/styles/global.css) and auth layout (AuthSplitLayout + oauth-consent route).
const CONSENT_CSS = `:root{--background:#fefdfb;--foreground:#0a0a09;--sidebar:#faf9f7;--card:#fffffd;--muted:#f5f4f2;--muted-foreground:#676664;--border:#edecea;--ring:#0a0a09;--primary:#0a0a09;--primary-foreground:#fff;--primary-hover:#2a2a28;--secondary-hover:#edecea;--radius:.5rem;color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{--background:oklch(.175 0 0);--foreground:oklch(.96 0 0);--sidebar:oklch(.155 0 0);--card:oklch(.21 0 0);--muted:oklch(.23 0 0);--muted-foreground:oklch(.62 0 0);--border:oklch(.26 0 0);--ring:oklch(.82 0 0);--primary:oklch(.82 0 0);--primary-foreground:oklch(.14 0 0);--primary-hover:oklch(.74 0 0);--secondary-hover:oklch(.3 0 0)}}
*{box-sizing:border-box}html,body{margin:0}
body{min-height:100vh;display:flex;background:var(--background);color:var(--foreground);font-family:"Inter var","Inter",ui-sans-serif,system-ui,sans-serif;-webkit-font-smoothing:antialiased}
main{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;background:var(--sidebar);padding:24px}
.box{width:100%;max-width:440px}.stack{display:flex;flex-direction:column;gap:20px;max-width:384px}
h1{margin:0;font-size:1.25rem;line-height:1.75rem;font-weight:600}
p{margin:0;font-size:.875rem;line-height:1.25rem;color:var(--muted-foreground)}
.field{display:flex;flex-direction:column;gap:4px}.label{font-size:.75rem;color:var(--muted-foreground)}
.value{font-size:.875rem;word-break:break-all}code.value{font-family:"CommitMono",ui-monospace,monospace;font-weight:500}
strong{color:var(--foreground);font-weight:500}
form{display:flex;gap:8px;margin:0}
button{flex:1;height:36px;padding:0 16px;border-radius:var(--radius);font:inherit;font-size:.875rem;font-weight:500;cursor:pointer;transition:background-color .15s,color .15s}
button:focus-visible{outline:2px solid var(--ring);outline-offset:2px}
.outline{order:-1}.primary{background:var(--primary);color:var(--primary-foreground);border:1px solid var(--primary)}.primary:hover{background:var(--primary-hover)}
.outline{background:var(--card);color:var(--foreground);border:1px solid var(--border)}.outline:hover{background:var(--secondary-hover)}`;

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
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Connect to deco Editor</title><style>${CONSENT_CSS}</style></head>
<body><main><div class="box"><div class="stack">${LOGO}
<h1>Connect ${name}?</h1>
<p>${name} will open and edit the v8 sites you can access in deco Studio, as <strong>${escapeHtml(v.email)}</strong>.</p>
<div class="field"><span class="label">Redirects to</span><code class="value">${escapeHtml(v.redirectHost)}</code></div>
${scopes ? `<div class="field"><span class="label">Permissions</span><span class="value">${scopes}</span></div>\n` : ""}<div class="field"><span class="label">Signed in as</span><span class="value">${escapeHtml(v.email)}</span></div>
<form method="post"><input type="hidden" name="q" value="${escapeHtml(v.q)}">
<button class="primary" name="decision" value="approve">Allow</button><button class="outline" name="decision" value="deny">Cancel</button></form></div></div></main></body></html>`;
}
