/**
 * HTML swap: shows a save in a Blocks v8 site's page without reloading it.
 * On `html-swap:refresh` it fetches the page's URL again (the frame's draft
 * pointer and options are in it), or the new URL Studio names (a save moved
 * the draft pointer; later refreshes read it), waits for the new stylesheets, and swaps the
 * document's content inside a View Transition, or at once where the browser
 * has none. It reports `html-swap:start` and `html-swap:end` (or
 * `html-swap:error`, where Studio reloads the frame instead), so the preview's
 * progress bar runs exactly as long as the swap.
 *
 * A refresh asked while one runs supersedes it: the older one stops and
 * reports nothing. The other modules in the page hear the swap through
 * {@link HTML_SWAP_EVENT} on `window` (the wireframe re-attaches its outline).
 *
 * `html-swap:end` and `html-swap:error` say where the swap's time went
 * ({@link HtmlSwapTiming}: the server's answer, the body, the stylesheets, the
 * DOM swap), numbers only, for Studio's RUM.
 *
 * A page whose binding sets its own refresh (`window[STUDIO_PAGE_REFRESH]`:
 * Next.js and TanStack re-render through their router) gets that instead, so
 * React stays attached and its client components keep working. Otherwise the
 * window, its listeners and the modules survive the swap, but the new HTML's
 * scripts don't run (as with the in-place render v7 sites get), so what the
 * page's scripts made interactive stays at its server markup until the next
 * load.
 *
 * The page's refresh can't be cancelled, and a router that hangs never ends
 * it. It gets a deadline ({@link routerDeadlineMs}): 5 s, or twice the
 * slowest of this page's last refreshes that ended, up to 12 s. Past that the
 * module reports `html-swap:error` with the reason `router_refresh_timeout`
 * (Studio reloads the frame at once, not after its 15 s safety net) and
 * ignores the refresh if it ends later.
 */
import {
  defineStudioModule,
  STUDIO_PAGE_REFRESH,
  type StudioPageRefresh,
} from "./channel";
import {
  HTML_SWAP_EVENT,
  type HtmlSwapErrorReason,
  type HtmlSwapEventDetail,
  type HtmlSwapIn,
  type HtmlSwapOut,
  type HtmlSwapTiming,
} from "./messages";

/**
 * How long the page's own refresh (`STUDIO_PAGE_REFRESH`) may take before the
 * module gives up on it and Studio reloads the frame. RUM of router refreshes
 * that ended (14 days to 2026-12-30, 694 rows): p50 1.0 s, p95 4.7 s, p99
 * 8.6 s; a frame reload takes 1.6 s at p50. One that hangs waited for the
 * preview's 15 s safety net, then a reload.
 */
export const ROUTER_REFRESH_DEADLINE_MS = 5_000;

/**
 * The longest deadline a page's refresh gets, however slow its earlier ones
 * were. Under Studio's 15 s safety net (`PREVIEW_BUSY_TIMEOUT_MS`, which also
 * counts the save before the refresh), so a hung refresh still ends as
 * `router_refresh_timeout` and reloads at once.
 */
export const ROUTER_REFRESH_DEADLINE_MAX_MS = 12_000;

/** The deadline is this many times the slowest recent refresh that ended. */
export const ROUTER_REFRESH_DEADLINE_FACTOR = 2;

/** How many of the page's last refreshes that ended set its deadline. */
export const ROUTER_REFRESH_HISTORY = 5;

/**
 * The deadline of the page's next refresh, from `recent` (the `apply_ms` of
 * its last refreshes that ended, in this document): `base` with none, else
 * {@link ROUTER_REFRESH_DEADLINE_FACTOR} times the slowest of them, from
 * `base` to `max`. A site whose refreshes take 4 s is slow, not hung (RUM:
 * every `router_refresh_timeout` of the first day of the 5 s deadline was on
 * such a site, and the reload that followed took longer than the refresh
 * would have).
 */
export function routerDeadlineMs(
  recent: readonly number[],
  base = ROUTER_REFRESH_DEADLINE_MS,
  max = ROUTER_REFRESH_DEADLINE_MAX_MS,
): number {
  const slowest = recent.length ? Math.max(...recent) : 0;
  return Math.max(
    base,
    Math.min(max, Math.round(ROUTER_REFRESH_DEADLINE_FACTOR * slowest)),
  );
}

/** A refresh that failed for a known {@link HtmlSwapErrorReason}. */
class SwapError extends Error {
  constructor(
    readonly reason: HtmlSwapErrorReason,
    message: string,
  ) {
    super(message);
  }
}

/**
 * `work`, or a {@link SwapError} `router_refresh_timeout` once `ms` passed
 * first. `work` is what the page's refresh returned: a promise, or anything
 * else (a router whose refresh returns nothing, as Next.js's
 * `router.refresh()`), which ends at once, as `await` took it before. It keeps
 * running (it can't be stopped); its late end or failure is dropped. The timer
 * is cleared as soon as one of them settles.
 */
function withDeadline(work: unknown, ms: number): Promise<void> {
  const done = Promise.resolve(work).then(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new SwapError(
            "router_refresh_timeout",
            `The page's refresh did not end in ${ms} ms`,
          ),
        ),
      ms,
    );
  });
  done.catch(() => {});
  return Promise.race([done, expired]).finally(() => clearTimeout(timer));
}

/** Keeps the page's own CSS transitions from animating the swap. */
const NO_TRANSITIONS_ID = "deco-studio-no-transitions";

interface ViewTransitionLike {
  finished: Promise<void>;
  ready?: Promise<void>;
  updateCallbackDone?: Promise<void>;
}

/** A skipped transition rejects promises nobody else waits on: settle them. */
function settle(transition: ViewTransitionLike) {
  const ignore = () => {};
  transition.ready?.catch(ignore);
  transition.updateCallbackDone?.catch(ignore);
  transition.finished.catch(ignore);
}

/** Runs `swap` inside a View Transition when the browser has them; resolves once it's over. */
function withViewTransition(doc: Document, swap: () => void): Promise<void> {
  const start = (
    doc as Document & {
      startViewTransition?: (update: () => void) => ViewTransitionLike;
    }
  ).startViewTransition;
  if (typeof start !== "function") {
    swap();
    return Promise.resolve();
  }
  const transition = start.call(doc, swap);
  settle(transition);
  // A skipped transition (a quicker refresh) still ran or drops the update.
  return transition.finished.catch(() => {});
}

function announce(win: Window, phase: HtmlSwapEventDetail["phase"]) {
  win.dispatchEvent(
    new CustomEvent<HtmlSwapEventDetail>(HTML_SWAP_EVENT, {
      detail: { phase },
    }),
  );
}

/** Replaces the document with `html`'s: the root's attributes and its content. */
function replaceDocument(doc: Document, html: string) {
  const next = new DOMParser().parseFromString(html, "text/html");
  const root = doc.documentElement;
  for (const { name } of Array.from(root.attributes)) {
    if (!next.documentElement.hasAttribute(name)) root.removeAttribute(name);
  }
  for (const { name, value } of Array.from(next.documentElement.attributes)) {
    root.setAttribute(name, value);
  }
  const style = next.createElement("style");
  style.id = NO_TRANSITIONS_ID;
  style.textContent = "* { transition: none !important; }";
  next.head.append(style);
  root.innerHTML = next.documentElement.innerHTML;
}

/** The page's own refresh, when its binding set one. */
function pageRefreshOf(win: Window): StudioPageRefresh | null {
  const value: unknown = Reflect.get(win, STUDIO_PAGE_REFRESH);
  return typeof value === "function" ? (value as StudioPageRefresh) : null;
}

/**
 * The `total` of a `Server-Timing` header, in ms (rounded); undefined without
 * one. Only the number is read: no other entry, no description.
 */
export function serverTimingTotal(header: string | null): number | undefined {
  for (const part of (header ?? "").split(",")) {
    const [name, ...params] = part.trim().split(";");
    if (name?.trim().toLowerCase() !== "total") continue;
    for (const p of params) {
      const dur = /^\s*dur\s*=\s*"?([0-9]+(?:\.[0-9]+)?)"?\s*$/i.exec(p)?.[1];
      if (dur !== undefined) return Math.round(Number(dur));
    }
  }
  return undefined;
}

/** What the module uses of the page; the tests give their own (a fake fetch and clock). */
export interface HtmlSwapEnv {
  window: Window;
  document: Document;
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  now: () => number;
  /** The page's refresh deadline with no history; {@link ROUTER_REFRESH_DEADLINE_MS} when absent. */
  routerDeadlineMs?: number;
  /** The longest deadline; {@link ROUTER_REFRESH_DEADLINE_MAX_MS} when absent. */
  routerDeadlineMaxMs?: number;
}

const pageEnv = (): HtmlSwapEnv => ({
  window,
  document,
  fetch: (url, init) => fetch(url, init),
  now: () => performance.now(),
});

/** HTML swap in `env`'s page (the module's default export: the page's own, read when it starts). */
export function htmlSwap(given?: HtmlSwapEnv) {
  return defineStudioModule<HtmlSwapIn, HtmlSwapOut>((channel) => {
    const env = given ?? pageEnv();
    const { window: win, document: doc, now } = env;
    let current: AbortController | null = null;
    /**
     * The URL whose HTML the page shows. A swapped URL stays out of the address
     * bar: `history.replaceState` would wake the page's router, which then
     * renders into the elements the swap replaced (React's "removeChild"
     * errors).
     */
    let shown = win.location.href;
    /** The `apply_ms` of this document's last router refreshes that ended, oldest first. */
    const recent: number[] = [];

    const refresh = async (id: number, url: string | undefined) => {
      current?.abort();
      const ctrl = new AbortController();
      current = ctrl;
      const live = () => current === ctrl;
      const timing: HtmlSwapTiming = {};
      let mark = now();
      /** The ms since the last mark; the next part starts now. */
      const lap = () => {
        const at = now();
        const ms = Math.max(0, Math.round(at - mark));
        mark = at;
        return ms;
      };
      channel.send({ type: "html-swap:start", id });
      announce(win, "start");
      try {
        // A new URL of the page (a moved draft pointer), never another origin's.
        const target = new URL(url ?? shown, win.location.href);
        if (target.origin !== win.location.origin) {
          throw new Error(`Not this page's origin: ${target.origin}`);
        }
        const pageRefresh = pageRefreshOf(win);
        if (pageRefresh) {
          timing.mode = "router";
          const cutoff = routerDeadlineMs(
            recent,
            env.routerDeadlineMs,
            env.routerDeadlineMaxMs,
          );
          timing.cutoff_ms = cutoff;
          lap();
          // A synchronous throw of the page's refresh is caught below, as before.
          await withDeadline(pageRefresh(target.href), cutoff);
          if (!live()) return;
          timing.apply_ms = lap();
          recent.push(timing.apply_ms);
          if (recent.length > ROUTER_REFRESH_HISTORY) recent.shift();
          shown = target.href;
          current = null;
          announce(win, "end");
          channel.send({ type: "html-swap:end", id, timing });
          return;
        }
        timing.mode = "html";
        lap();
        const res = await env.fetch(target.href, {
          headers: { accept: "text/html" },
          credentials: "same-origin",
          cache: "no-store",
          signal: ctrl.signal,
        });
        timing.ttfb_ms = lap();
        const site = serverTimingTotal(res.headers.get("server-timing"));
        if (site !== undefined) timing.site_server_ms = site;
        if (!res.ok) throw new Error(`The page answered ${res.status}`);
        // As `res.text()` (UTF-8), with the body's size.
        const body = await res.arrayBuffer();
        const html = new TextDecoder().decode(body);
        timing.body_ms = lap();
        timing.html_kb = Math.round(body.byteLength / 1024);
        // The new stylesheets in the cache first, or the swap shows the page unstyled.
        const head = new DOMParser().parseFromString(html, "text/html").head;
        const links = Array.from(
          head.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'),
        ).filter((link) => link.href);
        await Promise.all(
          links.map((link) =>
            env.fetch(link.href, { signal: ctrl.signal }).catch(() => {}),
          ),
        );
        if (!live()) return;
        timing.css_ms = lap();
        timing.css_n = links.length;
        await withViewTransition(doc, () => replaceDocument(doc, html));
        shown = target.href;
        doc.getElementById(NO_TRANSITIONS_ID)?.remove();
        if (!live()) return;
        timing.apply_ms = lap();
        current = null;
        announce(win, "end");
        channel.send({ type: "html-swap:end", id, timing });
      } catch (error) {
        if (!live()) return;
        current = null;
        // The deadline's error: the router's time until the module gave up.
        const known = error instanceof SwapError ? error.reason : undefined;
        if (known) timing.apply_ms = lap();
        announce(win, "end");
        channel.send({
          type: "html-swap:error",
          id,
          message: error instanceof Error ? error.message : String(error),
          ...(known ? { reason: known } : {}),
          timing,
        });
      }
    };

    channel.on((message) => {
      if (
        message.type === "html-swap:refresh" &&
        typeof message.id === "number"
      ) {
        void refresh(
          message.id,
          typeof message.url === "string" ? message.url : undefined,
        );
      }
    });
  });
}

export default htmlSwap();
