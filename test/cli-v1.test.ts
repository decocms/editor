// The `deco` CLI's API, version 1 (src/api.ts `/api/cli/v1/*`): the CMS tools with a Bearer token, `push_schema` into
// the same `schema.json` that `schema.get` reads, with no "Blocks v8 site" switch, and a site's organization.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { ALL_PERMS, claims, fakeStudio, memoryKv, mint, resetTokenCaches, STUDIO, type FakeStudio } from "./app-token-helpers";

const { api } = await import("../src/api");
const { deliveryKeys } = await import("../src/cms/studio/delivery-store");

const ORG = "acme-org";
const SITE = "acme";
const kv = memoryKv();
let puts: Array<{ key: string; text: string; cacheControl?: string }> = [];
let objectCalls = 0;
const env = {
  STUDIO_ORIGIN: STUDIO,
  SESSION_SECRET: "s",
  OAUTH_KV: kv,
  ASSETS: {},
  CMS_EDITOR_SITES: "*",
  DELIVERY: {
    put: async (key: string, text: string, opts: { httpMetadata?: { cacheControl?: string } }) => {
      puts.push({ key, text, cacheControl: opts.httpMetadata?.cacheControl });
      return { httpEtag: '"e1"' };
    },
  },
  CMS_SITE: {
    idFromName: (n: string) => n,
    get: () => ({ fetch: async () => (objectCalls++, Response.json({ drafts: [] })) }),
  },
} as never;

const app = new Hono().route("/api", api);
const realFetch = globalThis.fetch;
let studio: FakeStudio;
let perms = ALL_PERMS;
let rest: (url: string, init?: RequestInit) => Response | Promise<Response>;

beforeEach(() => {
  resetTokenCaches();
  kv.map.clear();
  puts = [];
  objectCalls = 0;
  perms = ALL_PERMS;
  rest = () => new Response("unexpected", { status: 599 });
  studio = fakeStudio((url, init) => rest(url, init));
  studio.issue = () => mint(claims({ sites: { [SITE]: { projectId: "vir_1", perms } } }));
  globalThis.fetch = studio.fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const cli = (path: string, init: { method?: string; body?: unknown; token?: string | null } = {}) =>
  app.request(
    `https://editor.test/api/cli/v1/${path}`,
    {
      method: init.method ?? "POST",
      headers: { ...(init.token === null ? {} : { authorization: `Bearer ${init.token ?? "oauth-cli"}` }), "content-type": "application/json" },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    },
    env,
  );

const SCHEMA = { blocksMajor: 8, blocks: { Hero: { type: "object" } } };

describe("the tools route's Server-Timing", () => {
  test("a content_rpc answer says the site object's time, the CMS call's and the Worker's total", async () => {
    const res = await cli(`${ORG}/${SITE}/tools/content_rpc`, { body: { draft: "d1", calls: [{ method: "changes.list", params: {} }] } });
    expect(objectCalls).toBe(1);
    expect(res.headers.get("server-timing")).toMatch(/^do;desc="[^"]*";dur=\d+, cms;dur=\d+, total;dur=\d+$/);
  });
});

describe("push_schema", () => {
  test("writes the site's schema.json (the key schema.get reads), with no Studio switch read", async () => {
    const res = await cli(`${ORG}/${SITE}/tools/push_schema`, { body: { schema: SCHEMA } });
    expect(res.status).toBe(200);
    const out = (await res.json()) as { structuredContent: unknown };
    expect(out.structuredContent).toEqual({ etag: "e1", blocksMajor: 8 });
    expect(puts).toEqual([{ key: deliveryKeys.schema(SITE), text: JSON.stringify(SCHEMA), cacheControl: "no-cache, max-age=0, must-revalidate" }]);
    // Only the token exchange and its keys: no project, no "Blocks v8 site" switch.
    expect([...new Set(studio.calls)].sort()).toEqual(["/api/_apps/editor/token", "/api/auth/jwks"]);
    expect(objectCalls).toBe(0);
  });

  test("a schema that is not v8 is stored too, with blocksMajor null", async () => {
    const res = await cli(`${ORG}/${SITE}/tools/push_schema`, { body: { schema: { blocks: {} } } });
    expect(((await res.json()) as any).structuredContent.blocksMajor).toBeNull();
  });

  test("a Studio API key (DECO_TOKEN) works: its app token says cred apiKey", async () => {
    studio.issue = (_b, bearer) => (bearer === "deco-api-key" ? mint(claims({ cred: "apiKey", sites: { [SITE]: { projectId: "vir_1", perms } } })) : null);
    expect((await cli(`${ORG}/${SITE}/tools/push_schema`, { body: { schema: SCHEMA }, token: "deco-api-key" })).status).toBe(200);
    expect(puts).toHaveLength(1);
  });

  test("needs editor:draft.write: a read-only token is 403 and nothing is written", async () => {
    perms = ["editor:site.read"];
    const res = await cli(`${ORG}/${SITE}/tools/push_schema`, { body: { schema: SCHEMA } });
    expect(res.status).toBe(403);
    expect(puts).toHaveLength(0);
  });

  test("a site the token does not grant is 404 and nothing is written", async () => {
    studio.issue = () => null;
    expect((await cli(`${ORG}/other/tools/push_schema`, { body: { schema: SCHEMA } })).status).toBe(404);
    expect(puts).toHaveLength(0);
  });

  test("no token is 401; a non-object schema is 400; neither reaches the bucket", async () => {
    expect((await cli(`${ORG}/${SITE}/tools/push_schema`, { body: { schema: SCHEMA }, token: null })).status).toBe(401);
    expect((await cli(`${ORG}/${SITE}/tools/push_schema`, { body: { schema: [1] } })).status).toBe(400);
    expect((await cli(`${ORG}/${SITE}/tools/push_schema`, { body: {} })).status).toBe(400);
    expect(puts).toHaveLength(0);
  });

  test("the schema may be over the 8 MiB of other arguments, up to 16 MiB", async () => {
    const big = { blocksMajor: 8, pad: "x".repeat(9 * 1024 * 1024) };
    expect((await cli(`${ORG}/${SITE}/tools/push_schema`, { body: { schema: big } })).status).toBe(200);
    const huge = { pad: "x".repeat(17 * 1024 * 1024) };
    expect((await cli(`${ORG}/${SITE}/tools/push_schema`, { body: { schema: huge } })).status).toBe(413);
  });

  test("Studio's path (PUT cms/schema) runs the same tool, with Studio's answer", async () => {
    const res = await app.request(`https://editor.test/api/${ORG}/${SITE}/cms/schema`, { method: "PUT", headers: { authorization: "Bearer oauth-cli" }, body: JSON.stringify(SCHEMA) }, env);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ etag: "e1", blocksMajor: 8 });
  });
});

describe("the other tools on /api/cli/v1", () => {
  test("list_drafts reaches the site's object, with no Origin needed", async () => {
    const res = await cli(`${ORG}/${SITE}/tools/list_drafts`, { body: {} });
    expect(res.status).toBe(200);
    expect(objectCalls).toBe(1);
  });

  test("a cookie alone is not enough: the CLI route takes only a Bearer", async () => {
    const res = await app.request(`https://editor.test/api/cli/v1/${ORG}/${SITE}/tools/list_drafts`, { method: "POST", headers: { cookie: "sites_session=x.y", origin: "https://editor.test" }, body: "{}" }, env);
    expect(res.status).toBe(401);
    expect(objectCalls).toBe(0);
  });

  test("an unknown tool is 404", async () => {
    expect((await cli(`${ORG}/${SITE}/tools/nope`, { body: {} })).status).toBe(404);
  });
});

describe("GET /api/cli/v1/sites/:site", () => {
  const projectsOf: Record<string, Array<{ id: string; title: string; metadata: Record<string, unknown> }>> = {
    "acme-org": [{ id: "vir_1", title: "Acme", metadata: { siteSlug: "acme" } }],
    "beta-org": [{ id: "vir_2", title: "Beta", metadata: { siteSlug: "beta" } }],
    "fenced-org": [],
  };
  beforeEach(() => {
    rest = async (url, init) => {
      if (url === `${STUDIO}/api/_me/organizations`) return Response.json({ organizations: Object.keys(projectsOf).map((slug) => ({ id: slug, slug, name: slug })) });
      const m = /\/api\/([^/]+)\/mcp\/self$/.exec(url);
      if (m) {
        if (m[1] === "fenced-org") return new Response("forbidden", { status: 403 });
        const items = projectsOf[m[1]!] ?? [];
        expect(JSON.parse(String(init?.body)).params.name).toBe("COLLECTION_VIRTUAL_MCP_LIST");
        return Response.json({ jsonrpc: "2.0", id: 1, result: { structuredContent: { items } } });
      }
      return new Response("unexpected", { status: 599 });
    };
  });
  const get = (site: string, token: string | null = "oauth-cli") => cli(`sites/${site}`, { method: "GET", token });

  test("finds the one org whose project has the site; an org the credential cannot list is skipped", async () => {
    const res = await get("acme");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ org: "acme-org", site: "acme", project: { id: "vir_1", title: "Acme" } });
  });

  test("no project with the site is 404; two are 409 with the orgs", async () => {
    expect((await get("nope")).status).toBe(404);
    projectsOf["beta-org"]!.push({ id: "vir_3", title: "Acme copy", metadata: { siteSlug: "acme" } });
    const res = await get("acme");
    expect(res.status).toBe(409);
    expect(((await res.json()) as any).orgs).toEqual(["acme-org", "beta-org"]);
    projectsOf["beta-org"]!.pop();
  });

  test("no token is 401, Studio refusing it is 401, a bad slug is 400, an app token needs DECO_ORG", async () => {
    expect((await get("acme", null)).status).toBe(401);
    expect((await get("Acme")).status).toBe(400);
    expect((await get("acme", "user:grant:secret")).status).toBe(401);
    expect((await get("acme", await mint())).status).toBe(400);
    rest = () => new Response("no", { status: 401 });
    expect((await get("acme")).status).toBe(401);
  });
});
