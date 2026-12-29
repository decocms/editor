import { describe, expect, mock, test } from "bun:test";

mock.module("../dist-mcp/index.html", () => ({ default: "<html><head></head><body>app</body></html>" }));
const { APP_FRAME_SRC, appPage, appPageCsp, studioOrigins, STUDIO_ORIGINS_META } = await import("../src/app-page");
const { handleMcp } = await import("../src/mcp");
const hostTransport = await import("../web/host-transport");

const env = { STUDIO_ORIGIN: "https://studio.test" };

describe("GET /app", () => {
  test("serves the app page with the editor origin and the allowed Studio origins", async () => {
    const res = appPage(new Request("https://editor.test/app"), env);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(res.headers.get("set-cookie")).toBeNull();
    const html = await res.text();
    expect(html).toContain('<meta name="deco-editor-origin" content="https://editor.test">');
    expect(html).toContain(`<meta name="${STUDIO_ORIGINS_META}" content="https://studio.decocms.com https://studio-stg.decocms.com https://studio.test">`);
    expect(html).toContain("<body>app</body>");
  });

  test("CSP: Studio's srcdoc policy, frame-src for site previews, frame-ancestors only Studio", () => {
    const csp = appPage(new Request("https://editor.test/app"), env).headers.get("content-security-policy")!;
    expect(csp).toBe(appPageCsp(studioOrigins(env), "https://editor.test"));
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("connect-src wss://editor.test https://editor.test/rum;"); // the watch channel and the RUM beacon, no other fetch
    // Any https preview host: a site's own domain (acme.vtex.app) is not on a fixed list.
    expect(APP_FRAME_SRC).toBe("https:");
    expect(csp).toContain("frame-src https:;");
    expect(csp).toContain("frame-ancestors https://studio.decocms.com https://studio-stg.decocms.com https://studio.test");
    expect(csp).not.toContain("frame-ancestors *");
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
  });

  test("only deco.chat is asked for the fixed sandbox address a site can trust", async () => {
    const read = async (headers: Record<string, string>) => {
      const req = new Request("https://editor.test/mcp", { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri: "ui://sites/editor" } }) });
      return ((await (await handleMcp(req, env as never, { bearer: "x" })).json()) as any).result.contents[0]._meta.ui;
    };
    expect((await read({ "x-deco-chat-identity": "seal" })).domain).toBe("editor.apps.decocms.com");
    expect(await read({})).not.toHaveProperty("domain");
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
