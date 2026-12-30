// The editor's own Deco Analytics (src/editor-analytics.ts, web/analytics.ts): off without the build's key; with it, one
// async script from the collector in the editor's own page, never in the srcdoc resource, a Worker Preview or the
// site's preview frame; the /app CSP allows the collector only then; RUM rows carry the heatmap's view id.
import { useDom } from "./dom";
import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import {
  ANALYTICS_COLLECT,
  ANALYTICS_META,
  ANALYTICS_SCRIPT,
  analyticsKey,
  analyticsKeyIn,
  buildAnalyticsKey,
  withAnalyticsMeta,
} from "../src/editor-analytics";
import { rumEvent } from "../src/rum-schema";
import { heatmapViewId, startEditorAnalytics } from "../web/analytics";
import { reportEditorFlow, setEditorFlowSink, type EditorFlowProps } from "../web/editor/perf";

useDom();
// src/app-page.ts imports the built pages; the same stand-ins as test/app-page.test.ts (a mock is for every test file).
mock.module("../dist-mcp/app.html", () => ({ default: '<html><head><link rel="stylesheet" href="/app-assets/mcp-app.css"></head><body>app<script type="module" src="/app-assets/mcp-app.js"></script></body></html>' }));
mock.module("../dist-mcp/index.html", () => ({ default: "<html><head></head><body>app<script type=\"module\">inline()</script></body></html>" }));
const { appPageCsp } = await import("../src/app-page");

const KEY = "dq_abcdefghijklmnopqrstuv";
const root = new URL("..", import.meta.url).pathname;
const g = globalThis as unknown as { __dq?: Record<string, unknown> };

/** A page as the build writes it: with the key's <meta>, or without. */
function page(key: string | null) {
  const doc = document.implementation.createHTMLDocument("editor");
  if (key) {
    const meta = doc.createElement("meta");
    meta.name = ANALYTICS_META;
    meta.content = key;
    doc.head.appendChild(meta);
  }
  return doc;
}
const at = (href: string) => ({ location: new URL(href) as unknown as Location }) as { location: Location; __dq?: Record<string, unknown> };
const scripts = (doc: Document) => [...doc.querySelectorAll("script")];
// The DOM must not fetch the collector's script: a tag that "loads" is enough here.
const settings = (globalThis as unknown as { happyDOM?: { settings: { handleDisabledFileLoadingAsSuccess: boolean } } }).happyDOM?.settings;
const wasLoading = settings?.handleDisabledFileLoadingAsSuccess;
if (settings) settings.handleDisabledFileLoadingAsSuccess = true;
afterAll(() => {
  if (settings) settings.handleDisabledFileLoadingAsSuccess = wasLoading ?? false;
});

afterEach(() => {
  delete g.__dq;
  setEditorFlowSink(null);
});

describe("the key", () => {
  test("only the collector's key shape", () => {
    expect(analyticsKey(KEY)).toBe(KEY);
    expect(analyticsKey(` ${KEY} `)).toBe(KEY);
    for (const v of [null, undefined, "", "dq_short", `${KEY}x`, "acme", `dq_${"a".repeat(21)}"`]) expect(analyticsKey(v)).toBeNull();
  });
  test("the build: unset or empty is off; a set value that is not a key stops the build", () => {
    expect(buildAnalyticsKey(undefined)).toBeNull();
    expect(buildAnalyticsKey("  ")).toBeNull();
    expect(buildAnalyticsKey(KEY)).toBe(KEY);
    expect(() => buildAnalyticsKey("acme")).toThrow("EDITOR_ANALYTICS_SITE");
  });
  test("the page's <meta>: written after <head> only with a key, and read back", () => {
    const html = "<!doctype html><html><head><title>x</title></head><body><header>bar</header></body></html>";
    expect(withAnalyticsMeta(html, null)).toBe(html);
    const on = withAnalyticsMeta(html, KEY);
    expect(on).toContain(`<head><meta name="${ANALYTICS_META}" content="${KEY}"><title>`);
    expect(on.match(new RegExp(ANALYTICS_META, "g"))).toHaveLength(1);
    expect(analyticsKeyIn(on)).toBe(KEY);
    expect(analyticsKeyIn(html)).toBeNull();
    expect(() => withAnalyticsMeta("<body></body>", KEY)).toThrow();
  });
  test("the build writes it into the standalone page and the /app shell, never into the srcdoc resource", () => {
    const build = readFileSync(`${root}scripts/build.ts`, "utf8");
    expect(build).toContain("buildAnalyticsKey(process.env.EDITOR_ANALYTICS_SITE)");
    expect(build).toContain("withAnalyticsMeta(await Bun.file(`${root}web/index.html`).text(), analytics)");
    expect(build).toContain("withAnalyticsMeta(shell, analytics)");
    expect(build).not.toContain("withAnalyticsMeta(html");
    expect(build).toMatch(/dist-mcp\/index\.html`, html\)/);
  });
});

describe("startEditorAnalytics", () => {
  test("flag off (no key in the page): no script, no __dq", () => {
    const doc = page(null);
    const win = at("https://editor.decocms.com/acme/shop/editor");
    expect(startEditorAnalytics(doc, win)).toBeNull();
    expect(scripts(doc)).toHaveLength(0);
    expect(win.__dq).toBeUndefined();
  });

  test("flag on: one async script from the collector with the key, every view recorded; a second call adds none", () => {
    const doc = page(KEY);
    const win = at("https://editor.decocms.com/acme/shop/editor");
    const s = startEditorAnalytics(doc, win)!;
    expect(s.async).toBe(true);
    expect(s.getAttribute("src")).toBe(`${ANALYTICS_SCRIPT}?k=${KEY}`);
    expect(s.parentElement).toBe(doc.head);
    expect(win.__dq).toEqual({ hr: 1 });
    expect(startEditorAnalytics(doc, win)).toBe(s);
    expect(scripts(doc)).toHaveLength(1);
  });

  test("keeps what the page already put in __dq; on a loopback host it asks the collector to collect (dev)", () => {
    const doc = page(KEY);
    const win = at("http://127.0.0.1:8798/acme/shop/editor");
    win.__dq = { q: [] };
    startEditorAnalytics(doc, win);
    expect(win.__dq).toEqual({ q: [], hr: 1, dev: true, debug: true });
  });

  test("never in the srcdoc resource (no http origin) or a Worker Preview", () => {
    for (const href of ["about:srcdoc", "https://editor-preview.acme.workers.dev/app"]) {
      const doc = page(KEY);
      expect(startEditorAnalytics(doc, at(href))).toBeNull();
      expect(scripts(doc)).toHaveLength(0);
    }
  });

  test("never in the site's preview frame: only the editor's own document gets the tag", () => {
    const editor = page(KEY);
    // The preview frame's page is the site's, on the site's origin: another document, which the call never reaches.
    const site = page(null);
    startEditorAnalytics(editor, at("https://editor.decocms.com/acme/shop/editor"));
    expect(scripts(editor)).toHaveLength(1);
    expect(scripts(site)).toHaveLength(0);
    // The code the preview frame imports from the editor (Studio's modules, the video encoder) does not load it.
    const framed = [
      ...readdirSync(`${root}web/studio/studio-modules`).filter((f) => f.endsWith(".ts")).map((f) => `web/studio/studio-modules/${f}`),
      "web/media-encoder.ts",
    ];
    for (const f of framed) {
      const src = readFileSync(`${root}${f}`, "utf8");
      expect(src).not.toContain("analytics");
      expect(src).not.toContain("_dq/");
    }
  });
});

describe("the /app CSP", () => {
  test("allows the collector's script and beacon only when the shell has the key", () => {
    const off = appPageCsp(["https://studio.decocms.com"], "https://editor.decocms.com");
    expect(off).not.toContain("analytics.decocdn.com");
    const on = appPageCsp(["https://studio.decocms.com"], "https://editor.decocms.com", true);
    expect(on).toMatch(new RegExp(`script-src [^;]* ${ANALYTICS_SCRIPT.replace(/[./]/g, "\\$&")}(;|$)`));
    expect(on).toContain(`connect-src wss://editor.decocms.com https://editor.decocms.com/rum ${ANALYTICS_COLLECT};`);
    expect(on.replace(` ${ANALYTICS_SCRIPT}`, "").replace(` ${ANALYTICS_COLLECT}`, "")).toBe(off);
  });
});

describe("RUM and the heatmap's view", () => {
  test("a flow carries the view id when the heatmap records the view, and nothing otherwise", () => {
    const got: EditorFlowProps[] = [];
    setEditorFlowSink((d) => got.push(d));
    reportEditorFlow("save", "ok", 0, {}, 5);
    expect(got[0]!.hm_view).toBeUndefined();
    g.__dq = { hv: "" }; // a view the heatmap does not record
    reportEditorFlow("save", "ok", 0, {}, 5);
    expect(got[1]!.hm_view).toBeUndefined();
    g.__dq = { hv: "k3x9q0zp1a" };
    reportEditorFlow("save", "ok", 0, {}, 5);
    expect(got[2]!.hm_view).toBe("k3x9q0zp1a");
  });
  test("heatmapViewId takes only a short base36 id; the Worker keeps the prop with the same rule", () => {
    expect(heatmapViewId({ __dq: { hv: "abc123" } })).toBe("abc123");
    for (const hv of ["", "ABC", "a/b", "x".repeat(17), 12]) expect(heatmapViewId({ __dq: { hv } })).toBeNull();
    expect(heatmapViewId({})).toBeNull();
    const ev = (hm_view: unknown) => rumEvent({ flow: "save", outcome: "ok", duration_ms: 5, props: { hm_view } })!.props;
    expect(ev("k3x9q0zp1a")).toEqual({ hm_view: "k3x9q0zp1a" });
    expect(ev("a@b.com")).toEqual({});
  });
});
