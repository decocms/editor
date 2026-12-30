// The editor's own Deco Analytics (decocms/analytics): the heatmap of the editor's screens (clicks anchored to the
// `data-fs-editor-*` regions, rage, dead and error clicks) and its errors, to find where people get stuck. Off unless
// the build has the site's key: `EDITOR_ANALYTICS_SITE=dq_… bun run build` (scripts/build.ts). The build then writes
// the key into the standalone page (dist/index.html) and the /app shell (dist-mcp/app.html) as a <meta>, never into
// the srcdoc resource. web/analytics.ts reads it and loads the script; src/app-page.ts widens the /app CSP only when
// the shell has it.
// The editor is not on deco's CDN, so the collector cannot know it from the `Host` of its requests: it is a "site we
// do not host" (decocms/analytics docs/CONFIG.md), known by its public key in the script URL (`?k=`). The beacon goes
// to the script's own origin (`/_dq/e`), cross-origin, as text/plain (no preflight).
// Browser-safe, no I/O.

/** The collector (decocms/analytics README, "Where it runs"). */
export const ANALYTICS_ORIGIN = "https://analytics.decocdn.com";
export const ANALYTICS_SCRIPT = `${ANALYTICS_ORIGIN}/_dq/a.js`;
export const ANALYTICS_COLLECT = `${ANALYTICS_ORIGIN}/_dq/e`;
/** The <meta> that carries the key in a page. */
export const ANALYTICS_META = "deco-editor-analytics";
/** The collector's key shape (decocms/analytics shared/contract.ts KEY_SHAPE). */
export const ANALYTICS_KEY = /^dq_[A-Za-z0-9_-]{22}$/;

/** The key, or null when the value is not one. */
export function analyticsKey(value: string | null | undefined): string | null {
  const v = value?.trim();
  return v && ANALYTICS_KEY.test(v) ? v : null;
}

/** The build's key: null when the variable is not set; a set value that is not a key stops the build, so a typo is not
 *  a heatmap that is silently off. */
export function buildAnalyticsKey(value: string | undefined): string | null {
  if (value === undefined || value.trim() === "") return null;
  const key = analyticsKey(value);
  if (!key) throw new Error("EDITOR_ANALYTICS_SITE is not a Deco Analytics key (dq_ and 22 characters)");
  return key;
}

/** The page with the key's <meta> just after <head>; the page unchanged without a key. Throws when the page has no
 *  <head> (the key would be lost without a word). */
export function withAnalyticsMeta(html: string, key: string | null): string {
  if (!key) return html;
  if (!/<head(\s[^>]*)?>/i.test(html)) throw new Error("withAnalyticsMeta: the page has no <head>");
  return html.replace(/<head(\s[^>]*)?>/i, (m) => `${m}<meta name="${ANALYTICS_META}" content="${key}">`);
}

/** The key that a page carries (its <meta>), or null. */
export function analyticsKeyIn(html: string): string | null {
  const m = new RegExp(`<meta name="${ANALYTICS_META}" content="([^"]*)">`).exec(html);
  return analyticsKey(m?.[1]);
}
