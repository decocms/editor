import { afterEach, describe, expect, mock, test } from "bun:test";

mock.module("../dist-mcp/index.html", () => ({ default: "<html><head></head><body>app</body></html>" }));
const { handleMcp } = await import("../src/mcp");

const kv = () => {
  const m = new Map<string, string>();
  return { get: async (k: string) => m.get(k) ?? null, put: async (k: string, v: string) => void m.set(k, v), delete: async (k: string) => void m.delete(k) };
};
const env = { STUDIO_ORIGIN: "https://studio.test", OAUTH_KV: kv(), SESSION_SECRET: "x", ASSETS: {} } as never;

// `grant`: the connecting person's Studio token (the OAuth provider resolves it before handleMcp runs).
const rpc = (method: string, params: unknown = {}, headers: Record<string, string> = {}, grant: { bearer: string } | null = { bearer: "grant-token" }) =>
  handleMcp(new Request("https://sites.test/mcp", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }), env, grant);

// A JWT-shaped x-studio-token whose payload names the org (Studio signs it; the Worker only reads the org slug).
const studioToken = `h.${btoa(JSON.stringify({ sub: "u1", metadata: { organizationSlug: "acme" } })).replace(/=+$/, "")}.s`;

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("mcp", () => {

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

  test("with no grant and no x-studio-token, a tool call asks to reconnect", async () => {
    const out = (await (await rpc("tools/call", { name: "open_site_editor", arguments: { site: "docs", org: "acme" } }, {}, null)).json()) as any;
    expect(out.result.isError).toBe(true);
    expect(out.result.content[0].text).toContain("Reconnect");
  });

  // Studio's existing CMS route answers access; delivery's latest.json gives the preview host. No Studio change.
  const fakeStudio = (calls: Array<{ url: string; auth: string | null }>) =>
    (async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), auth: new Headers(init?.headers).get("authorization") });
      if (String(url).startsWith("https://delivery.decocms.com/")) return Response.json({ previewHosts: ["127.0.0.1", "localhost", "www.decocms.com"] });
      return Response.json({ drafts: [] });
    }) as typeof fetch;

  test("outside Studio (Claude etc.) the tools act as the person who connected, org required", async () => {
    const calls: Array<{ url: string; auth: string | null }> = [];
    globalThis.fetch = fakeStudio(calls);
    const missingOrg = (await (await rpc("tools/call", { name: "site_access", arguments: { site: "docs" } })).json()) as any;
    expect(missingOrg.error.message).toContain("org is required");
    const out = (await (await rpc("tools/call", { name: "site_access", arguments: { site: "docs", org: "acme" } })).json()) as any;
    expect(out.result.isError).toBe(false);
    expect(calls[0]).toEqual({ url: "https://studio.test/api/cms/docs/drafts", auth: "Bearer grant-token" });
    expect(out.result.structuredContent.access.previewUrl).toBe("https://www.decocms.com");
  });

  test("inside Studio, x-studio-token wins over the grant: sent as Bearer, org from the token", async () => {
    const calls: Array<{ url: string; auth: string | null }> = [];
    globalThis.fetch = fakeStudio(calls);
    const out = (await (await rpc("tools/call", { name: "open_site_editor", arguments: { site: "docs2" } }, { "x-studio-token": studioToken })).json()) as any;
    expect(out.result.isError).toBe(false);
    expect(out.result.structuredContent.org).toBe("acme");
    expect(calls[0]).toEqual({ url: "https://studio.test/api/cms/docs2/drafts", auth: `Bearer ${studioToken}` });
  });

  test("a 403 from Studio becomes a tool error, not a crash", async () => {
    globalThis.fetch = (async () => new Response("no", { status: 403 })) as unknown as typeof fetch;
    const out = (await (await rpc("tools/call", { name: "site_access", arguments: { site: "other", org: "acme" } }, { "x-studio-token": studioToken })).json()) as any;
    expect(out.result.isError).toBe(true);
    expect(out.result.content[0].text).toContain("do not have access");
  });

  test("rejects non-slug input", async () => {
    const out = (await (await rpc("tools/call", { name: "site_access", arguments: { site: "../x" } }, { "x-studio-token": studioToken })).json()) as any;
    expect(out.error.message).toContain("slugs");
  });
});
