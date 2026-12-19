import { describe, expect, mock, test } from "bun:test";

mock.module("cloudflare:workers", () => ({ WorkerEntrypoint: class {} }));
const { denyFraming, staticHeaders } = await import("../src/frame-guard");
const { appPage } = await import("../src/app-page");

const html = (headers: Record<string, string> = {}) => new Response("<html></html>", { headers: { "content-type": "text/html; charset=utf-8", ...headers } });

describe("pages are not framed by other sites", () => {
  test("an HTML answer refuses framing", () => {
    const res = denyFraming(html());
    expect(res.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
  });

  test("the answer that carries its own CSP is left as it is (/app: only Studio may frame it)", () => {
    const own = "default-src 'none'; frame-ancestors https://studio.decocms.com";
    const res = denyFraming(html({ "content-security-policy": own }));
    expect(res.headers.get("content-security-policy")).toBe(own);
    expect(res.headers.get("x-frame-options")).toBeNull();
    const app = appPage(new Request("https://editor.test/app"), { STUDIO_ORIGIN: "https://studio.decocms.com" });
    expect(denyFraming(app).headers.get("content-security-policy")).toContain("frame-ancestors https://studio.decocms.com");
    expect(denyFraming(app).headers.get("x-frame-options")).toBeNull();
  });

  test("JSON and redirects are not touched", () => {
    expect(denyFraming(Response.json({ ok: true })).headers.get("x-frame-options")).toBeNull();
    expect(denyFraming(new Response(null, { status: 302, headers: { location: "/" } })).headers.get("x-frame-options")).toBeNull();
  });

  test("the body and status survive", async () => {
    const res = denyFraming(new Response("<p>hi</p>", { status: 404, headers: { "content-type": "text/html" } }));
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("<p>hi</p>");
  });

  test("the Worker's entry point: a page it serves refuses framing, /app keeps Studio's frame-ancestors", async () => {
    const { default: worker } = await import("../src/index");
    const env = {
      STUDIO_ORIGIN: "https://studio.decocms.com",
      SESSION_SECRET: "x",
      OAUTH_KV: { get: async () => null, put: async () => {}, list: async () => ({ keys: [], list_complete: true }) },
      ASSETS: { fetch: async () => new Response("<html>spa</html>", { headers: { "content-type": "text/html; charset=utf-8" } }) },
    } as never;
    const ctx = { waitUntil() {}, passThroughOnException() {} } as never;
    // The SPA's fallback, answered through the Worker (for the paths that run it first).
    const spa = await worker.fetch(new Request("https://editor.test/some/page"), env, ctx);
    expect(await spa.text()).toBe("<html>spa</html>");
    expect(spa.headers.get("x-frame-options")).toBe("DENY");
    expect(spa.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
    // The MCP app page is made to be framed by Studio only.
    const app = await worker.fetch(new Request("https://editor.test/app"), env, ctx);
    expect(app.headers.get("content-security-policy")).toContain("frame-ancestors https://studio.decocms.com");
    expect(app.headers.get("x-frame-options")).toBeNull();
  });

  test("dist/_headers refuses framing on the static SPA and keeps CORS on the studio modules", () => {
    const text = staticHeaders();
    const root = text.slice(text.indexOf("/*"), text.indexOf("/studio-modules/*"));
    expect(root).toContain("content-security-policy: frame-ancestors 'none'");
    expect(root).toContain("x-frame-options: DENY");
    expect(root).not.toContain("Access-Control-Allow-Origin");
    expect(text.slice(text.indexOf("/studio-modules/*"))).toContain("Access-Control-Allow-Origin: *");
  });
});
