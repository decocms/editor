// The CMS gate (src/studio.ts `cmsCall`, src/cms/direct.ts): every route is decided from Studio's app token alone,
// with the route's permission; nothing reaches the site's Durable Object before the token is verified, and no call
// goes to Studio per request (publish and rollback included). Plus the Bearer entry of `/api/:org/:site/cms/*`.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { bearerOf, isBearerCmsCall } from "../../src/api";
import { directCmsCall, ownsSite, permOf } from "../../src/cms/direct";
import { cmsCall } from "../../src/studio";
import { ALL_PERMS, claims, fakeStudio, memoryKv, mint, resetTokenCaches, STUDIO, type FakeStudio } from "../app-token-helpers";

const realFetch = globalThis.fetch;
let studio: FakeStudio;
beforeEach(() => {
  resetTokenCaches();
  studio = fakeStudio();
  globalThis.fetch = studio.fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

function harness() {
  const objectCalls: Array<{ url: string; method: string; ctx: any; body: string | null }> = [];
  const env = {
    STUDIO_ORIGIN: STUDIO,
    OAUTH_KV: memoryKv(),
    CMS_EDITOR_SITES: "*",
    DELIVERY: {} as R2Bucket,
    CMS_SITE: {
      idFromName: (n: string) => n,
      get: () => ({
        fetch: async (url: string, init: RequestInit) => {
          const raw = new Headers(init.headers).get("x-editor-ctx");
          objectCalls.push({ url, method: init.method ?? "GET", ctx: raw ? JSON.parse(decodeURIComponent(raw)) : null, body: (init.body as string) ?? null });
          return Response.json({ ok: true });
        },
      }),
    },
  } as never;
  const call = async (token: string | { studioBearer: string }, method: string, path: string, org = "acme-org", site = "acme", session = false) =>
    cmsCall(env, org, site, typeof token === "string" ? { appToken: token } : token, null, method, path, "", method === "GET" || method === "DELETE" ? null : "{}", session);
  return { call, objectCalls, env };
}

const ROUTES: Array<[string, string, string]> = [
  ["GET", "drafts", "editor:site.read"],
  ["POST", "drafts", "editor:draft.write"],
  ["GET", "drafts/d1", "editor:site.read"],
  ["DELETE", "drafts/d1", "editor:draft.write"],
  ["PATCH", "drafts/d1", "editor:draft.write"],
  ["POST", "drafts/d1/rpc", "editor:draft.write"],
  ["POST", "drafts/d1/publish", "editor:site.publish"],
  ["GET", "releases", "editor:site.read"],
  ["POST", "releases/r1/rollback", "editor:release.rollback"],
  ["GET", "settings", "editor:site.read"],
  ["PATCH", "settings", "editor:settings.write"],
];

describe("permission per route", () => {
  test.each(ROUTES)("%s %s needs %s", (method, path, perm) => {
    expect(permOf(method, path)).toBe(perm as never);
  });

  test.each(ROUTES)("%s %s: the token passes -> the object gets the proven context, and Studio only gave its key", async (method, path) => {
    const t = harness();
    const res = await t.call(await mint(), method, path);
    expect(res.status).toBe(200);
    expect(t.objectCalls).toHaveLength(1);
    expect(t.objectCalls[0]!.ctx).toEqual({
      userId: "usr_ana",
      via: "cli",
      owner: { id: "org_1", slug: "acme-org" },
      projectId: "vir_1",
      seed: { previewServerUrl: "https://preview.acme.com", productionUrl: "https://www.acme.com", fastPreviewInPlace: false },
      settingsWriter: true,
    });
    expect(studio.calls).toEqual(["/api/auth/jwks"]);
  });

  test.each(ROUTES.filter(([, , p]) => p !== "editor:site.read"))("%s %s without %s: 403, the object is never called", async (method, path, perm) => {
    const t = harness();
    const token = await mint(claims({ sites: { acme: { projectId: "vir_1", perms: ALL_PERMS.filter((p) => p !== perm) } } }));
    const res = await t.call(token, method, path);
    expect(res.status).toBe(403);
    expect(((await res.json()) as { code: string }).code).toBe("forbidden");
    expect(t.objectCalls).toHaveLength(0);
  });

  test("publish and rollback make no call to Studio (Gimenes, 2026-12-05)", async () => {
    const t = harness();
    const token = await mint();
    await t.call(token, "GET", "drafts");
    studio.calls.length = 0;
    await t.call(token, "POST", "drafts/d1/publish");
    await t.call(token, "POST", "releases/r1/rollback");
    expect(studio.calls).toEqual([]);
  });

  test("an editor session's token is recorded as `editor`, an API key's as `token`", async () => {
    const t = harness();
    await t.call(await mint(claims({ cred: "session" })), "POST", "drafts");
    await t.call(await mint(claims({ cred: "apiKey" })), "POST", "drafts");
    expect(t.objectCalls.map((c) => c.ctx.via)).toEqual(["editor", "token"]);
  });

  test("the editor's browser session is `editor` even though its Studio token is MCP OAuth; the CLI's Bearer stays `cli`", async () => {
    const t = harness();
    const oauth = await mint(claims({ cred: "mcpOAuth" }));
    await t.call(oauth, "POST", "drafts", "acme-org", "acme", true);
    await t.call(oauth, "POST", "drafts/d1/rpc", "acme-org", "acme", true);
    await t.call(oauth, "POST", "drafts");
    expect(t.objectCalls.map((c) => c.ctx.via)).toEqual(["editor", "editor", "cli"]);
  });
});

describe("a person who may only read (editor:site.read alone)", () => {
  const rpc = (calls: Array<{ method: string }>) => JSON.stringify(calls.map((c, i) => ({ jsonrpc: "2.0", id: i + 1, params: {}, ...c })));
  const reads = [{ method: "schema.get" }, { method: "cms.index" }, { method: "cms.blocks" }, { method: "cms.draft" }, { method: "changes.list" }];
  const readOnly = () => mint(claims({ sites: { acme: { projectId: "vir_1", perms: ["editor:site.read"] } } }));
  const send = (t: ReturnType<typeof harness>, token: string, body: string) => cmsCall(t.env, "acme-org", "acme", { appToken: token }, null, "POST", "drafts/d1/rpc", "", body);

  test("a draft's rpc of reads only needs editor:site.read; a batch with a write still needs editor:draft.write", () => {
    expect(permOf("POST", "drafts/d1/rpc", rpc(reads))).toBe("editor:site.read");
    for (const write of ["blocks.apply", "blocks.rename", "changes.discard", "nope"]) expect(permOf("POST", "drafts/d1/rpc", rpc([...reads, { method: write }]))).toBe("editor:draft.write");
    expect(permOf("POST", "drafts/d1/rpc", "not json")).toBe("editor:draft.write");
    expect(permOf("POST", "drafts/d1/rpc", "[]")).toBe("editor:draft.write");
    expect(permOf("POST", "drafts/d1/rpc", "[null]")).toBe("editor:draft.write");
  });

  test("they read a draft's pages and forms; a save, a new draft and a publish are refused before the object", async () => {
    const t = harness();
    const token = await readOnly();
    expect((await send(t, token, rpc(reads))).status).toBe(200);
    expect((await send(t, token, rpc([{ method: "blocks.apply" }]))).status).toBe(403);
    expect((await send(t, token, rpc([{ method: "cms.index" }, { method: "blocks.apply" }]))).status).toBe(403);
    expect((await t.call(token, "POST", "drafts")).status).toBe(403);
    expect((await t.call(token, "POST", "drafts/d1/publish")).status).toBe(403);
    expect(t.objectCalls).toHaveLength(1);
  });

  test("an editor (editor:draft.write) still reads and writes", async () => {
    const t = harness();
    const token = await mint();
    expect((await send(t, token, rpc(reads))).status).toBe(200);
    expect((await send(t, token, rpc([{ method: "blocks.apply" }]))).status).toBe(200);
    expect(t.objectCalls).toHaveLength(2);
  });
});

describe("nothing reaches the object before the token is verified", () => {
  const refusals: Array<[string, () => Promise<string>, string, string, number]> = [
    ["a forged alg none", async () => (await mint(claims(), { alg: "none", typ: "at+jwt" })).replace(/\.[^.]+$/, "."), "acme-org", "acme", 401],
    ["Studio's session JWT", () => mint(claims({ aud: STUDIO }), { alg: "EdDSA", kid: "test-kid" }), "acme-org", "acme", 401],
    ["an expired token", () => mint(claims({ iat: Math.floor(Date.now() / 1000) - 600, exp: Math.floor(Date.now() / 1000) - 300 })), "acme-org", "acme", 401],
    ["another audience", () => mint(claims({ aud: "deco:chat" })), "acme-org", "acme", 401],
    ["a token of another org", () => mint(), "other-org", "acme", 404],
    ["a site the token does not name", () => mint(), "acme-org", "beta", 404],
    ["an uppercase site", () => mint(), "acme-org", "Acme", 404],
  ];
  test.each(refusals)("%s", async (_label, token, org, site, status) => {
    for (const [method, path] of [["GET", "drafts"], ["POST", "drafts/d1/rpc"], ["POST", "drafts/d1/publish"]] as const) {
      const t = harness();
      const res = await t.call(await token(), method, path, org, site);
      expect(res.status).toBe(status);
      expect(t.objectCalls).toHaveLength(0);
    }
  });

  test("an unknown route is 404 before anything", async () => {
    const t = harness();
    expect((await t.call(await mint(), "POST", "schema")).status).toBe(404);
    expect(studio.calls).toEqual([]);
  });
});

describe("the session and CLI path: a Studio OAuth token is exchanged once, then verified locally", () => {
  test("one exchange for many calls", async () => {
    const t = harness();
    const bearer = { studioBearer: "oauth-1" };
    for (let i = 0; i < 3; i++) expect((await t.call(bearer, "GET", "drafts")).status).toBe(200);
    expect(studio.calls.filter((c) => c === "/api/_apps/editor/token")).toHaveLength(1);
  });

  test("Studio refusing the exchange is the answer (404)", async () => {
    const t = harness();
    studio.issue = () => null;
    expect((await t.call({ studioBearer: "oauth-2" }, "GET", "drafts")).status).toBe(404);
    expect(t.objectCalls).toHaveLength(0);
  });
});

describe("an interrupted publish (the object threw)", () => {
  test("502 publish_unknown with the live revision", async () => {
    const env = {
      DELIVERY: { get: async () => null } as unknown as R2Bucket,
      CMS_SITE: { idFromName: (n: string) => n, get: () => ({ fetch: async () => Promise.reject(new Error("reset")) }) },
    } as never;
    const ctx = { userId: "u", via: "cli" as const, owner: { id: "org_1", slug: "acme-org" }, projectId: null, seed: null };
    const res = await directCmsCall(env, "acme", ctx, "POST", "drafts/d1/publish", "", "{}");
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ code: "publish_unknown", live: null });
  });
});

describe("which sites the editor owns", () => {
  test("a comma list, or * for all", () => {
    expect(ownsSite({ CMS_EDITOR_SITES: "demo-storefront" }, "demo-storefront")).toBe(true);
    expect(ownsSite({ CMS_EDITOR_SITES: "demo-storefront" }, "pague-menos")).toBe(false);
    expect(ownsSite({ CMS_EDITOR_SITES: " a , b " }, "b")).toBe(true);
    expect(ownsSite({ CMS_EDITOR_SITES: "*" }, "x")).toBe(true);
    expect(ownsSite({}, "x")).toBe(false);
  });
});

describe("Bearer on /api/:org/:site/cms/*", () => {
  test("only the CMS routes take a Bearer token", () => {
    const h = { authorization: "Bearer t" };
    expect(isBearerCmsCall(new Request("https://e.test/api/o/s/cms/drafts", { headers: h }))).toBe(true);
    expect(isBearerCmsCall(new Request("https://e.test/api/o/s/tools/list_drafts", { headers: h }))).toBe(true);
    expect(isBearerCmsCall(new Request("https://e.test/api/o/s/tools/a/b", { headers: h }))).toBe(false);
    expect(isBearerCmsCall(new Request("https://e.test/api/o/s/assets", { headers: h }))).toBe(false);
    expect(isBearerCmsCall(new Request("https://e.test/api/o/s/settings", { headers: h }))).toBe(false);
    expect(isBearerCmsCall(new Request("https://e.test/api/o/s/cms/drafts"))).toBe(false);
  });

  test("an app token is taken as is; a Studio token is exchanged; this Worker's own tokens (x:y:z) are refused", async () => {
    expect(bearerOf("Bearer user:grant:secret")).toHaveProperty("refuse");
    expect(bearerOf("Basic abc")).toHaveProperty("refuse");
    expect(bearerOf("Bearer studio-token")).toEqual({ cred: { studioBearer: "studio-token" }, studio: { bearer: "studio-token" } });
    const app = await mint();
    expect(bearerOf(`Bearer ${app}`)).toEqual({ cred: { appToken: app }, studio: null });
  });
});

describe("path traversal (security hotfix 0bc6aa0) on the app-token path", () => {
  const BAD = ["drafts/..\\..\\victim\\drafts\\x/publish", "drafts/../../victim/drafts/x/publish", "drafts/%2e%2e/rpc", "drafts/%2E%2E/rpc", "drafts/./rpc", "drafts/a%5c..%5cb/rpc", "releases/..\\..\\victim\\releases\\r/rollback"];

  test.each(BAD)("cmsCall refuses %s before the token and the object", async (path) => {
    const t = harness();
    const res = await t.call(await mint(), "POST", path);
    expect(res.status).toBe(404);
    expect(t.objectCalls).toHaveLength(0);
    expect(studio.calls).toEqual([]);
  });

  test("a backslash in the query is refused too", async () => {
    const t = harness();
    const env = t.env;
    const res = await cmsCall(env, "acme-org", "acme", { appToken: await mint() }, null, "GET", "drafts", "?a=\\", null);
    expect(res.status).toBe(404);
  });

  test("HTTP: /api/:org/:site/cms/<traversal> with a Bearer app token never reaches the object", async () => {
    const { api } = await import("../../src/api");
    const { Hono } = await import("hono");
    const app = new Hono().route("/api", api);
    const t = harness();
    const token = await mint();
    for (const raw of ["drafts/..%5C..%5Cvictim%5Cdrafts%5Cx/publish", "drafts/%2e%2e/%2e%2e/victim/drafts/x/publish", "drafts/a%5cb/rpc"]) {
      const res = await app.request(`https://editor.test/api/acme-org/acme/cms/${raw}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: "{}" }, t.env);
      // 404 from cmsPathSafe, or 403/404 when the URL parser already resolved `%2e%2e` out of the CMS routes.
      expect([403, 404]).toContain(res.status);
    }
    expect(t.objectCalls).toHaveLength(0);
    // The same call with a plain path does reach it.
    const ok = await app.request("https://editor.test/api/acme-org/acme/cms/drafts", { headers: { authorization: `Bearer ${token}` } }, t.env);
    expect(ok.status).toBe(200);
    expect(t.objectCalls).toHaveLength(1);
  });
});
