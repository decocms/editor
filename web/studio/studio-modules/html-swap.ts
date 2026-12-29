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
 */
import {
  defineStudioModule,
  STUDIO_PAGE_REFRESH,
  type StudioPageRefresh,
} from "./channel";
import {
  HTML_SWAP_EVENT,
  type HtmlSwapEventDetail,
  type HtmlSwapIn,
  type HtmlSwapOut,
  type HtmlSwapTiming,
} from "./messages";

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
          lap();
          await pageRefresh(target.href);
          if (!live()) return;
          timing.apply_ms = lap();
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
        announce(win, "end");
        channel.send({
          type: "html-swap:error",
          id,
          message: error instanceof Error ? error.message : String(error),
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
