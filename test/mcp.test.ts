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

  test("the app page names the Worker origin (Studio's sandboxed iframe has an opaque origin)", async () => {
    const out = (await (await rpc("resources/read", { uri: "ui://sites/editor" })).json()) as any;
    expect(out.result.contents[0].text).toBe('<html><head><meta name="deco-editor-origin" content="https://sites.test"></head><body>app</body></html>');
  });

  test("with no grant and no x-studio-token, a tool call asks to reconnect", async () => {
    const out = (await (await rpc("tools/call", { name: "open_site_editor", arguments: { site: "docs", org: "acme" } }, {}, null)).json()) as any;
    expect(out.result.isError).toBe(true);
    expect(out.result.content[0].text).toContain("Reconnect");
  });

  // Studio's management MCP answers in SSE when the client accepts it: one `data:` event with the JSON-RPC answer.
const selfMcpAnswer = () => {
  const items = [
    { id: "vir_1", title: "Docs", icon: null, metadata: { siteSlug: "docs", blocksV8: true } },
    { id: "vir_2", title: "Docs 2", icon: null, metadata: { siteSlug: "docs2", blocksV8: true } },
    { id: "vir_3", title: "Switch off", icon: null, metadata: { siteSlug: "old" } },
    { id: "vir_4", title: "Agent", icon: null, metadata: {} },
  ];
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "{}" }], structuredContent: { items } } });
  return new Response(`event: message\ndata: ${body}\n\n`, { headers: { "content-type": "text/event-stream" } });
};

// Studio's existing CMS route answers access; delivery's latest.json gives the preview host. No Studio change.
  const fakeStudio = (calls: Array<{ url: string; auth: string | null }>) =>
    (async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), auth: new Headers(init?.headers).get("authorization") });
      if (String(url).startsWith("https://delivery.decocms.com/")) return Response.json({ previewHosts: ["127.0.0.1", "localhost", "www.decocms.com"] });
      if (String(url).endsWith("/mcp/self")) return selfMcpAnswer();
      return Response.json({ drafts: [] });
    }) as typeof fetch;

  test("list_sites keeps every project with a site slug, Blocks v8 switch on or off (SSE answer from Studio's management MCP)", async () => {
    const calls: Array<{ url: string; auth: string | null }> = [];
    globalThis.fetch = fakeStudio(calls);
    const out = (await (await rpc("tools/call", { name: "list_sites", arguments: { org: "acme" } })).json()) as any;
    expect(out.result.structuredContent.sites.map((s: any) => [s.site, s.blocksV8])).toEqual([["docs", true], ["docs2", true], ["old", false]]);
    expect(calls[0]!.url).toBe("https://studio.test/api/acme/mcp/self");
  });

  test("update_site_settings writes the metadata keys through Studio's update tool, after the access check", async () => {
    const bodies: any[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (String(url).startsWith("https://delivery.decocms.com/")) return new Response("", { status: 404 });
      if (String(url).endsWith("/mcp/self")) {
        const body = JSON.parse(String(init?.body));
        bodies.push(body);
        if (body.params.name === "COLLECTION_VIRTUAL_MCP_UPDATE") {
          const item = { id: "vir_1", title: "Docs", metadata: { siteSlug: "docs", blocksV8: true, previewServerUrl: "https://docs.example.com" } };
          return Response.json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "{}" }], structuredContent: { item } } });
        }
        return selfMcpAnswer();
      }
      return Response.json({ drafts: [] });
    }) as typeof fetch;
    const out = (await (
      await rpc("tools/call", { name: "update_site_settings", arguments: { org: "acme", site: "docs", previewServerUrl: "docs.example.com/any/path" } })
    ).json()) as any;
    expect(out.result.isError).toBe(false);
    expect(out.result.structuredContent.settings.previewServerUrl).toBe("https://docs.example.com");
    const update = bodies.find((b) => b.params.name === "COLLECTION_VIRTUAL_MCP_UPDATE");
    expect(update.params.arguments).toEqual({ id: "vir_1", data: { metadata: { previewServerUrl: "https://docs.example.com" } } });
  });

  test("update_draft_label rewrites metadata.releases through Studio's update tool, keeping Studio's other entries", async () => {
    const bodies: any[] = [];
    const releases = [{ branch: "rui-aa11bb22", name: "Menu copy", color: "orange", createdBy: "u2", runtime: "cms" }];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (String(url).startsWith("https://delivery.decocms.com/")) return new Response("", { status: 404 });
      if (String(url).endsWith("/mcp/self")) {
        const body = JSON.parse(String(init?.body));
        bodies.push(body);
        const items = [{ id: "vir_1", title: "Docs", metadata: { siteSlug: "docs", blocksV8: true, releases } }];
        const out = body.params.name === "COLLECTION_VIRTUAL_MCP_UPDATE" ? { item: items[0] } : { items };
        return Response.json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "{}" }], structuredContent: out } });
      }
      return Response.json({ drafts: [] });
    }) as typeof fetch;
    const out = (await (await rpc("tools/call", { name: "update_draft_label", arguments: { org: "acme", site: "docs", branch: "rui-aa11bb22", name: "Footer" } })).json()) as any;
    expect(out.result.isError).toBe(false);
    expect(out.result.structuredContent.labels).toEqual([{ branch: "rui-aa11bb22", name: "Footer", color: "orange" }]);
    const update = bodies.find((b) => b.params.name === "COLLECTION_VIRTUAL_MCP_UPDATE");
    expect(update.params.arguments).toEqual({ id: "vir_1", data: { metadata: { releases: [{ ...releases[0], name: "Footer" }] } } });

    const bad = (await (await rpc("tools/call", { name: "update_draft_label", arguments: { org: "acme", site: "docs", branch: "rui-aa11bb22", color: "green" } })).json()) as any;
    expect(bad.error?.message ?? bad.result?.content?.[0]?.text).toContain("A draft label needs");
  });

  test("update_site_settings refuses a key it does not own and a non-http address", async () => {
    globalThis.fetch = fakeStudio([]);
    for (const extra of [{ siteSlug: "other" }, { previewServerUrl: "javascript:alert(1)" }, { fastPreviewInPlace: "yes" }]) {
      const out = (await (await rpc("tools/call", { name: "update_site_settings", arguments: { org: "acme", site: "docs", ...extra } })).json()) as any;
      expect(out.error?.message ?? out.result?.content?.[0]?.text).toContain("previewServerUrl must be");
    }
  });

  test("a site that is not a project of the org is not found", async () => {
    globalThis.fetch = fakeStudio([]);
    const out = (await (await rpc("tools/call", { name: "site_access", arguments: { site: "elsewhere", org: "acme" } })).json()) as any;
    expect(out.result.isError).toBe(true);
    expect(out.result.content[0].text).toContain("not found");
  });

  test("outside Studio (Claude etc.) the tools act as the person who connected, org required", async () => {
    const calls: Array<{ url: string; auth: string | null }> = [];
    globalThis.fetch = fakeStudio(calls);
    const missingOrg = (await (await rpc("tools/call", { name: "site_access", arguments: { site: "docs" } })).json()) as any;
    expect(missingOrg.error.message).toContain("org is required");
    const out = (await (await rpc("tools/call", { name: "site_access", arguments: { site: "docs", org: "acme" } })).json()) as any;
    expect(out.result.isError).toBe(false);
    expect(calls[0]).toEqual({ url: "https://studio.test/api/cms/docs/drafts", auth: "Bearer grant-token" });
    expect(out.result.structuredContent.access.previewUrl).toBe("https://www.decocms.com");
    expect(out.result.structuredContent.access.project).toEqual({ id: "vir_1", title: "Docs", assetStorageConfigId: null });
  });

  test("inside Studio, x-studio-token wins over the grant: sent as Bearer, org from the token", async () => {
    const calls: Array<{ url: string; auth: string | null }> = [];
    globalThis.fetch = fakeStudio(calls);
    const out = (await (await rpc("tools/call", { name: "open_site_editor", arguments: { site: "docs2" } }, { "x-studio-token": studioToken })).json()) as any;
    expect(out.result.isError).toBe(false);
    expect(out.result.structuredContent.org).toBe("acme");
    expect(calls[0]).toEqual({ url: "https://studio.test/api/cms/docs2/drafts", auth: `Bearer ${studioToken}` });
  });

  test("inside Studio, open_site_editor with no arguments returns the org's sites to pick from", async () => {
    globalThis.fetch = fakeStudio([]);
    const out = (await (await rpc("tools/call", { name: "open_site_editor", arguments: {} }, { "x-studio-token": studioToken })).json()) as any;
    expect(out.result.isError).toBe(false);
    expect(out.result.structuredContent.org).toBe("acme");
    expect(out.result.structuredContent.site).toBeNull();
    expect(out.result.structuredContent.sites.map((s: any) => s.site)).toEqual(["docs", "docs2", "old"]);
  });

  test("inside Studio, open_site_editor with no site opens the org's only site", async () => {
    globalThis.fetch = (async (url: string) => {
      if (String(url).startsWith("https://delivery.decocms.com/")) return Response.json({ previewHosts: ["www.decocms.com"] });
      if (String(url).endsWith("/mcp/self")) {
        const items = [{ id: "vir_1", title: "Docs", icon: null, metadata: { siteSlug: "docs", blocksV8: true } }, { id: "vir_4", title: "Agent", metadata: {} }];
        return Response.json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "{}" }], structuredContent: { items } } });
      }
      return Response.json({ drafts: [] });
    }) as typeof fetch;
    const out = (await (await rpc("tools/call", { name: "open_site_editor", arguments: {} }, { "x-studio-token": studioToken })).json()) as any;
    expect(out.result.isError).toBe(false);
    expect(out.result.structuredContent).toMatchObject({ org: "acme", site: "docs" });
    expect(out.result.structuredContent.access.canRead).toBe(true);
  });

  test("inside Studio, open_site_editor with no site opens the org's only site even with its Blocks v8 switch off", async () => {
    globalThis.fetch = (async (url: string) => {
      if (String(url).startsWith("https://delivery.decocms.com/")) return Response.json({ previewHosts: ["www.decocms.com"] });
      if (String(url).endsWith("/mcp/self")) {
        const items = [{ id: "vir_5", title: "Migrating", icon: null, metadata: { siteSlug: "migrating" } }, { id: "vir_4", title: "Agent", metadata: {} }];
        return Response.json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "{}" }], structuredContent: { items } } });
      }
      return Response.json({ drafts: [] });
    }) as typeof fetch;
    const out = (await (await rpc("tools/call", { name: "open_site_editor", arguments: {} }, { "x-studio-token": studioToken })).json()) as any;
    expect(out.result.isError).toBe(false);
    expect(out.result.structuredContent).toMatchObject({ org: "acme", site: "migrating" });
    expect(out.result.structuredContent.access.canRead).toBe(true);
    expect(out.result.structuredContent.access.blocksV8).toBe(false);
  });

  test("outside Studio, open_site_editor with no arguments still asks for the org", async () => {
    const out = (await (await rpc("tools/call", { name: "open_site_editor", arguments: {} })).json()) as any;
    expect(out.error.message).toContain("org is required");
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
