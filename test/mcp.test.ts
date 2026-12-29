import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { claims, fakeStudio, memoryKv, mint, resetTokenCaches, type FakeStudio } from "./app-token-helpers";

mock.module("../dist-mcp/index.html", () => ({ default: "<html><head></head><body>app</body></html>" }));
const { handleMcp } = await import("../src/mcp");

// The site's object: its settings (GET, PATCH) and the context it got.
const objectCalls: Array<{ url: string; method: string; ctx: any; body: string | null }> = [];
let objectSettings = { previewServerUrl: "https://preview.docs.com", productionUrl: null as string | null, fastPreviewInPlace: false, source: "studio" };
const env = {
  STUDIO_ORIGIN: "https://studio.test",
  OAUTH_KV: memoryKv(),
  SESSION_SECRET: "x",
  ASSETS: {},
  CMS_EDITOR_SITES: "*",
  DELIVERY: {},
  CMS_SITE: {
    idFromName: (n: string) => n,
    get: () => ({
      fetch: async (url: string, init: RequestInit) => {
        const raw = new Headers(init.headers).get("x-editor-ctx");
        objectCalls.push({ url, method: init.method ?? "GET", ctx: raw ? JSON.parse(decodeURIComponent(raw)) : null, body: (init.body as string) ?? null });
        if (init.method === "PATCH") objectSettings = { ...objectSettings, ...JSON.parse(String(init.body)), source: "editor" };
        return Response.json(url.endsWith("/settings") ? objectSettings : { drafts: [] });
      },
    }),
  },
} as never;

// The org's sites in the app tokens Studio issues: acme-org has docs and docs2; docs2 is read only.
const token = (over: Record<string, unknown> = {}) =>
  mint(
    claims({
      org: { id: "org_1", slug: "acme" },
      sites: {
        docs: { projectId: "vir_1", perms: ["editor:site.read", "editor:draft.write", "editor:settings.write"], settings: { previewServerUrl: "https://preview.docs.com", productionUrl: null, fastPreviewInPlace: false } },
        docs2: { projectId: "vir_2", perms: ["editor:site.read"] },
      },
      ...over,
    }),
  );

// `grant`: the connecting person's Studio token (the OAuth provider resolves it before handleMcp runs).
const rpc = (method: string, params: unknown = {}, headers: Record<string, string> = {}, grant: { bearer: string } | null = { bearer: "grant-token" }) =>
  handleMcp(new Request("https://sites.test/mcp", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }), env, grant);

// A JWT-shaped x-studio-token whose payload names the org (Studio signs it; the Worker only reads the org slug).
const studioTokenOf = (sub: string, org = "acme") => `h.${btoa(JSON.stringify({ sub, metadata: { organizationSlug: org } })).replace(/=+$/, "")}.s`;
const studioToken = studioTokenOf("usr_ana");

const realFetch = globalThis.fetch;
let studio: FakeStudio;
const studioCalls: Array<{ url: string; auth: string | null }> = [];
beforeEach(() => {
  resetTokenCaches();
  (env as unknown as { OAUTH_KV: ReturnType<typeof memoryKv> }).OAUTH_KV.map.clear();
  objectCalls.length = 0;
  studioCalls.length = 0;
  objectSettings = { previewServerUrl: "https://preview.docs.com", productionUrl: null, fastPreviewInPlace: false, source: "studio" };
  studio = fakeStudio(async (url, init) => {
    studioCalls.push({ url, auth: new Headers(init?.headers).get("authorization") });
    if (url.startsWith("https://delivery.decocms.com/")) return Response.json({ previewHosts: ["127.0.0.1", "localhost", "www.decocms.com"] });
    if (url.endsWith("/mcp/self")) return selfMcpAnswer();
    return new Response("unexpected", { status: 599 });
  });
  studio.issue = () => token();
  globalThis.fetch = studio.fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

// Studio's management MCP answers in SSE when the client accepts it: one `data:` event with the JSON-RPC answer.
const selfMcpAnswer = () => {
  const items = [
    { id: "vir_1", title: "Docs", icon: null, metadata: { siteSlug: "docs", blocksV8: true } },
    { id: "vir_2", title: "Docs 2", icon: null, metadata: { siteSlug: "docs2", blocksV8: true } },
    { id: "vir_3", title: "Switch off", icon: null, metadata: { siteSlug: "switch-off", blocksV8: false } },
    { id: "vir_5", title: "No switch", icon: null, metadata: { siteSlug: "no-switch" } },
    { id: "vir_4", title: "Agent", icon: null, metadata: {} },
  ];
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "{}" }], structuredContent: { items } } });
  return new Response(`event: message\ndata: ${body}\n\n`, { headers: { "content-type": "text/event-stream" } });
};

describe("mcp", () => {

  test("lists the editor tool with its ui resource", async () => {
    const out = (await (await rpc("tools/list")).json()) as any;
    const open = out.result.tools.find((t: any) => t.name === "open_site_editor");
    expect(open._meta.ui.resourceUri).toBe("ui://sites/editor");
    // The name that MCP hosts show for the app.
    expect(open.title).toBe("Editor");
  });

  test("serves the app with frame domains for the nested preview", async () => {
    const out = (await (await rpc("resources/read", { uri: "ui://sites/editor" })).json()) as any;
    const c = out.result.contents[0];
    expect(c.mimeType).toBe("text/html;profile=mcp-app");
    expect(c._meta.ui.csp.frameDomains).toContain("https://*.decocms.com");
    expect(c._meta.ui.csp.frameDomains).toContain("https:");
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
  test("list_sites keeps every project with a site slug and never reads the Blocks v8 switch (SSE answer from Studio's management MCP)", async () => {
    const out = (await (await rpc("tools/call", { name: "list_sites", arguments: { org: "acme" } })).json()) as any;
    // "Agent" has no site slug: listed with site null; listing writes nothing (it gets one when opened).
    expect(out.result.structuredContent.sites.map((s: any) => s.site)).toEqual(["docs", "docs2", "switch-off", "no-switch", null]);
    for (const s of out.result.structuredContent.sites) expect(s).not.toHaveProperty("blocksV8");
    expect(studioCalls[0]!.url).toBe("https://studio.test/api/acme/mcp/self");
  });

  test("update_site_settings changes the settings in the site's object (editor:settings.write), never in Studio", async () => {
    const out = (await (
      await rpc("tools/call", { name: "update_site_settings", arguments: { org: "acme", site: "docs", previewServerUrl: "docs.example.com/any/path" } })
    ).json()) as any;
    expect(out.result.isError).toBe(false);
    expect(out.result.structuredContent.settings).toEqual({ previewServerUrl: "https://docs.example.com", productionUrl: null, fastPreviewInPlace: false });
    const patch = objectCalls.find((c) => c.method === "PATCH")!;
    expect(patch.url).toBe("https://cms-site/docs/settings");
    expect(JSON.parse(patch.body!)).toEqual({ previewServerUrl: "https://docs.example.com" });
    expect(studio.calls.some((c) => c.endsWith("/mcp/self"))).toBe(false);
  });

  test("update_site_settings without editor:settings.write is refused before the object", async () => {
    const out = (await (await rpc("tools/call", { name: "update_site_settings", arguments: { org: "acme", site: "docs2", fastPreviewInPlace: true } })).json()) as any;
    expect(out.result.isError).toBe(true);
    expect(out.result.content[0].text).toContain("editor:settings.write");
    expect(out.result.structuredContent).toMatchObject({ status: 403, code: "forbidden" });
    expect(objectCalls).toHaveLength(0);
  });

  test("update_site_settings refuses a key it does not own and a non-http address", async () => {
    for (const extra of [{ siteSlug: "other" }, { previewServerUrl: "javascript:alert(1)" }, { fastPreviewInPlace: "yes" }]) {
      const out = (await (await rpc("tools/call", { name: "update_site_settings", arguments: { org: "acme", site: "docs", ...extra } })).json()) as any;
      expect(out.result.isError).toBe(true);
      expect(out.result.structuredContent).toMatchObject({ status: 400, code: "invalid_arguments" });
    }
  });

  test("a site that the token does not name is not found", async () => {
    const out = (await (await rpc("tools/call", { name: "site_access", arguments: { site: "elsewhere", org: "acme" } })).json()) as any;
    expect(out.result.isError).toBe(true);
    expect(out.result.content[0].text).toContain("not found");
  });

  test("outside Studio (Claude etc.) the tools act as the person who connected (their token exchanged once), org required", async () => {
    const missingOrg = (await (await rpc("tools/call", { name: "site_access", arguments: { site: "docs" } })).json()) as any;
    expect(missingOrg.error.message).toContain("org is required");
    const out = (await (await rpc("tools/call", { name: "site_access", arguments: { site: "docs", org: "acme" } })).json()) as any;
    expect(out.result.isError).toBe(false);
    expect(studio.calls).toEqual(["/api/_apps/editor/token", "/api/auth/jwks"]);
    const access = out.result.structuredContent.access;
    expect(access.previewUrl).toBe("https://preview.docs.com");
    expect(access.project).toEqual({ id: "vir_1", title: "docs" });
    expect(access.canWrite).toBe(true);
    expect(objectCalls[0]!.ctx.owner).toEqual({ id: "org_1", slug: "acme" });
  });

  test("inside Studio, the app token wins over the grant: the CMS acts as the viewer, org from the token", async () => {
    const viewer = await token({ sub: "usr_viewer", cred: "session" });
    const out = (await (await rpc("tools/call", { name: "list_drafts", arguments: { site: "docs" } }, { "x-deco-app-token": viewer, "x-studio-token": studioTokenOf("usr_viewer") }, null)).json()) as any;
    expect(out.result.isError).toBe(false);
    expect(out.result.structuredContent).toEqual({ drafts: [] });
    expect(objectCalls[0]!.ctx).toMatchObject({ userId: "usr_viewer", via: "editor" });
    // Studio's drafts list (src/cms/studio-drafts.ts), with the person's Studio sign-in; no other call to Studio.
    expect(studio.calls).toEqual(["/api/auth/jwks", "/api/cms/docs/drafts"]);
  });

  test("a CMS tool's result carries its Server-Timing in _meta, as the standalone route's header", async () => {
    const viewer = await token({ sub: "usr_viewer", cred: "session" });
    const call = async (name: string, args: Record<string, unknown>) =>
      ((await (await rpc("tools/call", { name, arguments: { site: "docs", ...args } }, { "x-deco-app-token": viewer, "x-studio-token": studioTokenOf("usr_viewer") }, null)).json()) as any).result;
    // A call to the site's object: its own entry (`do`), the CMS call and the Worker's total.
    const read = await call("get_site_settings", {});
    expect(read.isError).toBe(false);
    expect(read._meta["deco/server-timing"]).toMatch(/^do;desc="[^"]*";dur=\d+, cms;dur=\d+, total;dur=\d+$/);
    // A refused call has one too (nothing reached the object).
    const refused = await call("get_draft", { name: "../x" });
    expect(refused.isError).toBe(true);
    expect(refused._meta["deco/server-timing"]).toMatch(/^total;dur=\d+$/);
  });

  test("inside Studio, a generic x-studio-token alone never reaches the CMS", async () => {
    const out = (await (await rpc("tools/call", { name: "list_drafts", arguments: { site: "docs", org: "acme" } }, { "x-studio-token": studioToken })).json()) as any;
    expect(out.result.isError).toBe(true);
    expect(out.result.content[0].text).toContain("sent no deco Editor token");
    expect(out.result.content[0].text).toContain("check them in the editor's App Context on the next turn");
    const access = (await (await rpc("tools/call", { name: "site_access", arguments: { site: "docs", org: "acme" } }, { "x-studio-token": studioToken })).json()) as any;
    expect(access.result.isError).toBe(true);
    expect(objectCalls).toHaveLength(0);
    expect(studio.calls).not.toContain("/api/_apps/editor/token");
  });

  test("inside Studio, a forged app token is refused", async () => {
    const forged = (await token({ sub: "usr_admin" })).replace(/\.[^.]+$/, ".");
    const out = (await (await rpc("tools/call", { name: "list_drafts", arguments: { site: "docs", org: "acme" } }, { "x-deco-app-token": forged }, null)).json()) as any;
    expect(out.result.isError).toBe(true);
    expect(out.result.content[0].text).toContain("Invalid deco Editor token");
    expect(objectCalls).toHaveLength(0);
  });

  test("inside Studio, open_site_editor with no arguments returns every site of the org to pick from, whatever its Blocks v8 switch", async () => {
    const out = (await (await rpc("tools/call", { name: "open_site_editor", arguments: {} }, { "x-studio-token": studioToken, "x-deco-app-token": await token() }, null)).json()) as any;
    expect(out.result.isError).toBe(false);
    expect(out.result.structuredContent.org).toBe("acme");
    expect(out.result.structuredContent.site).toBeNull();
    expect(out.result.structuredContent.sites.map((s: any) => s.site)).toEqual(["docs", "docs2", "switch-off", "no-switch", null]);
    expect(studioCalls[0]!.auth).toBe(`Bearer ${studioToken}`);
  });

  test("an app token must name the same person and org as x-studio-token, and never rides on an OAuth grant", async () => {
    const call = (headers: Record<string, string>, grant: { bearer: string } | null) =>
      rpc("tools/call", { name: "list_drafts", arguments: { site: "docs", org: "acme" } }, headers, grant).then((r) => r.json() as Promise<any>);
    const app = await token();
    for (const [headers, grant] of [
      [{ "x-deco-app-token": app, "x-studio-token": studioTokenOf("usr_other") }, null],
      [{ "x-deco-app-token": app, "x-studio-token": studioTokenOf("usr_ana", "other-org") }, null],
      [{ "x-deco-app-token": app }, { bearer: "grant-token" }],
    ] as const) {
      const out = await call(headers as Record<string, string>, grant);
      expect(out.result.isError).toBe(true);
    }
    expect(objectCalls).toHaveLength(0);
    expect((await call({ "x-deco-app-token": app, "x-studio-token": studioToken }, null)).result.isError).toBe(false);
  });

  test("the CMS tools refuse traversal names; hosting_call and monitor_call refuse backslash, dot and encoded dot paths", async () => {
    const app = await token();
    const h = { "x-deco-app-token": app, "x-studio-token": studioToken };
    for (const draft of ["..\\..\\victim\\drafts\\x", "../../victim/drafts/x", "..", "%2e%2e", "a%5cb"]) {
      const out = (await (await rpc("tools/call", { name: "publish", arguments: { site: "docs", org: "acme", draft } }, h, null)).json()) as any;
      expect(out.result.structuredContent).toMatchObject({ status: 400, code: "invalid_arguments" });
    }
    const gone = (await (await rpc("tools/call", { name: "cms_call", arguments: { site: "docs", org: "acme", method: "GET", path: "drafts" } }, h, null)).json()) as any;
    expect(gone.error.message).toContain("Unknown tool");
    for (const path of ["domains/..\\..\\x", "domains/%2e%2e", "domains/.."]) {
      const out = (await (await rpc("tools/call", { name: "hosting_call", arguments: { site: "docs", org: "acme", method: "DELETE", path } }, h, null)).json()) as any;
      expect(out.result.structuredContent?.status ?? 404).toBe(404);
    }
    for (const path of ["site\\data", "site/../site/data"]) {
      const out = (await (await rpc("tools/call", { name: "monitor_call", arguments: { site: "docs", org: "acme", path } }, h, null)).json()) as any;
      expect(out.result.structuredContent.status).toBe(404);
    }
    expect(objectCalls).toHaveLength(0);
    expect(studioCalls.filter((c) => c.url.includes("/hosting/") || c.url.includes("/monitoring"))).toHaveLength(0);
  });

  test("asset upload and delete need editor:draft.write (docs2 is read only); nothing reaches Studio", async () => {
    for (const [name, args] of [["delete_asset", { key: "a.png" }], ["upload_asset", { contentType: "image/png", base64: btoa("x"), filename: "a.png" }]] as const) {
      const out = (await (await rpc("tools/call", { name, arguments: { org: "acme", site: "docs2", ...args } })).json()) as any;
      expect(out.result?.isError ?? true).toBe(true);
    }
    expect(studioCalls.filter((c) => c.url.includes("file") || c.url.includes("mcp/self"))).toHaveLength(0);
  });

  test("outside Studio, open_site_editor with no org lists the orgs to pick from, or opens the only one", async () => {
    let orgs: Array<{ id: string; slug: string; name: string; logo?: string }> = [{ id: "o1", slug: "acme", name: "Acme", logo: "https://x.test/acme.png" }, { id: "o2", slug: "beta", name: "Beta" }];
    const base = studio.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).endsWith("/api/_me/organizations") ? Response.json({ organizations: orgs }) : base(input, init)) as typeof fetch;
    const many = (await (await rpc("tools/call", { name: "open_site_editor", arguments: {} })).json()) as any;
    expect(many.result.structuredContent).toEqual({ org: null, site: null, organizations: [{ slug: "acme", name: "Acme", logo: "https://x.test/acme.png" }, { slug: "beta", name: "Beta", logo: null }] });
    const listed = (await (await rpc("tools/call", { name: "list_organizations", arguments: {} })).json()) as any;
    expect(listed.result.structuredContent.organizations).toEqual([{ slug: "acme", name: "Acme", logo: "https://x.test/acme.png" }, { slug: "beta", name: "Beta", logo: null }]);
    orgs = orgs.slice(0, 1);
    const one = (await (await rpc("tools/call", { name: "open_site_editor", arguments: {} })).json()) as any;
    expect(one.result.structuredContent.org).toBe("acme");
    expect(one.result.structuredContent.site).toBeNull();
    expect(one.result.structuredContent.sites.map((s: any) => s.site)).toContain("docs");
  });

  test("a 403 from Studio's token exchange becomes a tool error, not a crash", async () => {
    globalThis.fetch = (async () => Response.json({ error: "forbidden", code: "credential_not_supported" }, { status: 403 })) as unknown as typeof fetch;
    const out = (await (await rpc("tools/call", { name: "site_access", arguments: { site: "other", org: "acme" } })).json()) as any;
    expect(out.result.isError).toBe(true);
    expect(out.result.content[0].text).toContain("do not have access");
  });

  test("rejects non-slug input", async () => {
    const out = (await (await rpc("tools/call", { name: "site_access", arguments: { site: "../x" } }, { "x-studio-token": studioToken })).json()) as any;
    expect(out.error.message).toContain("slugs");
    const upper = (await (await rpc("tools/call", { name: "site_access", arguments: { site: "Docs", org: "acme" } })).json()) as any;
    expect(upper.error.message).toContain("slugs");
  });
});
