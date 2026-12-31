// HTML swap's own timings (web/studio/studio-modules/html-swap.ts): where a swap's time goes in the page (its fetch's
// headers, the body, the stylesheets, the DOM swap), sent with `html-swap:end` and `error` for the editor's RUM. A fake
// fetch and clock, a page document of its own.
import { useDom } from "./dom";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  htmlSwap,
  ROUTER_REFRESH_DEADLINE_MAX_MS,
  ROUTER_REFRESH_DEADLINE_MS,
  routerDeadlineMs,
  serverTimingTotal,
  type HtmlSwapEnv,
} from "../web/studio/studio-modules/html-swap";
import { STUDIO_PAGE_REFRESH } from "../web/studio/studio-modules/channel";
import type { HtmlSwapIn, HtmlSwapOut } from "../web/studio/studio-modules/messages";

useDom();

// The test DOM loads no stylesheet: the parsed HTML's links count as loaded instead of logging an error each.
type Settings = { handleDisabledFileLoadingAsSuccess: boolean };
const settings = (Reflect.get(window, "happyDOM") as { settings: Settings } | undefined)?.settings;
const was = settings?.handleDisabledFileLoadingAsSuccess;
beforeAll(() => {
  if (settings) settings.handleDisabledFileLoadingAsSuccess = true;
});
afterAll(() => {
  if (settings && was !== undefined) settings.handleDisabledFileLoadingAsSuccess = was;
});

const PAGE = "https://site.test/";
const HTML = `<!doctype html><html lang="en"><head><link rel="stylesheet" href="https://site.test/a.css"><link rel="stylesheet" href="https://site.test/b.css"></head><body><main>${"x".repeat(3_000)}</main></body></html>`;

type Answer = { status?: number; serverTiming?: string; html?: string };

function setup(answer: Answer = {}, opts: { refresh?: (clock: { t: number }) => Promise<void>; deadlineMs?: number; deadlineMaxMs?: number } = {}) {
  const clock = { t: 1_000 };
  const sent: HtmlSwapOut[] = [];
  const fetched: string[] = [];
  let listener: ((m: HtmlSwapIn) => void) | null = null;
  const doc = document.implementation.createHTMLDocument("page");
  // A View Transition that takes 80 ms of the clock.
  Object.assign(doc, {
    startViewTransition: (update: () => void) => {
      clock.t += 80;
      update();
      return { finished: Promise.resolve() };
    },
  });
  const win = { location: new URL(PAGE), dispatchEvent: () => true } as unknown as Window;
  const refresh = opts.refresh;
  if (refresh) Reflect.set(win, STUDIO_PAGE_REFRESH, () => refresh(clock));
  const html = answer.html ?? HTML;
  const env: HtmlSwapEnv = {
    ...(opts.deadlineMs !== undefined ? { routerDeadlineMs: opts.deadlineMs } : {}),
    ...(opts.deadlineMaxMs !== undefined ? { routerDeadlineMaxMs: opts.deadlineMaxMs } : {}),
    window: win,
    document: doc,
    now: () => clock.t,
    fetch: async (url) => {
      fetched.push(url);
      if (url.endsWith(".css")) {
        clock.t += 25;
        return new Response("");
      }
      clock.t += 300;
      const body = new TextEncoder().encode(html);
      const headers = new Headers(answer.serverTiming ? { "server-timing": answer.serverTiming } : {});
      const status = answer.status ?? 200;
      return {
        ok: status >= 200 && status < 300,
        status,
        headers,
        arrayBuffer: async () => {
          clock.t += 120;
          return body.buffer;
        },
      } as unknown as Response;
    },
  };
  void htmlSwap(env)({
    studioOrigin: "https://editor.test",
    url: "https://editor.test/studio-modules/v1/html-swap.js",
    send: (m) => void sent.push(m),
    on: (l) => {
      listener = l;
      return () => {};
    },
  });
  const ask = async (id: number, url?: string) => {
    listener!({ type: "html-swap:refresh", id, ...(url ? { url } : {}) });
    // Let the swap's awaits run.
    for (let i = 0; i < 20; i++) await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
  };
  return { sent, fetched, doc, ask };
}

describe("html-swap: where a swap's time went", () => {
  test("a document swap: headers, body and its size, the site's Server-Timing, stylesheets, DOM swap", async () => {
    const h = setup({ serverTiming: 'cache;desc="hit", total;dur=212.6' });
    await h.ask(1);
    expect(h.sent.map((m) => m.type)).toEqual(["html-swap:start", "html-swap:end"]);
    const end = h.sent[1] as Extract<HtmlSwapOut, { type: "html-swap:end" }>;
    expect(end.timing).toEqual({
      mode: "html",
      ttfb_ms: 300,
      site_server_ms: 213,
      body_ms: 120,
      html_kb: Math.round(new TextEncoder().encode(HTML).byteLength / 1024),
      css_ms: 50,
      css_n: 2,
      apply_ms: 80,
    });
    // The swap still shows the new HTML.
    expect(h.doc.querySelector("main")?.textContent?.length).toBe(3_000);
    expect(h.doc.documentElement.getAttribute("lang")).toBe("en");
    expect(h.fetched).toEqual([PAGE, "https://site.test/a.css", "https://site.test/b.css"]);
  });

  test("no stylesheets, no Server-Timing: css_n 0, site_server_ms absent", async () => {
    const h = setup({ html: "<html><head></head><body>hi</body></html>" });
    await h.ask(1);
    const end = h.sent[1] as Extract<HtmlSwapOut, { type: "html-swap:end" }>;
    expect(end.timing).toMatchObject({ mode: "html", ttfb_ms: 300, body_ms: 120, html_kb: 0, css_ms: 0, css_n: 0 });
    expect(end.timing).not.toHaveProperty("site_server_ms");
  });

  test("the page answers an error: the error says how long the server took, nothing more", async () => {
    const h = setup({ status: 500, serverTiming: "total;dur=900" });
    await h.ask(1);
    const err = h.sent[1] as Extract<HtmlSwapOut, { type: "html-swap:error" }>;
    expect(err.type).toBe("html-swap:error");
    expect(err.timing).toEqual({ mode: "html", ttfb_ms: 300, site_server_ms: 900 });
  });

  test("the page's router refreshes it: all of it is apply_ms", async () => {
    const h = setup({}, {
      refresh: async (clock) => {
        clock.t += 400;
      },
    });
    await h.ask(3);
    expect(h.sent[1]).toEqual({ type: "html-swap:end", id: 3, timing: { mode: "router", apply_ms: 400, cutoff_ms: 5_000 } });
    expect(h.fetched).toEqual([]);
  });

  test("another origin's URL: an error without parts", async () => {
    const h = setup();
    await h.ask(1, "https://evil.test/");
    const err = h.sent[1] as Extract<HtmlSwapOut, { type: "html-swap:error" }>;
    expect(err.type).toBe("html-swap:error");
    expect(err.timing).toEqual({});
    expect(h.fetched).toEqual([]);
  });
});

// A router that hangs (its refresh never ends) left the preview at `started` until its 15 s safety net reloaded it
// (RUM: preview_render `timeout` rows after a save). The page's refresh now has a deadline.
describe("html-swap: the page's router refresh has a deadline", () => {
  const DEADLINE = 40;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  /** A refresh that ends only when the test says, each one its own. */
  const held = () => {
    const calls: { resolve: () => void; reject: (e: Error) => void }[] = [];
    const refresh = (clock: { t: number }) =>
      new Promise<void>((resolve, reject) => {
        const at = clock.t;
        // The router's time on the page's clock: 7 s once the test lets it go.
        calls.push({ resolve: () => ((clock.t = at + 7_000), resolve()), reject });
      });
    return { calls, refresh };
  };

  test("the deadline is 5 s", () => {
    expect(ROUTER_REFRESH_DEADLINE_MS).toBe(5_000);
  });

  test("a refresh that hangs: an error with the reason at the deadline, then its late end is ignored", async () => {
    const r = held();
    const h = setup({}, { refresh: r.refresh, deadlineMs: DEADLINE });
    await h.ask(4);
    expect(h.sent.map((m) => m.type)).toEqual(["html-swap:start"]);
    await sleep(DEADLINE + 30);
    expect(h.sent).toHaveLength(2);
    const err = h.sent[1] as Extract<HtmlSwapOut, { type: "html-swap:error" }>;
    expect(err).toMatchObject({ type: "html-swap:error", id: 4, reason: "router_refresh_timeout", timing: { mode: "router", apply_ms: 0, cutoff_ms: DEADLINE } });
    // The router ends after all: no `end`, no second report.
    r.calls[0]!.resolve();
    await sleep(10);
    expect(h.sent).toHaveLength(2);
  });

  test("a refresh that fails after the deadline: still one report", async () => {
    const r = held();
    const h = setup({}, { refresh: r.refresh, deadlineMs: DEADLINE });
    await h.ask(1);
    await sleep(DEADLINE + 30);
    expect(h.sent[1]).toMatchObject({ type: "html-swap:error", reason: "router_refresh_timeout" });
    r.calls[0]!.reject(new Error("late"));
    await sleep(10);
    expect(h.sent).toHaveLength(2);
    expect(h.sent[1]).toMatchObject({ type: "html-swap:error", reason: "router_refresh_timeout" });
  });

  test("a refresh in time: `end` as before, nothing at the deadline", async () => {
    const r = held();
    const h = setup({}, { refresh: r.refresh, deadlineMs: DEADLINE });
    await h.ask(2);
    r.calls[0]!.resolve();
    await sleep(5);
    await sleep(DEADLINE + 30);
    expect(h.sent).toEqual([
      { type: "html-swap:start", id: 2 },
      { type: "html-swap:end", id: 2, timing: { mode: "router", apply_ms: 7_000, cutoff_ms: DEADLINE } },
    ]);
  });

  test("a refresh that fails in time: the page's error, without a reason", async () => {
    const r = held();
    const h = setup({}, { refresh: r.refresh, deadlineMs: DEADLINE });
    await h.ask(2);
    r.calls[0]!.reject(new Error("router said no"));
    await sleep(DEADLINE + 30);
    expect(h.sent).toEqual([
      { type: "html-swap:start", id: 2 },
      { type: "html-swap:error", id: 2, message: "router said no", timing: { mode: "router", cutoff_ms: DEADLINE } },
    ]);
  });

  test("a refresh that returns nothing (Next.js `router.refresh()`): `end`, as before the deadline", async () => {
    const h = setup({}, { refresh: (() => undefined) as never, deadlineMs: DEADLINE });
    await h.ask(5);
    expect(h.sent).toEqual([
      { type: "html-swap:start", id: 5 },
      { type: "html-swap:end", id: 5, timing: { mode: "router", apply_ms: 0, cutoff_ms: DEADLINE } },
    ]);
    await sleep(DEADLINE + 30);
    expect(h.sent).toHaveLength(2);
  });

  test("a refresh that throws at once: the page's error, without a reason, as before", async () => {
    const h = setup({}, {
      refresh: () => {
        throw new Error("no router yet");
      },
      deadlineMs: DEADLINE,
    });
    await h.ask(6);
    expect(h.sent).toEqual([
      { type: "html-swap:start", id: 6 },
      { type: "html-swap:error", id: 6, message: "no router yet", timing: { mode: "router", cutoff_ms: DEADLINE } },
    ]);
    await sleep(DEADLINE + 30);
    expect(h.sent).toHaveLength(2);
  });

  test("a refresh in time clears the deadline's timer: it never fires", async () => {
    const realSet = globalThis.setTimeout;
    const realClear = globalThis.clearTimeout;
    const deadlines = new Set<unknown>();
    const cleared = new Set<unknown>();
    let fired = 0;
    globalThis.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) => {
      if (ms !== DEADLINE) return realSet(fn, ms, ...rest);
      const handle = realSet(() => {
        fired++;
        fn();
      }, ms);
      deadlines.add(handle);
      return handle;
    }) as typeof setTimeout;
    globalThis.clearTimeout = ((handle?: Parameters<typeof clearTimeout>[0]) => {
      if (deadlines.has(handle)) cleared.add(handle);
      realClear(handle);
    }) as typeof clearTimeout;
    try {
      const r = held();
      const h = setup({}, { refresh: r.refresh, deadlineMs: DEADLINE });
      await h.ask(7);
      expect(deadlines.size).toBe(1);
      r.calls[0]!.resolve();
      await sleep(5);
      expect([...cleared]).toEqual([...deadlines]);
      await sleep(DEADLINE + 30);
      expect(fired).toBe(0);
      expect(h.sent.map((m) => m.type)).toEqual(["html-swap:start", "html-swap:end"]);
    } finally {
      globalThis.setTimeout = realSet;
      globalThis.clearTimeout = realClear;
    }
  });

  test("a hung refresh superseded by a newer one: the older reports nothing at its deadline", async () => {
    const r = held();
    const h = setup({}, { refresh: r.refresh, deadlineMs: DEADLINE });
    await h.ask(1);
    await h.ask(2);
    r.calls[1]!.resolve();
    await sleep(DEADLINE + 30);
    r.calls[0]!.resolve();
    await sleep(5);
    expect(h.sent.map((m) => [m.type, m.id])).toEqual([
      ["html-swap:start", 1],
      ["html-swap:start", 2],
      ["html-swap:end", 2],
    ]);
  });
});

describe("serverTimingTotal", () => {
  test("the `total` entry's dur only, rounded", () => {
    expect(serverTimingTotal("total;dur=123.4")).toBe(123);
    expect(serverTimingTotal('db;dur=5, Total; desc="all"; dur=88')).toBe(88);
    expect(serverTimingTotal('total;dur="41"')).toBe(41);
  });

  test("none: no header, no total, no number", () => {
    expect(serverTimingTotal(null)).toBeUndefined();
    expect(serverTimingTotal("")).toBeUndefined();
    expect(serverTimingTotal("render;dur=10")).toBeUndefined();
    expect(serverTimingTotal("total;desc=x")).toBeUndefined();
    expect(serverTimingTotal("total;dur=abc")).toBeUndefined();
  });
});

// RUM of the first day of the 5 s deadline: every `router_refresh_timeout` was on a site whose refreshes that ended took
// 3.7-5.0 s; the one cut would have ended at about 5.75 s, and the reload after it took longer. The deadline now follows
// the page's own refreshes: twice the slowest of its last 5 that ended, from 5 s to 12 s.
describe("html-swap: the router refresh's deadline follows the page's own refreshes", () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const BASE = 50;
  const MAX = 300;
  type Out = Extract<HtmlSwapOut, { type: "html-swap:end" | "html-swap:error" }>;
  /** Each refresh takes the next of `applies` on the page's clock and ends at once; `null`: it waits for the test. */
  const page = (applies: (number | null)[]) => {
    const held: (() => void)[] = [];
    let i = 0;
    const refresh = (clock: { t: number }) => {
      const ms = applies[i++];
      if (ms === null || ms === undefined) return new Promise<void>((resolve) => void held.push(resolve));
      clock.t += ms;
      return Promise.resolve();
    };
    return { held, refresh };
  };
  const last = (h: { sent: HtmlSwapOut[] }) => h.sent[h.sent.length - 1] as Out;

  test("routerDeadlineMs: 5 s with no history; twice the slowest; from 5 s to 12 s", () => {
    expect(ROUTER_REFRESH_DEADLINE_MAX_MS).toBe(12_000);
    expect(ROUTER_REFRESH_DEADLINE_MAX_MS).toBeLessThan(15_000); // under the preview's safety net (PREVIEW_BUSY_TIMEOUT_MS)
    expect(routerDeadlineMs([])).toBe(5_000);
    expect(routerDeadlineMs([800, 1_200])).toBe(5_000);
    expect(routerDeadlineMs([3_700, 3_800, 5_000, 3_750])).toBe(10_000);
    expect(routerDeadlineMs([14_600])).toBe(12_000);
  });

  test("no history: the first refresh gets the base deadline, as before", async () => {
    const p = page([null]);
    const h = setup({}, { refresh: p.refresh, deadlineMs: BASE, deadlineMaxMs: MAX });
    await h.ask(1);
    await sleep(BASE + 40);
    expect(last(h)).toMatchObject({ type: "html-swap:error", reason: "router_refresh_timeout", timing: { cutoff_ms: BASE } });
  });

  test("after slow refreshes that ended, a slower one past the base deadline still ends: no error, no reload", async () => {
    const p = page([90, 100, 80, null]);
    const h = setup({}, { refresh: p.refresh, deadlineMs: BASE, deadlineMaxMs: MAX });
    await h.ask(1);
    await h.ask(2);
    await h.ask(3);
    expect(last(h)).toEqual({ type: "html-swap:end", id: 3, timing: { mode: "router", apply_ms: 80, cutoff_ms: 200 } });
    await h.ask(4);
    // Past the base deadline, under this page's own (200 ms).
    await sleep(BASE + 50);
    expect(last(h).type).toBe("html-swap:start");
    p.held[0]!();
    await sleep(5);
    expect(last(h)).toMatchObject({ type: "html-swap:end", id: 4, timing: { mode: "router", cutoff_ms: 200 } });
    expect(h.sent.filter((m) => m.type === "html-swap:error")).toEqual([]);
  });

  test("a hung refresh still fails at the page's deadline (Studio then reloads the frame)", async () => {
    const p = page([100, null]);
    const h = setup({}, { refresh: p.refresh, deadlineMs: BASE, deadlineMaxMs: MAX });
    await h.ask(1);
    await h.ask(2);
    await sleep(BASE + 50);
    expect(last(h).type).toBe("html-swap:start");
    await sleep(200);
    expect(last(h)).toMatchObject({ type: "html-swap:error", id: 2, reason: "router_refresh_timeout", timing: { mode: "router", cutoff_ms: 200 } });
    p.held[0]!();
    await sleep(5);
    expect(h.sent.filter((m) => m.type !== "html-swap:start")).toHaveLength(2);
  });

  test("the cap: a page whose refreshes took long still gets at most the longest deadline", async () => {
    const p = page([1_000, null]);
    const h = setup({}, { refresh: p.refresh, deadlineMs: BASE, deadlineMaxMs: MAX });
    await h.ask(1);
    await h.ask(2);
    await sleep(MAX + 60);
    expect(last(h)).toMatchObject({ type: "html-swap:error", id: 2, reason: "router_refresh_timeout", timing: { cutoff_ms: MAX } });
  });

  test("only the last 5 refreshes count: an old slow one stops raising the deadline", async () => {
    const p = page([120, 10, 10, 10, 10, 10, 10]);
    const h = setup({}, { refresh: p.refresh, deadlineMs: BASE, deadlineMaxMs: MAX });
    const cutoffs: (number | undefined)[] = [];
    for (let id = 1; id <= 7; id++) {
      await h.ask(id);
      cutoffs.push(last(h).timing?.cutoff_ms);
    }
    expect(cutoffs).toEqual([BASE, 240, 240, 240, 240, 240, BASE]);
  });
});
