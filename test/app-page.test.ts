import { describe, expect, mock, test } from "bun:test";

const SHELL = '<html><head><link rel="stylesheet" href="/app-assets/mcp-app.css"></head><body>app<script type="module" src="/app-assets/mcp-app.js"></script></body></html>';
const BUNDLE = "<html><head></head><body>app<script type=\"module\">inline()</script></body></html>";
mock.module("../dist-mcp/app.html", () => ({ default: SHELL }));
mock.module("../dist-mcp/index.html", () => ({ default: BUNDLE }));
const { APP_ASSETS_PATH, APP_FRAME_SRC, STUDIO_MODULES_PREFIX, appPage, appPageCsp, etagMatches, studioOrigins, STUDIO_ORIGINS_META } = await import("../src/app-page");
const { handleMcp } = await import("../src/mcp");
const hostTransport = await import("../web/host-transport");
const { MEDIA_ENCODER_PATH } = await import("../web/editor/optimized-assets");

const env = { STUDIO_ORIGIN: "https://studio.test" };

describe("GET /app", () => {
  test("serves the app page with the editor origin and the allowed Studio origins", async () => {
    const res = await appPage(new Request("https://editor.test/app"), env);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(res.headers.get("set-cookie")).toBeNull();
    const html = await res.text();
    expect(html).toContain('<meta name="deco-editor-origin" content="https://editor.test">');
    expect(html).toContain(`<meta name="${STUDIO_ORIGINS_META}" content="https://studio.decocms.com https://studio-stg.decocms.com https://studio.test">`);
    expect(html).toContain("<body>app");
  });

  test("is the small shell: code and CSS from /app-assets/, nothing inline", async () => {
    const html = await (await appPage(new Request("https://editor.test/app"), env)).text();
    expect(html).toContain('<script type="module" src="/app-assets/mcp-app.js"></script>');
    expect(html).toContain('<link rel="stylesheet" href="/app-assets/mcp-app.css">');
    expect(html).not.toContain("inline()");
    expect(APP_ASSETS_PATH).toBe("/app-assets/");
  });

  test("ETag, and 304 with the same headers on a match (weak or strong)", async () => {
    const first = await appPage(new Request("https://editor.test/app"), env);
    const etag = first.headers.get("etag")!;
    expect(etag).toMatch(/^"[0-9a-f]{32}"$/);
    expect(first.headers.get("cache-control")).toBe("no-cache");
    for (const inm of [etag, `W/${etag}`, `"other", ${etag}`]) {
      const again = await appPage(new Request("https://editor.test/app", { headers: { "if-none-match": inm } }), env);
      expect(again.status).toBe(304);
      expect(await again.text()).toBe("");
      expect(again.headers.get("etag")).toBe(etag);
      expect(again.headers.get("content-security-policy")).toBe(first.headers.get("content-security-policy"));
    }
    const stale = await appPage(new Request("https://editor.test/app", { headers: { "if-none-match": '"stale"' } }), env);
    expect(stale.status).toBe(200);
    // The origin is written into the page, so another origin is another ETag.
    expect((await appPage(new Request("https://editor2.test/app"), env)).headers.get("etag")).not.toBe(etag);
    expect(etagMatches(null, etag)).toBe(false);
    expect(etagMatches("*", etag)).toBe(true);
  });

  test("CSP: Studio's srcdoc policy, frame-src for site previews, frame-ancestors only Studio", async () => {
    const csp = (await appPage(new Request("https://editor.test/app"), env)).headers.get("content-security-policy")!;
    expect(csp).toBe(appPageCsp(studioOrigins(env), "https://editor.test"));
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("connect-src wss://editor.test https://editor.test/rum;"); // the watch channel and the RUM beacon, no other fetch
    // Any https preview host: a site's own domain (acme.vtex.app) is not on a fixed list.
    expect(APP_FRAME_SRC).toBe("https:");
    expect(csp).toContain("frame-src https:;");
    expect(csp).toContain("frame-ancestors https://studio.decocms.com https://studio-stg.decocms.com https://studio.test");
    expect(csp).not.toContain("frame-ancestors *");
    // The page's own code and CSS from this origin's /app-assets/; the video encoder (web/editor/optimized-assets.ts)
    // is imported from this origin's /studio-modules/ (scripts only).
    expect(csp).toContain("script-src 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' https://editor.test/app-assets/ https://editor.test/studio-modules/;");
    expect(csp).toContain("style-src 'unsafe-inline' https://editor.test/app-assets/;");
    expect(MEDIA_ENCODER_PATH.startsWith(STUDIO_MODULES_PREFIX)).toBe(true);
  });

  test("STUDIO_ORIGIN is not duplicated", () => {
    expect(studioOrigins({ STUDIO_ORIGIN: "https://studio.decocms.com/" })).toEqual(["https://studio.decocms.com", "https://studio-stg.decocms.com"]);
  });

  test("the worker and the page agree on the meta name", () => {
    expect(hostTransport.STUDIO_ORIGINS_META).toBe(STUDIO_ORIGINS_META);
  });

  test("the resource advertises the URL in _meta['deco/appUrl']", async () => {
    const req = new Request("https://editor.test/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri: "ui://sites/editor" } }) });
    const out = (await (await handleMcp(req, env as never, { bearer: "x" })).json()) as any;
    expect(out.result.contents[0]._meta["deco/appUrl"]).toBe("https://editor.test/app");
    // The srcdoc resource stays the self-contained bundle, with the editor origin written in.
    expect(out.result.contents[0].text).toContain("inline()");
    expect(out.result.contents[0].text).not.toContain("/app-assets/");
    expect(out.result.contents[0].text).toContain('<meta name="deco-editor-origin" content="https://editor.test">');
  });
});

describe("host transport", () => {
  const doc = (allowed: string, referrer = "") => ({ referrer, querySelector: () => ({ getAttribute: () => allowed }) }) as never;
  const ancestors = (...o: string[]) => Object.assign([...o], { length: o.length });

  test("accepts an allowed Studio parent (ancestorOrigins, else referrer)", () => {
    expect(hostTransport.studioHostOrigin(doc("https://studio.decocms.com"), { origin: "https://editor.test", ancestorOrigins: ancestors("https://studio.decocms.com") })).toBe("https://studio.decocms.com");
    expect(hostTransport.studioHostOrigin(doc("https://studio.decocms.com", "https://studio.decocms.com/acme/x"), { origin: "https://editor.test" })).toBe("https://studio.decocms.com");
  });

  test("rejects any other parent", () => {
    expect(hostTransport.studioHostOrigin(doc("https://studio.decocms.com"), { origin: "https://editor.test", ancestorOrigins: ancestors("https://evil.test") })).toBeNull();
    expect(hostTransport.studioHostOrigin(doc("https://studio.decocms.com", "https://evil.test/"), { origin: "https://editor.test" })).toBeNull();
    expect(hostTransport.studioHostOrigin(doc(""), { origin: "https://editor.test" })).toBeNull();
    expect(hostTransport.inSandboxProxy({ referrer: "" }, { origin: "https://ab12.apps.decocms.com", ancestorOrigins: ancestors("https://ab12.apps.decocms.com") })).toBe(true);
    expect(hostTransport.inSandboxProxy({ referrer: "" }, { origin: "https://editor.test", ancestorOrigins: ancestors("https://ab12.apps.decocms.com") })).toBe(true);
    expect(hostTransport.inSandboxProxy({ referrer: "https://ab12.apps.decocms.com/sandbox.html" }, { origin: "https://ab12.apps.decocms.com" })).toBe(true);
    expect(hostTransport.inSandboxProxy({ referrer: "" }, { origin: "https://editor.test", ancestorOrigins: ancestors("https://studio.decocms.com") })).toBe(false);
    expect(hostTransport.inSandboxProxy({ referrer: "" }, { origin: "https://editor.test", ancestorOrigins: ancestors("https://evil.apps.decocms.com.evil.test") })).toBe(false);
    expect(hostTransport.inSandboxProxy({ referrer: "" }, { origin: "https://editor.test" })).toBe(false);
  });

  test("posts only to the host origin and only accepts its messages", async () => {
    const sent: Array<[unknown, string]> = [];
    let listener: ((e: MessageEvent) => void) | undefined;
    const target = { postMessage: (m: unknown, o: string) => void sent.push([m, o]) } as never;
    const events = { addEventListener: (_: string, l: never) => void (listener = l), removeEventListener: () => void (listener = undefined) } as never;
    const t = new hostTransport.OriginPinnedTransport(target, "https://studio.decocms.com", events);
    const got: unknown[] = [];
    t.onmessage = (m) => void got.push(m);
    await t.start();
    await t.send({ jsonrpc: "2.0", id: 1, method: "ui/initialize" } as never);
    expect(sent).toEqual([[{ jsonrpc: "2.0", id: 1, method: "ui/initialize" }, "https://studio.decocms.com"]]);
    const msg = { jsonrpc: "2.0", id: 1, result: {} };
    listener!({ origin: "https://evil.test", source: target, data: msg } as never);
    listener!({ origin: "https://studio.decocms.com", source: {}, data: msg } as never);
    listener!({ origin: "https://studio.decocms.com", source: target, data: { not: "rpc" } } as never);
    listener!({ origin: "https://studio.decocms.com", source: target, data: msg } as never);
    expect(got).toEqual([msg]);
    await t.close();
    expect(listener).toBeUndefined();
  });
});
