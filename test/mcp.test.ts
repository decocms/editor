import { afterEach, describe, expect, mock, test } from "bun:test";

mock.module("../dist-mcp/index.html", () => ({ default: "<html><head></head><body>app</body></html>" }));
const { handleMcp } = await import("../src/mcp");

const kv = () => {
  const m = new Map<string, string>();
  return { get: async (k: string) => m.get(k) ?? null, put: async (k: string, v: string) => void m.set(k, v), delete: async (k: string) => void m.delete(k) };
};
const env = { MCP_AUTH_TOKEN: "secret", STUDIO_ORIGIN: "https://studio.test", SITES_KV: kv(), SESSION_SECRET: "x", ASSETS: {} } as never;

const rpc = (method: string, params: unknown = {}, headers: Record<string, string> = { authorization: "Bearer secret" }) =>
  handleMcp(new Request("https://sites.test/mcp", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }), env);

// A JWT-shaped x-studio-token whose payload names the org (Studio signs it; the Worker only reads the org slug).
const studioToken = `h.${btoa(JSON.stringify({ sub: "u1", metadata: { organizationSlug: "acme" } })).replace(/=+$/, "")}.s`;

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("mcp", () => {
  test("rejects a missing or wrong bearer", async () => {
    expect((await rpc("tools/list", {}, {})).status).toBe(401);
    expect((await rpc("tools/list", {}, { authorization: "Bearer nope" })).status).toBe(401);
  });

  test("lists the editor tool with its ui resource", async () => {
    const out = (await (await rpc("tools/list")).json()) as any;
    expect(out.result.tools.find((t: any) => t.name === "open_site_editor")._meta.ui.resourceUri).toBe("ui://sites/editor");
  });

  test("serves the app with frame domains for the nested preview", async () => {
    const out = (await (await rpc("resources/read", { uri: "ui://sites/editor" })).json()) as any;
    const c = out.result.contents[0];
    expect(c.mimeType).toBe("text/html;profile=mcp-app");
    expect(c._meta.ui.csp.frameDomains).toContain("https://*.decocms.com");
  });

  test("tools/call needs Studio's x-studio-token", async () => {
    const out = (await (await rpc("tools/call", { name: "open_site_editor", arguments: { site: "docs" } })).json()) as any;
    expect(out.result.isError).toBe(true);
  });

  test("forwards x-studio-token to Studio's access endpoint, org from the token", async () => {
    const calls: Array<{ url: string; token: string | null }> = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), token: new Headers(init?.headers).get("x-studio-token") });
      return Response.json({ org: { id: "o", slug: "acme", name: "Acme" }, site: "docs", project: { id: "p", title: "Docs" }, blocksV8: true, role: "admin", canRead: true, canWrite: true, cmsFeature: true, previewUrl: "https://docs.decocms.com" });
    }) as typeof fetch;
    const out = (await (await rpc("tools/call", { name: "open_site_editor", arguments: { site: "docs" } }, { authorization: "Bearer secret", "x-studio-token": studioToken })).json()) as any;
    expect(out.result.isError).toBe(false);
    expect(out.result.structuredContent.access.previewUrl).toBe("https://docs.decocms.com");
    expect(calls[0]).toEqual({ url: "https://studio.test/api/acme/sites/docs/access", token: studioToken });
  });

  test("a 403 from Studio becomes a tool error, not a crash", async () => {
    globalThis.fetch = (async () => new Response("no", { status: 403 })) as unknown as typeof fetch;
    const out = (await (await rpc("tools/call", { name: "site_access", arguments: { site: "other", org: "acme" } }, { authorization: "Bearer secret", "x-studio-token": studioToken })).json()) as any;
    expect(out.result.isError).toBe(true);
    expect(out.result.content[0].text).toContain("do not have access");
  });

  test("rejects non-slug input", async () => {
    const out = (await (await rpc("tools/call", { name: "site_access", arguments: { site: "../x" } }, { authorization: "Bearer secret", "x-studio-token": studioToken })).json()) as any;
    expect(out.error.message).toContain("slugs");
  });
});
