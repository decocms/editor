// The typed CMS tools (src/cms/tools.ts): one door for agents (MCP), the editor's UI (MCP inside a host, the tools route
// standalone) and the `deco` CLI (Studio's paths on /cms/*). Each tool's permission, its refusal of wrong identifiers
// before anything is called, the paths it builds (no traversal), and the same answers for every caller.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { Hono } from "hono";
import { ALL_PERMS, claims, fakeStudio, memoryKv, mint, resetTokenCaches, STUDIO, type FakeStudio } from "./app-token-helpers";

mock.module("../dist-mcp/index.html", () => ({ default: "<html><head></head><body>app</body></html>" }));
const { handleMcp } = await import("../src/mcp");
const { api } = await import("../src/api");
const { CMS_TOOLS, DRAFT_NAME, restCall } = await import("../src/cms/tools");
const { permOf } = await import("../src/cms/direct");
const { hmac } = await import("../src/session");

const ORG = "acme-org";
const SITE = "acme";
const REV = "fe5dbc2aa246-01a243d5-5db9-7839-8259-af749cc7657b";
const SECRET = "test-secret";
// The object's Releases page: the stored record in `meta`, an unreadable row with none.
const RELEASES = {
  live: REV,
  revisions: [
    { id: REV, status: "current", meta: { previous: null, reapplyOf: REV, author: "u1", via: "token", message: "Back to spring", publishedAt: "2026-12-05T10:00:00.000Z" } },
    { id: "fe5dbc2aa247-01a243d5-5db9-7839-8259-af749cc7657b", status: "listed", meta: { previous: null, draft: "ana-x1", author: "u1", via: "cli", message: "Spring", publishedAt: "2026-12-05T09:00:00.000Z" } },
    { id: "fe5dbc2aa248-01a243d5-5db9-7839-8259-af749cc7657b", status: "unreadable" },
  ],
  nextCursor: null,
};

type ObjectCall = { method: string; url: string; body: unknown; ctx: unknown };
let objectCalls: ObjectCall[] = [];
const kv = memoryKv();
const env = {
  STUDIO_ORIGIN: STUDIO,
  SESSION_SECRET: SECRET,
  OAUTH_KV: kv,
  ASSETS: {},
  CMS_EDITOR_SITES: "*",
  DELIVERY: {},
  CMS_SITE: {
    idFromName: (n: string) => n,
    get: () => ({
      fetch: async (url: string, init: RequestInit) => {
        const raw = new Headers(init.headers).get("x-editor-ctx");
        const body = init.body ? JSON.parse(String(init.body)) : null;
        objectCalls.push({ method: init.method ?? "GET", url, body, ctx: raw ? JSON.parse(decodeURIComponent(raw)) : null });
        const path = new URL(url).pathname;
        if (path.includes("/boom")) throw new Error("secret detail: R2 key sites/acme/x");
        // The content RPC answers each call by id; the rest echo what they got.
        if (path.endsWith("/rpc")) return Response.json((body as Array<{ id: unknown; method: string }>).map((c) => ({ jsonrpc: "2.0", id: c.id, result: { method: c.method } })));
        if (path.endsWith("/releases")) return Response.json(RELEASES);
        if (path.endsWith("/settings")) return Response.json({ previewServerUrl: "https://p.acme.com", productionUrl: null, fastPreviewInPlace: false, source: "editor" });
        return Response.json({ ok: true, method: init.method ?? "GET", path });
      },
    }),
  },
} as never;

const app = new Hono().route("/api", api);
const realFetch = globalThis.fetch;
let studio: FakeStudio;
let perms = ALL_PERMS;
beforeEach(() => {
  resetTokenCaches();
  kv.map.clear();
  objectCalls = [];
  perms = ALL_PERMS;
  studio = fakeStudio(async (url) => (url === `${STUDIO}/api/cms/${SITE}/site-tokens` ? Response.json({ tokens: [{ kid: "k1", iat: 1 }] }) : new Response("unexpected", { status: 599 })));
  // Every credential is exchanged for the same person's token: the caller makes no difference.
  studio.issue = () => mint(claims({ sites: { [SITE]: { projectId: "vir_1", perms } } }));
  globalThis.fetch = studio.fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** An agent: MCP tools/call, as the person who connected (OAuth grant). */
async function viaMcp(name: string, args: Record<string, unknown>) {
  const res = await handleMcp(
    new Request("https://editor.test/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { org: ORG, site: SITE, ...args } } }) }),
    env,
    { bearer: "oauth-agent" },
  );
  const { _meta, ...result } = ((await res.json()) as { result: { content: unknown; structuredContent: Record<string, unknown>; isError: boolean; _meta?: Record<string, unknown> } }).result;
  // Every MCP answer carries its Server-Timing in `_meta` (the standalone route sends it as a header): the rest is the
  // answer the other callers get.
  expect(_meta?.["deco/server-timing"]).toMatch(/(^|, )total;dur=\d+$/);
  return result;
}

/** The standalone UI: `POST /api/:org/:site/tools/:name` with the session cookie and the app's Origin. */
async function viaUi(name: string, args: Record<string, unknown>, headers: Record<string, string> | null = null) {
  const id = "sid-ui";
  await kv.put(`session:${id}`, JSON.stringify({ email: "ana@acme.com", name: null, accessToken: "oauth-ui", refreshToken: null, expiresAt: Date.now() + 3_600_000 }));
  const cookie = `sites_session=${id}.${await hmac(SECRET, id)}`;
  const res = await app.request(`https://editor.test/api/${ORG}/${SITE}/tools/${name}`, { method: "POST", headers: headers ?? { cookie, origin: "https://editor.test", "content-type": "application/json" }, body: JSON.stringify(args) }, env);
  return { status: res.status, result: (await res.json()) as { content: unknown; structuredContent: Record<string, unknown>; isError: boolean } };
}

/** The CLI: Studio's paths with a Bearer token. */
const viaCli = (method: string, path: string, body?: unknown) =>
  app.request(`https://editor.test/api/${ORG}/${SITE}/cms/${path}`, { method, headers: { authorization: "Bearer oauth-cli", ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) }, env);

// tool, arguments, the method and path (below the site) the object gets, the permission.
const CASES: Array<[string, Record<string, unknown>, string, string, string]> = [
  ["list_drafts", {}, "GET", "drafts", "editor:site.read"],
  ["get_draft", { draft: "ana-x1" }, "GET", "drafts/ana-x1", "editor:site.read"],
  ["create_draft", { draft: "ana-x1" }, "POST", "drafts", "editor:draft.write"],
  ["update_draft", { draft: "ana-x1", label: " Spring sale ", color: "teal" }, "PATCH", "drafts/ana-x1", "editor:draft.write"],
  ["delete_draft", { draft: "ana-x1" }, "DELETE", "drafts/ana-x1", "editor:draft.write"],
  ["content_rpc", { draft: "ana-x1", calls: [{ method: "cms.index" }, { method: "blocks.apply", params: { set: {}, ifMatch: {} } }] }, "POST", "drafts/ana-x1/rpc", "editor:draft.write"],
  ["publish", { draft: "ana-x1", message: "Spring" }, "POST", "drafts/ana-x1/publish", "editor:site.publish"],
  ["list_releases", { cursor: "eyJhIjoxfQ" }, "GET", "releases", "editor:site.read"],
  ["rollback", { revision: REV }, "POST", `releases/${REV}/rollback`, "editor:release.rollback"],
  ["get_site_settings", {}, "GET", "settings", "editor:site.read"],
  ["update_site_settings", { previewServerUrl: "p.acme.com/x" }, "PATCH", "settings", "editor:settings.write"],
];

describe("every tool", () => {
  test("the table covers every CMS tool, and each tool's permission is the gate's", () => {
    expect([...CASES.map((c) => c[0]), "list_site_tokens", "push_schema", "release_changes", "watch_site"].sort()).toEqual(Object.keys(CMS_TOOLS).sort());
    // The Worker answers release_changes from the bucket, with no object (test/release-changes.test.ts).
    expect(CMS_TOOLS.release_changes.perm).toBe("editor:site.read" as never);
    expect(permOf("GET", `releases/${REV}/changes`)).toBe("editor:site.read" as never);
    expect(CMS_TOOLS.release_changes.request({ revision: REV } as never)).toEqual({ method: "GET", path: `releases/${REV}/changes` });
    for (const [name, , method, path, perm] of CASES) {
      expect(CMS_TOOLS[name as keyof typeof CMS_TOOLS].perm).toBe(perm as never);
      expect(permOf(method, path)).toBe(perm as never);
    }
  });

  test.each(CASES)("%s builds its own path and reaches the object once", async (name, args, method, path) => {
    const out = await viaMcp(name, args);
    expect(out.isError).toBe(false);
    expect(objectCalls).toHaveLength(1);
    expect(objectCalls[0]!.method).toBe(method);
    expect(new URL(objectCalls[0]!.url).pathname).toBe(`/${SITE}/${path}`);
  });

  test("the bodies the tools send are the CMS's", async () => {
    await viaMcp("create_draft", { draft: "ana-x1" });
    await viaMcp("update_draft", { draft: "ana-x1", label: " Spring sale ", color: "teal" });
    await viaMcp("publish", { draft: "ana-x1" });
    await viaMcp("rollback", { revision: REV, message: "back" });
    await viaMcp("list_releases", { cursor: "eyJhIjoxfQ" });
    await viaMcp("update_site_settings", { previewServerUrl: "p.acme.com/x", fastPreviewInPlace: true });
    expect(objectCalls.map((c) => c.body)).toEqual([{ name: "ana-x1" }, { label: "Spring sale", color: "teal" }, { message: "" }, { message: "back" }, null, { previewServerUrl: "https://p.acme.com", fastPreviewInPlace: true }]);
    expect(new URL(objectCalls[4]!.url).search).toBe("?cursor=eyJhIjoxfQ");
  });

  test("update_draft's trustHost goes to the object as a boolean, through MCP, the tools route and the CLI", async () => {
    await viaMcp("update_draft", { draft: "ana-x1", previewServerUrl: "dev.acme.example/x", trustHost: false });
    await viaUi("update_draft", { draft: "ana-x1", trustHost: true });
    await viaCli("PATCH", "drafts/ana-x1", { previewServerUrl: "https://dev.acme.example", trustHost: false });
    expect(objectCalls.map((c) => c.body)).toEqual([
      { previewServerUrl: "https://dev.acme.example", trustHost: false },
      { trustHost: true },
      { previewServerUrl: "https://dev.acme.example", trustHost: false },
    ]);
  });

  test("update_draft with trustHost or previewServerUrl needs editor:settings.write", async () => {
    perms = ALL_PERMS.filter((p) => p !== "editor:settings.write");
    expect((await viaMcp("update_draft", { draft: "ana-x1", trustHost: false })).structuredContent).toMatchObject({ status: 403, code: "forbidden" });
    expect((await viaMcp("update_draft", { draft: "ana-x1", previewServerUrl: "https://dev.acme.example" })).structuredContent).toMatchObject({ status: 403, code: "forbidden" });
    expect((await viaCli("PATCH", "drafts/ana-x1", { trustHost: false })).status).toBe(403);
    expect(objectCalls).toHaveLength(0);
    // A label alone needs only editor:draft.write.
    expect((await viaMcp("update_draft", { draft: "ana-x1", label: "x" })).isError).toBe(false);
  });

  test("publish and rollback carry the message through every door (MCP, the tools route, the CLI)", async () => {
    await viaMcp("publish", { draft: "ana-x1", message: "Spring" });
    await viaUi("publish", { draft: "ana-x1", message: "Summer" });
    await viaUi("rollback", { revision: REV, message: "Back to spring" });
    await viaCli("POST", "drafts/ana-x1/publish", { message: "Autumn" });
    expect(objectCalls.map((c) => c.body)).toEqual([{ message: "Spring" }, { message: "Summer" }, { message: "Back to spring" }, { message: "Autumn" }]);
  });

  test("list_releases puts each row's author, via, message and date on the row, and keeps meta", async () => {
    for (const out of [await viaMcp("list_releases", {}), (await viaUi("list_releases", {})).result]) {
      const rows = out.structuredContent.revisions as Array<Record<string, unknown>>;
      expect(rows.map((r) => r.message)).toEqual(["Back to spring", "Spring", null]);
      expect(rows[0]).toMatchObject({ id: REV, status: "current", author: "u1", via: "token", date: "2026-12-05T10:00:00.000Z", reapplyOf: REV, draft: null, meta: RELEASES.revisions[0]!.meta });
      expect(rows[1]).toMatchObject({ draft: "ana-x1", via: "cli", reapplyOf: null });
      expect(rows[2]).toEqual({ id: RELEASES.revisions[2]!.id, status: "unreadable", author: null, via: null, message: null, date: null, draft: null, reapplyOf: null });
      expect(out.structuredContent.live).toBe(REV);
    }
    // The CLI's Studio-shaped answer is Studio's page, unchanged.
    expect(await (await viaCli("GET", "releases")).json()).toEqual(RELEASES);
  });

  test("content_rpc answers each call in order, as { result } or { error }", async () => {
    const out = await viaMcp("content_rpc", { draft: "ana-x1", calls: [{ method: "schema.get" }, { method: "changes.list" }] });
    expect(out.structuredContent).toEqual({ results: [{ result: { method: "schema.get" } }, { result: { method: "changes.list" } }] });
    expect((objectCalls[0]!.body as Array<{ id: number }>).map((c) => c.id)).toEqual([1, 2]);
  });

  test("list_site_tokens reads Studio's list (key ids only) with the caller's Studio credential", async () => {
    const out = await viaMcp("list_site_tokens", {});
    expect(out.structuredContent).toEqual({ tokens: [{ kid: "k1", iat: 1 }] });
    expect(objectCalls).toHaveLength(0);
  });

  test.each(CASES.filter((c) => c[4] !== "editor:site.read"))("%s without its permission: 403, the object is never called", async (name, args, _m, _p, perm) => {
    perms = ALL_PERMS.filter((p) => p !== perm);
    const out = await viaMcp(name, args);
    expect(out.isError).toBe(true);
    expect(out.structuredContent).toMatchObject({ status: 403, code: "forbidden" });
    expect(objectCalls).toHaveLength(0);
  });

  test.each(CASES.filter((c) => c[4] === "editor:site.read"))("%s without editor:site.read: the site is not found", async (name, args) => {
    perms = ["editor:draft.write"];
    const out = await viaMcp(name, args);
    expect(out.structuredContent).toMatchObject({ status: 404, code: "site_not_found" });
    expect(objectCalls).toHaveLength(0);
  });

  test("a token with read only can read but not write: the credential decides, not the caller", async () => {
    perms = ["editor:site.read"];
    expect((await viaMcp("list_drafts", {})).isError).toBe(false);
    // Reading a draft's content is a read; a batch with a write needs editor:draft.write.
    expect((await viaMcp("content_rpc", { draft: "d", calls: [{ method: "cms.index" }] })).structuredContent).not.toMatchObject({ status: 403 });
    expect((await viaMcp("content_rpc", { draft: "d", calls: [{ method: "cms.index" }, { method: "blocks.apply", params: {} }] })).structuredContent).toMatchObject({ status: 403 });
    expect((await viaMcp("create_draft", { draft: "d" })).structuredContent).toMatchObject({ status: 403 });
  });
});

describe("wrong identifiers are refused before the token and the object", () => {
  const BAD_DRAFTS: unknown[] = ["", ".", "..", "../x", "a/../b", "a/./b", "a/..", "a/.", "a//b", "/a", "a/", "_a", ".a", "a\\b", "..\\..\\victim", "%2e%2e", "a%2Fb", "a b", "a?b", "a#b", "a:b", `a${"x".repeat(255)}`, 1, null, ["a"]];
  test.each(BAD_DRAFTS.map((d) => [JSON.stringify(d), d]))("draft %s", async (_label, draft) => {
    for (const name of ["get_draft", "create_draft", "delete_draft", "publish"]) {
      const out = await viaMcp(name, { draft });
      expect(out.structuredContent).toMatchObject({ status: 400, code: "invalid_arguments" });
    }
    expect(objectCalls).toHaveLength(0);
    expect(studio.calls).toEqual([]);
  });

  test.each(["r1", "../x", REV.toUpperCase(), `${REV}/..`, `${REV}\\x`, ""])("revision %s", async (revision) => {
    const out = await viaMcp("rollback", { revision });
    expect(out.structuredContent).toMatchObject({ status: 400, code: "invalid_arguments" });
    expect(objectCalls).toHaveLength(0);
    expect(studio.calls).toEqual([]);
  });

  test("other arguments: an unknown key, a cursor, an RPC method, a label, a color, settings, batch sizes", async () => {
    const bad: Array<[string, Record<string, unknown>]> = [
      ["list_drafts", { path: "drafts/../../x" }],
      ["get_draft", { draft: "ok", method: "DELETE" }],
      ["list_releases", { cursor: "a/b" }],
      ["list_releases", { cursor: "a?x=1" }],
      ["content_rpc", { draft: "d", calls: [] }],
      ["content_rpc", { draft: "d", calls: Array.from({ length: 11 }, () => ({ method: "cms.index" })) }],
      ["content_rpc", { draft: "d", calls: [{ method: "schema.push" }] }],
      ["content_rpc", { draft: "d", calls: [{ method: "cms.index", params: "x" }] }],
      ["content_rpc", { draft: "d", calls: [{ method: "cms.index", path: "x" }] }],
      ["update_draft", { draft: "d" }],
      ["update_draft", { draft: "d", label: " " }],
      ["update_draft", { draft: "d", label: "x".repeat(81) }],
      ["update_draft", { draft: "d", color: "red" }],
      ["update_draft", { draft: "d", previewServerUrl: "https://dev.acme.example", trustHost: "false" }],
      ["update_draft", { draft: "d", trustHost: 0 }],
      ["update_draft", { draft: "d", trustHost: null }],
      ["update_site_settings", {}],
      ["update_site_settings", { previewServerUrl: "javascript:alert(1)" }],
      ["update_site_settings", { siteSlug: "other" }],
      ["publish", { draft: "d", message: "x".repeat(10_001) }],
    ];
    for (const [name, args] of bad) {
      const out = await viaMcp(name, args);
      expect([name, out.structuredContent]).toMatchObject([name, { status: 400, code: "invalid_arguments" }]);
    }
    expect(objectCalls).toHaveLength(0);
    expect(studio.calls).toEqual([]);
  });

  test("org and site must be slugs", async () => {
    for (const at of [{ org: "../x" }, { site: "../x" }, { site: "Acme" }, { site: "" }]) {
      const out = await viaMcp("list_drafts", at);
      expect(out.structuredContent).toMatchObject({ status: 400, code: "invalid_arguments" });
    }
    expect(studio.calls).toEqual([]);
  });
});

describe("no traversal", () => {
  // Names Studio allows with `/` and `.`: each becomes one encoded segment, and the URL parses back to the same path.
  const NAMES = ["ana/feature.v2", "a/b/c", "a.b..c", "a_b-c.d", "x/y.z/w", "A9", "a/_x", "a/.x", "a/-x", "a/...", "a/..x"];
  test.each(NAMES)("%s is one segment of the object URL", async (draft) => {
    expect(DRAFT_NAME.test(draft)).toBe(true);
    for (const name of ["get_draft", "publish", "content_rpc"]) {
      objectCalls = [];
      const out = await viaMcp(name, name === "content_rpc" ? { draft, calls: [{ method: "cms.index" }] } : { draft });
      expect(out.isError).toBe(false);
      const segs = new URL(objectCalls[0]!.url).pathname.split("/");
      expect(segs[1]).toBe(SITE);
      expect(segs[2]).toBe("drafts");
      expect(decodeURIComponent(segs[3]!)).toBe(draft);
      expect(segs.length).toBe(name === "get_draft" ? 4 : 5);
    }
  });

  test("the CLI's paths go through the same checks: a traversal is 404 and never reaches the object", async () => {
    for (const raw of ["drafts/..%5C..%5Cvictim%5Cdrafts%5Cx/publish", "drafts/%2e%2e/rpc", "drafts/a%5cb/rpc", "drafts/x/y/publish", "releases/..%2Fx/rollback", "releases/r1/rollback", "schema", "drafts/%E0%A4%A/rpc"]) {
      const res = await viaCli("POST", raw, {});
      expect([raw, res.status]).toEqual([raw, 404]);
    }
    expect(objectCalls).toHaveLength(0);
  });

  test("restCall parses only Studio's routes", () => {
    expect(restCall("GET", "drafts", "", null)).toEqual({ name: "list_drafts", args: {} });
    expect(restCall("GET", "drafts/a%2Fb", "", null)).toEqual({ name: "get_draft", args: { draft: "a/b" } });
    expect(restCall("GET", `releases/${REV}/changes`, "", null)).toEqual({ name: "release_changes", args: { revision: REV } });
    expect(restCall("GET", "releases/nope/changes", "", null)).toBeNull();
    expect(restCall("PUT", "schema", "", { blocksMajor: 8 })).toEqual({ name: "push_schema", args: { schema: { blocksMajor: 8 } } });
    expect(restCall("POST", "schema", "", {})).toBeNull();
    expect(restCall("POST", "site-tokens", "", {})).toBeNull();
    expect(restCall("GET", "drafts/a/b", "", null)).toBeNull();
  });
});

describe("agents and the UI get the same answers", () => {
  test.each([...CASES, ["list_site_tokens", {}, "GET", "site-tokens", "editor:site.read"] as const])("%s", async (name, args) => {
    const agent = await viaMcp(name, args);
    const agentCalls = objectCalls;
    objectCalls = [];
    const ui = await viaUi(name, args);
    expect(ui.status).toBe(200);
    expect(ui.result).toEqual(agent);
    // The same calls; only who made them differs: the agent's MCP OAuth is `cli`, the editor's session `editor`.
    const as = (calls: ObjectCall[], via: string) => calls.map((c) => ({ ...c, ctx: c.ctx && { ...(c.ctx as object), via } }));
    expect(as(objectCalls, "?")).toEqual(as(agentCalls, "?"));
    for (const c of objectCalls) if (c.ctx) expect((c.ctx as { via: string }).via).toBe("editor");
  });

  test.each([["publish", { draft: "d" }, "editor:site.publish"], ["rollback", { revision: REV }, "editor:release.rollback"], ["update_site_settings", { fastPreviewInPlace: true }, "editor:settings.write"]] as const)(
    "%s refused the same way",
    async (name, args, perm) => {
      perms = ALL_PERMS.filter((p) => p !== perm);
      const agent = await viaMcp(name, args);
      const ui = await viaUi(name, args);
      expect(ui.status).toBe(403);
      expect(ui.result).toEqual(agent);
      expect(objectCalls).toHaveLength(0);
    },
  );

  test("a wrong argument is the same 400 for both", async () => {
    const agent = await viaMcp("get_draft", { draft: "../x" });
    const ui = await viaUi("get_draft", { draft: "../x" });
    expect(ui.status).toBe(400);
    expect(ui.result).toEqual(agent);
  });

  test("the tools route: an unknown tool is 404, no session is 401, another origin is 403", async () => {
    expect((await viaUi("cms_call", {})).status).toBe(404);
    expect((await viaUi("list_drafts", {}, { origin: "https://editor.test" })).status).toBe(401);
    expect((await viaUi("list_drafts", {}, { origin: "https://evil.test" })).status).toBe(403);
    expect(objectCalls).toHaveLength(0);
  });

  test("an unexpected failure is 500 internal; its details stay in the log", async () => {
    const agent = await viaMcp("get_draft", { draft: "boom" });
    expect(agent.structuredContent).toEqual({ status: 500, code: "internal", error: "The deco Editor failed on this call; try again." });
    expect(JSON.stringify(agent)).not.toContain("secret");
    const cli = await viaCli("GET", "drafts/boom");
    expect(cli.status).toBe(500);
    expect(await cli.text()).not.toContain("secret");
  });
});

/** The CLI on the tools route: `Authorization: Bearer`, no cookie needed, no Origin. */
const viaCliTool = (name: string, args: Record<string, unknown>, headers: Record<string, string> = { authorization: "Bearer oauth-cli" }) =>
  app.request(`https://editor.test/api/${ORG}/${SITE}/tools/${name}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(args) }, env);

describe("the tools route with a Bearer token (the deco CLI)", () => {
  test("a Studio OAuth token is exchanged; the answer is the agent's", async () => {
    const res = await viaCliTool("list_drafts", {});
    expect(res.status).toBe(200);
    const cli = await res.json();
    objectCalls = [];
    expect(cli).toEqual(await viaMcp("list_drafts", {}));
    expect(studio.calls).toContain("/api/_apps/editor/token");
  });

  test("an app token is verified here, with no exchange", async () => {
    const token = await mint(claims({ sites: { [SITE]: { projectId: "vir_1", perms: ALL_PERMS } } }));
    const res = await viaCliTool("publish", { draft: "d" }, { authorization: `Bearer ${token}` });
    expect(res.status).toBe(200);
    expect(studio.calls).toEqual(["/api/auth/jwks"]);
    expect(objectCalls).toHaveLength(1);
  });

  test("a forged, expired or foreign token is 401 and reaches nothing", async () => {
    const now = Math.floor(Date.now() / 1000);
    const tokens = [
      (await mint()).replace(/\.[^.]+$/, ".AAAA"),
      await mint(claims(), { alg: "EdDSA", typ: "at+jwt", kid: "test-kid" }, { wrongKey: true }),
      await mint(claims({ iat: now - 900, nbf: now - 900, exp: now - 600 })),
      "user:grant:secret",
    ];
    for (const t of tokens) {
      const res = await viaCliTool("list_drafts", {}, { authorization: `Bearer ${t}` });
      expect(res.status).toBe(401);
      expect(((await res.json()) as any).isError).toBe(true);
    }
    expect(objectCalls).toHaveLength(0);
  });

  test("a draft made in the editor (cookie) is `editor`; the CLI's (same MCP OAuth credential, Bearer) stays `cli`", async () => {
    // Studio's token says `mcpOAuth` for both: the editor signs in to Studio the way the CLI does.
    expect((await viaUi("create_draft", { draft: "ana-ui" })).status).toBe(200);
    expect((await viaCliTool("create_draft", { draft: "ana-cli" })).status).toBe(200);
    expect((await viaCli("POST", "drafts", { name: "ana-rest" })).status).toBe(200);
    expect(objectCalls.map((c) => (c.ctx as { via: string }).via)).toEqual(["editor", "cli", "cli"]);
  });

  test("with a Bearer token the cookie is never used", async () => {
    const id = "sid-ui";
    await kv.put(`session:${id}`, JSON.stringify({ email: "ana@acme.com", name: null, accessToken: "oauth-ui", refreshToken: null, expiresAt: Date.now() + 3_600_000 }));
    const cookie = `sites_session=${id}.${await hmac(SECRET, id)}`;
    // A bad Bearer next to a good cookie: refused.
    expect((await viaCliTool("list_drafts", {}, { authorization: "Bearer user:grant:secret", cookie, origin: "https://editor.test" })).status).toBe(401);
    // A good Bearer next to a cookie: the Bearer's token is the one exchanged.
    const seen: string[] = [];
    studio.issue = (_b, bearer) => (seen.push(bearer), mint(claims({ sites: { [SITE]: { projectId: "vir_1", perms } } })));
    expect((await viaCliTool("list_drafts", {}, { authorization: "Bearer oauth-cli", cookie })).status).toBe(200);
    expect(seen).toEqual(["oauth-cli"]);
  });

  test("a cookie from another origin is still refused", async () => {
    const id = "sid-ui";
    await kv.put(`session:${id}`, JSON.stringify({ email: "ana@acme.com", name: null, accessToken: "oauth-ui", refreshToken: null, expiresAt: Date.now() + 3_600_000 }));
    const cookie = `sites_session=${id}.${await hmac(SECRET, id)}`;
    expect((await viaCliTool("publish", { draft: "d" }, { cookie, origin: "https://evil.test" })).status).toBe(403);
    expect((await viaCliTool("publish", { draft: "d" }, { cookie })).status).toBe(403);
    expect(objectCalls).toHaveLength(0);
  });

  test("a body over the limit is 413: by its declared length before reading, and by bytes, not characters", async () => {
    const declared = await app.request(`https://editor.test/api/${ORG}/${SITE}/tools/list_drafts`, { method: "POST", headers: { authorization: "Bearer oauth-cli", "content-length": String(9 * 1024 * 1024) }, body: "{}" }, env);
    expect(declared.status).toBe(413);
    // 4.5 M two-byte characters: under 8 MiB of characters, over 8 MiB of bytes.
    const big = JSON.stringify({ draft: "d", message: "é".repeat(4_500_000) });
    expect(big.length).toBeLessThan(8 * 1024 * 1024);
    expect((await viaCliTool("publish", JSON.parse(big))).status).toBe(413);
    expect((await viaCli("POST", "drafts/d/publish", JSON.parse(big))).status).toBe(413);
    expect(objectCalls).toHaveLength(0);
  });
});

describe("the CLI (Studio's paths on /cms/*) runs the same tools", () => {
  test("drafts, a single JSON-RPC request answered singly, a batch with its own ids, releases, rollback", async () => {
    expect((await viaCli("GET", "drafts")).status).toBe(200);
    const single = await (await viaCli("POST", "drafts/ana%2Fx/rpc", { jsonrpc: "2.0", id: "a", method: "cms.index", params: {} })).json();
    expect(single).toEqual({ jsonrpc: "2.0", id: "a", result: { method: "cms.index" } });
    const batch = await (await viaCli("POST", "drafts/ana%2Fx/rpc", [{ jsonrpc: "2.0", id: 7, method: "changes.list" }, { jsonrpc: "2.0", id: 9, method: "schema.get" }])).json();
    expect(batch).toEqual([
      { jsonrpc: "2.0", id: 7, result: { method: "changes.list" } },
      { jsonrpc: "2.0", id: 9, result: { method: "schema.get" } },
    ]);
    expect((await viaCli("GET", "releases?cursor=abc")).status).toBe(200);
    expect((await viaCli("POST", `releases/${REV}/rollback`, { message: "m" })).status).toBe(200);
    // The object got the positions as ids, never the caller's.
    expect((objectCalls[2]!.body as Array<{ id: unknown }>).map((c) => c.id)).toEqual([1, 2]);
    expect(objectCalls.map((c) => `${c.method} ${new URL(c.url).pathname}${new URL(c.url).search}`)).toEqual([
      `GET /${SITE}/drafts`,
      `POST /${SITE}/drafts/ana%2Fx/rpc`,
      `POST /${SITE}/drafts/ana%2Fx/rpc`,
      `GET /${SITE}/releases?cursor=abc`,
      `POST /${SITE}/releases/${REV}/rollback`,
    ]);
  });

  test("caller ids that look like another call's position cannot swap answers; duplicate ids are refused", async () => {
    const swapped = await (await viaCli("POST", "drafts/d/rpc", [{ jsonrpc: "2.0", id: 2, method: "changes.list" }, { jsonrpc: "2.0", id: 1, method: "schema.get" }])).json();
    expect(swapped).toEqual([
      { jsonrpc: "2.0", id: 2, result: { method: "changes.list" } },
      { jsonrpc: "2.0", id: 1, result: { method: "schema.get" } },
    ]);
    const dup = await viaCli("POST", "drafts/d/rpc", [{ jsonrpc: "2.0", id: 1, method: "changes.list" }, { jsonrpc: "2.0", id: 1, method: "schema.get" }]);
    expect(dup.status).toBe(400);
    const tool = await viaMcp("content_rpc", { draft: "d", calls: [{ method: "cms.index", id: "a" }, { method: "cms.index", id: "a" }] });
    expect(tool.structuredContent).toMatchObject({ status: 400, code: "invalid_arguments" });
  });

  test("a wrong body is 400; a missing permission is 403", async () => {
    expect((await viaCli("POST", "drafts/d/rpc", [{ jsonrpc: "2.0", id: 1, method: "schema.push" }])).status).toBe(400);
    expect((await viaCli("POST", "drafts", { name: "../x" })).status).toBe(400);
    perms = ALL_PERMS.filter((p) => p !== "editor:site.publish");
    expect((await viaCli("POST", "drafts/d/publish", {})).status).toBe(403);
    expect(objectCalls).toHaveLength(0);
  });
});

describe("tools/list", () => {
  test("each CMS tool has a closed schema, its permission and honest hints; cms_call is gone", async () => {
    const res = await handleMcp(new Request("https://editor.test/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) }), env, null);
    const tools = ((await res.json()) as { result: { tools: Array<Record<string, any>> } }).result.tools;
    expect(tools.find((t) => t.name === "cms_call")).toBeUndefined();
    for (const name of Object.keys(CMS_TOOLS)) {
      const t = tools.find((x) => x.name === name)!;
      const def = CMS_TOOLS[name as keyof typeof CMS_TOOLS];
      expect(t.inputSchema.additionalProperties).toBe(false);
      expect(t.inputSchema.required).toContain("site");
      expect(Object.keys(t.inputSchema.properties)).toEqual(expect.arrayContaining(["site", "org"]));
      expect(t._meta["deco/permission"]).toBe(def.perm);
      expect(t.description).toContain(def.perm);
      expect(t.annotations.readOnlyHint).toBe(def.perm === "editor:site.read");
    }
    const rpc = tools.find((x) => x.name === "content_rpc")!;
    expect(rpc.inputSchema.properties.calls.items.properties.method.enum).toContain("blocks.apply");
    expect(rpc.inputSchema.properties.draft.pattern).toBe(DRAFT_NAME.source);
    expect(tools.find((x) => x.name === "publish")!.annotations.destructiveHint).toBe(true);
  });
});
