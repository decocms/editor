// HTML swap's own timings (web/studio/studio-modules/html-swap.ts): where a swap's time goes in the page (its fetch's
// headers, the body, the stylesheets, the DOM swap), sent with `html-swap:end` and `error` for the editor's RUM. A fake
// fetch and clock, a page document of its own.
import { useDom } from "./dom";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { htmlSwap, serverTimingTotal, type HtmlSwapEnv } from "../web/studio/studio-modules/html-swap";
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

function setup(answer: Answer = {}, opts: { refresh?: (clock: { t: number }) => Promise<void> } = {}) {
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
    expect(h.sent[1]).toEqual({ type: "html-swap:end", id: 3, timing: { mode: "router", apply_ms: 400 } });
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
