// GET /app: the same MCP app page as the ui://sites/editor resource, served from this Worker's real origin so deco
// Studio can render it with iframe `src` instead of an opaque-origin `srcdoc` (the resource advertises the URL in
// `_meta["deco/appUrl"]`). A real origin lets the nested site preview pass the sites' `frame-ancestors`, which list
// editor.decocms.com. The page still talks to Studio only over postMessage (ext-apps App SDK): no cookies, no tokens.
import bundledHtml from "../dist-mcp/index.html";
import type { Env } from "./env";
import { withEditorOrigin } from "./mcp";
import { studioOrigin } from "./studio";
import { RUM_PATH } from "./rum-schema";

/** The path prefix the page may fetch with a direct ticket (the tools route is below it). */
export const DIRECT_API_PATH = "/api/";

export const STUDIO_ORIGINS = ["https://studio.decocms.com", "https://studio-stg.decocms.com"];
/** Read by web/host-transport.ts (same name there). */
export const STUDIO_ORIGINS_META = "deco-studio-origins";

/** The Studio origins allowed to embed the page (frame-ancestors) and to talk to it (web/host-transport.ts). */
export function studioOrigins(env: Pick<Env, "STUDIO_ORIGIN">): string[] {
  return [...new Set([...STUDIO_ORIGINS, studioOrigin(env)])];
}

/**
 * A site's preview is on the host its project names (previewServerUrl or productionUrl), often the store's own domain
 * (acme.vtex.app), which no fixed list can know. This page is served before the site is known and a CSP cannot be
 * widened later, so it allows any https frame. The srcdoc resource keeps `FRAME_DOMAINS` (Studio's csp-injector takes
 * hosts and *.wildcards, plus `https:` for frame-src).
 */
export const APP_FRAME_SRC = "https:";

/**
 * The CSP deco Studio injects into a srcdoc MCP app (packages/shared/src/mcp-apps/csp-injector.ts), plus frame-ancestors
 * and three connections to this Worker's own origin: a WebSocket (the watch channel, src/cms/watch.ts), POST /rum (the
 * flow timings, src/rum.ts) and `/api/` (saves and publishes with a direct ticket, src/cms/direct-ticket.ts; the
 * ticket itself, like every other call, comes through Studio's proxy). No other origin is allowed.
 */
export function appPageCsp(ancestors: string[], origin: string): string {
  return [
    "default-src 'none'",
    "script-src 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval'",
    "style-src 'unsafe-inline'",
    "img-src * data: blob:",
    "media-src * data: blob:",
    "font-src data:",
    `connect-src ${origin.replace(/^http/, "ws")} ${origin}${RUM_PATH} ${origin}${DIRECT_API_PATH}`,
    `frame-src ${APP_FRAME_SRC}`,
    "worker-src blob:",
    "form-action 'none'",
    "base-uri 'none'",
    `frame-ancestors ${ancestors.join(" ")}`,
  ].join("; ");
}

export function appPage(request: Request, env: Pick<Env, "STUDIO_ORIGIN">): Response {
  const ancestors = studioOrigins(env);
  const meta = `<meta name="${STUDIO_ORIGINS_META}" content="${ancestors.join(" ").replace(/[^a-z0-9:/.\-\[\] ]/gi, "")}">`;
  const html = withEditorOrigin(bundledHtml as unknown as string, new URL(request.url).origin).replace(/<head(\s[^>]*)?>/i, (m) => `${m}${meta}`);
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": appPageCsp(ancestors, new URL(request.url).origin),
      "cache-control": "no-cache",
      "x-content-type-options": "nosniff",
      "referrer-policy": "strict-origin-when-cross-origin",
    },
  });
}
