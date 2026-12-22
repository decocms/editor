// The page's side of the editor's RUM (src/rum-schema.ts has the wire format, src/rum.ts the Worker's): the flow
// timings of perf.ts, batched and sent to this Worker's POST /rum with navigator.sendBeacon (a fetch with keepalive
// when the beacon is refused). A report goes at RUM_FLUSH_EVENTS events, RUM_FLUSH_MS after the oldest waiting event
// (so a tab that stays open loses none), when the page is hidden or goes away, and before the open site changes. As deco.chat's beacon (decocms/chat, web/features/rum/browser.ts): text/plain JSON,
// which is CORS-safelisted. The page session id is random and kept nowhere.
import { LABEL, RUM_FLUSH_EVENTS, RUM_FLUSH_MS, RUM_PATH, type RumReport } from "../../src/rum-schema";
import { setEditorFlowSink, type EditorFlowProps } from "./perf";

/** Events in one report: well under RUM_REPORT_EVENTS and RUM_BODY_MAX. */
const PER_REPORT = 20;

type Pending = { flow: unknown; outcome: unknown; duration_ms: unknown; at: number; props: EditorFlowProps };
type Send = (url: string, body: string) => void;

export function rumSessionId(random: (a: Uint8Array) => Uint8Array = (a) => crypto.getRandomValues(a)): string {
  const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  return [...random(new Uint8Array(16))].map((b) => abc[b % 64]).join("");
}

export function rumBatcher(opts: { url: string; build: string; send: Send; now?: () => number; sid?: string; flushAt?: number; flushMs?: number }) {
  const now = opts.now ?? (() => performance.now());
  const sid = opts.sid ?? rumSessionId();
  const build = LABEL.test(opts.build) ? opts.build : "unknown";
  const flushAt = opts.flushAt ?? RUM_FLUSH_EVENTS;
  let site: { org: string | null; site: string | null } = { org: null, site: null };
  let pending: Pending[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (!pending.length) return;
    const t = now();
    const all = pending;
    pending = [];
    for (let i = 0; i < all.length; i += PER_REPORT) {
      const report: Omit<RumReport, "events"> & { events: unknown[] } = {
        v: 1,
        sid,
        build,
        ...site,
        events: all.slice(i, i + PER_REPORT).map(({ at, props, ...e }) => ({ ...e, ago_ms: Math.max(0, Math.round(t - at)), props })),
      };
      try {
        opts.send(opts.url, JSON.stringify(report));
      } catch {
        // RUM never breaks the editor.
      }
    }
  };
  return {
    sid,
    /** One finished flow (perf.ts's sink). */
    push(data: EditorFlowProps) {
      const { flow, outcome, duration_ms, editor: _editor, ...props } = data;
      pending.push({ flow, outcome, duration_ms, at: now(), props });
      if (pending.length >= flushAt) flush();
      else timer ??= setTimeout(flush, opts.flushMs ?? RUM_FLUSH_MS);
    },
    /** The open site: the events made so far go first, with the site they were made on. */
    setSite(org: string | null, slug: string | null) {
      if (site.org === org && site.site === slug) return;
      flush();
      // A slug the Worker would refuse (not a short identifier) goes as null, not as a refused report.
      const ok = (v: string | null) => (v !== null && LABEL.test(v) ? v : null);
      site = { org: ok(org), site: ok(slug) };
    },
    flush,
  };
}
export type RumBatcher = ReturnType<typeof rumBatcher>;

/** The beacon, or a fetch with keepalive when the browser refuses it (or has none). */
export function beaconSend(nav: Pick<Navigator, "sendBeacon"> | undefined = globalThis.navigator, doFetch: typeof fetch = globalThis.fetch): Send {
  return (url, body) => {
    if (typeof nav?.sendBeacon === "function" && nav.sendBeacon(url, body)) return;
    void doFetch(url, { method: "POST", body, keepalive: true, credentials: "omit", headers: { "content-type": "text/plain" } }).catch(() => {});
  };
}

let current: RumBatcher | null = null;

/** Starts the RUM of this page: perf.ts's events go to `origin`/rum. Null origin (an opaque srcdoc frame with no
 *  editor origin): nothing is sent. */
export function startEditorRum(
  origin: string | null,
  page?: Pick<Window, "addEventListener"> & { document: Pick<Document, "addEventListener" | "visibilityState"> },
  send?: Send,
): RumBatcher | null {
  if (!origin) return null;
  const win = page ?? window;
  const rum = rumBatcher({ url: `${origin}${RUM_PATH}`, build: process.env.EDITOR_BUILD ?? "dev", send: send ?? beaconSend() });
  current = rum;
  setEditorFlowSink(rum.push);
  win.addEventListener("pagehide", () => rum.flush());
  win.document.addEventListener("visibilitychange", () => {
    if (win.document.visibilityState === "hidden") rum.flush();
  });
  return rum;
}

/** The site the editor opened (store.tsx), for the next events. */
export function setRumSite(org: string | null, site: string | null) {
  current?.setSite(org, site);
}
