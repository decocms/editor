// The two pages of the MCP app, from one template (web/mcp.html), written by scripts/build.ts:
// - the resource (ui://sites/editor, dist-mcp/index.html): a srcdoc page with no origin, so one self-contained file;
// - the /app shell (src/app-page.ts, dist-mcp/app.html): the same page with the code and CSS as files under
//   APP_ASSETS_PATH, which src/app-page.ts also allows in its CSP.

/** Where the /app page's code and CSS live (dist/app-assets); a trailing slash: a path prefix in CSP. */
export const APP_ASSETS_PATH = "/app-assets/";
export const APP_JS_PATH = `${APP_ASSETS_PATH}mcp-app.js`;
export const APP_CSS_PATH = `${APP_ASSETS_PATH}mcp-app.css`;

const CSS_SLOT = "<style><!-- CSS --></style>";
const APP_SLOT = "<!-- APP -->";

/** Replaces the one slot, or throws: a template without it would ship a page without its code or CSS. */
function fill(template: string, slot: string, value: string): string {
  if (!template.includes(slot)) throw new Error(`web/mcp.html: placeholder ${slot} not found`);
  return template.replace(slot, () => value);
}

/** sessionStorage key of the shell's one reload when its code does not load (value: the time of that reload). */
export const APP_RETRY_KEY = `deco-app-retry:${APP_JS_PATH}`;
/** A reload older than this is forgotten: a later failure in the same tab reloads once more. */
const APP_RETRY_MS = 60_000;

/**
 * The shell's code may not load (a network error, a deploy between the shell and its file). The script's onerror
 * reloads the page once; if it already did (or sessionStorage is not available, so no loop), it writes one line into
 * #root instead of a blank frame. Inline: the page's CSP allows 'unsafe-inline'. A failed CSS does not block the app,
 * so the stylesheet has no handler.
 */
const APP_ONERROR =
  `try{var k='${APP_RETRY_KEY}',t=+sessionStorage.getItem(k)||0;if(Date.now()-t>${APP_RETRY_MS}){sessionStorage.setItem(k,String(Date.now()));location.reload();return}}catch(_){}` +
  `var r=document.getElementById('root');if(r)r.textContent=/^pt/i.test(navigator.language)?'Não foi possível carregar o editor. Recarregue a página.':'Could not load the editor. Reload the page.'`;

/** `js` must already escape `</script` (it goes inline in the bundle). */
export function mcpAppPages(template: string, js: string, css: string): { bundle: string; shell: string } {
  return {
    bundle: fill(fill(template, CSS_SLOT, `<style>${css}</style>`), APP_SLOT, `<script type="module">${js}</script>`),
    shell: fill(fill(template, CSS_SLOT, `<link rel="stylesheet" href="${APP_CSS_PATH}">`), APP_SLOT, `<script type="module" src="${APP_JS_PATH}" onerror="${APP_ONERROR}"></script>`),
  };
}

/** The editor's own Deco Analytics (heatmap, errors): its collector, and the public key's shape (`?k=`, not a secret). */
export const ANALYTICS_SCRIPT = "https://analytics.deco.site/_dq/a.js";
export const ANALYTICS_COLLECT = "https://analytics.deco.site/_dq/e";

/** The page with the analytics tag, when the build has a key (EDITOR_ANALYTICS_SITE); unchanged without one. */
export function withAnalytics(html: string, key: string | undefined): string {
  if (!key) return html;
  if (!/^dq_[A-Za-z0-9_-]{22}$/.test(key)) throw new Error("EDITOR_ANALYTICS_SITE is not a Deco Analytics key");
  return fill(html, "</head>", `<script async src="${ANALYTICS_SCRIPT}?k=${key}"></script></head>`);
}
