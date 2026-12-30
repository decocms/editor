// GET /app: the same MCP app page as the ui://sites/editor resource, served from this Worker's real origin so deco
// Studio can render it with iframe `src` instead of an opaque-origin `srcdoc` (the resource advertises the URL in
// `_meta["deco/appUrl"]`). A real origin lets the nested site preview pass the sites' `frame-ancestors`, which list
// editor.decocms.com. The page still talks to Studio only over postMessage (ext-apps App SDK): no cookies, no tokens.
// Unlike the resource (dist-mcp/index.html, one self-contained file for srcdoc), this page is a small shell
// (dist-mcp/app.html) that loads the same code and CSS from /app-assets/ (scripts/build.ts): static assets with an
// ETag, so an open revalidates them (304) instead of downloading them, and V8 reuses its compiled code, which an
// inline script never gets.
import bundledHtml from "../dist-mcp/index.html";
import { APP_ASSETS_PATH } from "./app-assets";
import type { Env } from "./env";
import { withEditorOrigin } from "./mcp";
import { studioOrigin } from "./studio";
import { RUM_PATH } from "./rum-schema";
import { ANALYTICS_COLLECT, ANALYTICS_SCRIPT, analyticsKeyIn } from "./editor-analytics";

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

/** This origin's Studio modules and video encoder (dist/studio-modules, scripts/build.ts); a path prefix in CSP. */
export const STUDIO_MODULES_PREFIX = "/studio-modules/";

export { APP_ASSETS_PATH };

let shell: string | undefined;
/**
 * The shell (dist-mcp/app.html), imported on the first request. If it cannot load, the page is the self-contained
 * resource (dist-mcp/index.html): the same app, only not cached (and not remembered, so the next request tries again).
 * In the Worker it loads: a deploy runs scripts/build.ts first, which writes it (wrangler does not fail without it, so
 * the fallback is what keeps /app working then). Lazy, so a test's mock of the file is in place before the import
 * and CI needs no stub of it.
 */
async function appShell(): Promise<string> {
  if (shell !== undefined) return shell;
  try {
    return (shell = (await import("../dist-mcp/app.html")).default as unknown as string);
  } catch {
    console.warn("app-page: dist-mcp/app.html did not load; /app serves the self-contained bundle (not cached)");
    return bundledHtml as unknown as string;
  }
}

/**
 * The CSP deco Studio injects into a srcdoc MCP app (packages/shared/src/mcp-apps/csp-injector.ts), plus frame-ancestors
 * and two connections to this Worker's own origin: a WebSocket (the watch channel, src/cms/watch.ts) and POST /rum (the
 * flow timings, src/rum.ts). No other fetch is allowed: data still comes only from tool calls that Studio proxies.
 * Scripts and styles may also come from this origin's /app-assets/ (the page's own code and CSS, nothing else).
 * Scripts may also come from this origin's /studio-modules/: the video encoder the app imports on the first video upload
 * (web/editor/optimized-assets.ts); without it the upload skips the compression.
 * With `analytics` (the shell was built with the editor's Deco Analytics key, src/editor-analytics.ts), the collector's
 * script and its beacon too: those two URLs only, and nothing without the key.
 */
export function appPageCsp(ancestors: string[], origin: string, analytics = false): string {
  const assets = `${origin}${APP_ASSETS_PATH}`;
  const dqScript = analytics ? ` ${ANALYTICS_SCRIPT}` : "";
  const dqCollect = analytics ? ` ${ANALYTICS_COLLECT}` : "";
  return [
    "default-src 'none'",
    `script-src 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' ${assets} ${origin}${STUDIO_MODULES_PREFIX}${dqScript}`,
    `style-src 'unsafe-inline' ${assets}`,
    "img-src * data: blob:",
    "media-src * data: blob:",
    "font-src data:",
    `connect-src ${origin.replace(/^http/, "ws")} ${origin}${RUM_PATH}${dqCollect}`,
    `frame-src ${APP_FRAME_SRC}`,
    "worker-src blob:",
    "form-action 'none'",
    "base-uri 'none'",
    `frame-ancestors ${ancestors.join(" ")}`,
  ].join("; ");
}

export async function appPage(request: Request, env: Pick<Env, "STUDIO_ORIGIN">): Promise<Response> {
  const ancestors = studioOrigins(env);
  const origin = new URL(request.url).origin;
  const meta = `<meta name="${STUDIO_ORIGINS_META}" content="${ancestors.join(" ").replace(/[^a-z0-9:/.\-\[\] ]/gi, "")}">`;
  const page = await appShell();
  const html = withEditorOrigin(page, origin).replace(/<head(\s[^>]*)?>/i, (m) => `${m}${meta}`);
  // The page changes with a deploy that changes web/mcp.html and with the origins written into it: its ETag is its hash.
  const etag = `"${await sha256Hex(html)}"`;
  const headers = {
    "content-type": "text/html; charset=utf-8",
    "content-security-policy": appPageCsp(ancestors, origin, analyticsKeyIn(page) !== null),
    "cache-control": "no-cache",
    etag,
    "x-content-type-options": "nosniff",
    "referrer-policy": "strict-origin-when-cross-origin",
  };
  if (etagMatches(request.headers.get("if-none-match"), etag)) return new Response(null, { status: 304, headers });
  return new Response(html, { headers });
}

/** If-None-Match against our ETag, weakly (Cloudflare marks an ETag weak when it compresses the response). */
export function etagMatches(ifNoneMatch: string | null, etag: string): boolean {
  if (!ifNoneMatch) return false;
  const bare = (t: string) => t.trim().replace(/^W\//, "");
  return ifNoneMatch.split(",").some((t) => t.trim() === "*" || bare(t) === bare(etag));
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}
