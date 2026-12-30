// Loads Deco Analytics into the editor's own page (src/editor-analytics.ts has the why): only the standalone page and
// the /app shell, and only when the build wrote the key into the page. Never in the srcdoc resource (no key there,
// and no http origin), never in a Worker Preview (*.workers.dev), never in the site's preview frame (that frame is the
// customer's page on its own origin; this code only adds a tag to the editor's own document).
// The script is async and added after the app started: it never blocks the editor, and a failure is only "no data".
// What it sends is decided by the collector's config of the editor's key: the `heatmap` and `errors` modules
// (core's page views always come with them). `hr: 1` here records every view, whatever the config says (the page's
// `__dq` wins over the collector's, decocms/analytics worker/src/index.ts).
import { ANALYTICS_META, ANALYTICS_SCRIPT, analyticsKey } from "../src/editor-analytics";

type Dq = Record<string, unknown> & { hv?: unknown };
type Win = { location: Pick<Location, "protocol" | "hostname">; __dq?: Dq };

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** Adds the script to `doc` once. Returns it (or the one already there), or null when the page must not collect. */
export function startEditorAnalytics(
  doc: Pick<Document, "querySelector" | "createElement" | "head"> = document,
  win: Win = window as unknown as Win,
): HTMLScriptElement | null {
  const key = analyticsKey(doc.querySelector(`meta[name="${ANALYTICS_META}"]`)?.getAttribute("content"));
  if (!key) return null;
  const { protocol, hostname } = win.location;
  if (protocol !== "https:" && protocol !== "http:") return null;
  if (hostname.endsWith(".workers.dev")) return null;
  const there = doc.querySelector<HTMLScriptElement>(`script[src^="${ANALYTICS_SCRIPT}"]`);
  if (there) return there;
  // On this machine (`bun run dev` with the key): the collector skips a loopback host unless the page says `dev`.
  const local = LOOPBACK.has(hostname);
  win.__dq = Object.assign(win.__dq ?? {}, { hr: 1 }, local ? { dev: true, debug: true } : {});
  const s = doc.createElement("script");
  s.async = true;
  s.src = `${ANALYTICS_SCRIPT}?k=${encodeURIComponent(key)}`;
  doc.head.appendChild(s);
  return s;
}

/** The heatmap's id of the current view (`__dq.hv`, set by the heatmap module), or null: no analytics, or a view it
 *  does not record. web/editor/perf.ts puts it on each RUM row, so a flow can be joined with the clicks of its view. */
export function heatmapViewId(win: Pick<Win, "__dq"> | undefined = globalThis as unknown as Win): string | null {
  const hv = win?.__dq?.hv;
  return typeof hv === "string" && /^[a-z0-9]{1,16}$/.test(hv) ? hv : null;
}
