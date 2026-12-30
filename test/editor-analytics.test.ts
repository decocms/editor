// The editor's own Deco Analytics tag: none without the build's key, one with it; the /app CSP allows it only then.
import { describe, expect, mock, test } from "bun:test";
import { ANALYTICS_COLLECT, ANALYTICS_SCRIPT, withAnalytics } from "../src/app-assets";

// src/app-page.ts imports the built pages: the same stand-ins as test/app-page.test.ts (a mock is for every test file).
mock.module("../dist-mcp/app.html", () => ({ default: '<html><head><link rel="stylesheet" href="/app-assets/mcp-app.css"></head><body>app<script type="module" src="/app-assets/mcp-app.js"></script></body></html>' }));
mock.module("../dist-mcp/index.html", () => ({ default: '<html><head></head><body>app<script type="module">inline()</script></body></html>' }));
const { appPage, appPageCsp } = await import("../src/app-page");

const KEY = "dq_abcdefghijklmnopqrstuv";
const PAGE = "<!doctype html><html><head><title>x</title></head><body></body></html>";

describe("the analytics tag", () => {
  test("flag off: the page is unchanged", () => {
    expect(withAnalytics(PAGE, undefined)).toBe(PAGE);
    expect(withAnalytics(PAGE, "")).toBe(PAGE);
  });
  test("flag on: one async tag from analytics.deco.site with the key, in <head>", () => {
    const html = withAnalytics(PAGE, KEY);
    expect(html.match(/<script/g)).toHaveLength(1);
    expect(html).toContain(`<script async src="https://analytics.deco.site/_dq/a.js?k=${KEY}"></script></head>`);
  });
  test("a value that is not a key stops the build", () => {
    expect(() => withAnalytics(PAGE, "acme")).toThrow("EDITOR_ANALYTICS_SITE");
  });
});

describe("the /app CSP", () => {
  test("unchanged without the key; the collector's script and beacon only with it", async () => {
    const off = appPageCsp(["https://studio.decocms.com"], "https://editor.decocms.com");
    expect(off).not.toContain("analytics.deco.site");
    const on = appPageCsp(["https://studio.decocms.com"], "https://editor.decocms.com", true);
    expect(on).toContain(` ${ANALYTICS_SCRIPT};`);
    expect(on).toContain(`/rum ${ANALYTICS_COLLECT};`);
    expect(on.replace(` ${ANALYTICS_SCRIPT}`, "").replace(` ${ANALYTICS_COLLECT}`, "")).toBe(off);
    // The shell built without the key gets the CSP without it.
    const csp = (await appPage(new Request("https://editor.test/app"), { STUDIO_ORIGIN: "https://studio.test" })).headers.get("content-security-policy")!;
    expect(csp).not.toContain("analytics.deco.site");
  });
});
