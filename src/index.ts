import { Hono } from "hono";
import { api } from "./api";
import { appPage } from "./app-page";
import { auth } from "./auth";
import { connect, providerFor } from "./connect";
import type { Env } from "./env";
import { handleMcp } from "./mcp";
import { renew } from "./renew";
import { handleRum, scheduledRum } from "./rum";
import { RUM_PATH } from "./rum-schema";

export { CmsSite } from "./cms/site-object";

const app = new Hono<{ Bindings: Env }>();

app.route("/auth", auth);
app.route("/auth", renew);
app.route("/api", api);
app.route("/", connect);
// The MCP app page on this origin, for hosts that render it with iframe src (see src/app-page.ts).
app.get("/app", (c) => appPage(c.req.raw, c.env));
app.get("/.well-known/health", (c) => c.json({ ok: true }));
// The editor's RUM: the page's flow timings, to D1 (src/rum.ts).
app.post(RUM_PATH, (c) => handleRum(c.req.raw, c.env, c.executionCtx));

// Everything else is the SPA (assets with single-page-application fallback).
app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

const appHandler: ExportedHandler<Env> = { fetch: (request, env, ctx) => app.fetch(request, env, ctx) };

// /mcp goes through the OAuth provider (src/connect.ts); so do /authorize, /oauth/* and the discovery documents.
export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(request.url);
    if (url.protocol === "http:" && !/^(127\.0\.0\.1|localhost|\[::1\])$/.test(url.hostname)) {
      url.protocol = "https:";
      return Response.redirect(url.toString(), 301);
    }
    if (url.pathname.startsWith("//")) return new Response("not found", { status: 404 });
    // RFC 9728 path-suffixed form some clients (deco Studio) probe first: same document as
    // /.well-known/oauth-protected-resource/mcp. Any other /mcp/* path is a JSON 404, never the SPA's HTML.
    if (url.pathname === "/mcp/.well-known/oauth-protected-resource") {
      url.pathname = "/.well-known/oauth-protected-resource/mcp";
      request = new Request(url.toString(), request);
    } else if (url.pathname.startsWith("/mcp/")) {
      return Response.json({ error: "not_found" }, { status: 404 });
    }
    // deco Studio's built-in Editor connection holds no OAuth grant: its proxy sends the viewing person's short-lived
    // app token (x-deco-app-token, verified here with Studio's public key) and x-studio-token, and no Authorization.
    // Such a call skips the OAuth provider; the CMS acts only through the app token, Studio's other routes through
    // x-studio-token, which Studio verifies (src/mcp.ts). A request with Authorization keeps the OAuth path.
    if (url.pathname === "/mcp" && isStudioTokenCall(request)) return handleMcp(request, env, null);
    return providerFor(url.origin, appHandler).fetch(request, env, ctx);
  },
  // The daily cron (wrangler.jsonc triggers): RUM rows older than 30 days go (src/rum.ts). Awaited, so a failed DELETE
  // makes the run fail.
  async scheduled(_controller: ScheduledController, env: Env) {
    const deleted = await scheduledRum(env);
    console.log("rum prune", { deleted });
  },
} satisfies ExportedHandler<Env>;

/** A Studio proxy call authenticated only by Studio's tokens (JWT-shaped app token or x-studio-token) and no Authorization header. */
export function isStudioTokenCall(request: Request): boolean {
  if (request.headers.has("authorization")) return false;
  const jwt = (v: string | null) => !!v && /^[\w-]+\.[\w-]+\.[\w-]+$/.test(v);
  return jwt(request.headers.get("x-studio-token")) || jwt(request.headers.get("x-deco-app-token"));
}
