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

/** `js` must already escape `</script` (it goes inline in the bundle). */
export function mcpAppPages(template: string, js: string, css: string): { bundle: string; shell: string } {
  return {
    bundle: fill(fill(template, CSS_SLOT, `<style>${css}</style>`), APP_SLOT, `<script type="module">${js}</script>`),
    shell: fill(fill(template, CSS_SLOT, `<link rel="stylesheet" href="${APP_CSS_PATH}">`), APP_SLOT, `<script type="module" src="${APP_JS_PATH}"></script>`),
  };
}
