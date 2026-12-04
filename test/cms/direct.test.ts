// The owned path's checks (src/cms/direct.ts): every route asks Studio for its checks, only the accepted answers pass,
// and nothing reaches the site's Durable Object after a refusal. Plus the Bearer entry of `/api/:org/:site/cms/*`.
import { describe, expect, test } from "bun:test";
import { bearerOf, isBearerCmsCall } from "../../src/api";
import { CHECK_DRAFT, checksOf, directCmsCall, draftPreviewUrl, ownsSite } from "../../src/cms/direct";
import { draftResource } from "../../src/cms/studio/cms-drafts";

type Answer = () => Response | Promise<Response>;
type CheckName = "read" | "write" | "org" | "meta" | "domains" | "user";

const ok: Record<CheckName, Answer> = {
  read: () => Response.json({ error: "Draft not found", code: "draft_not_found" }, { status: 404 }),
  write: () => Response.json({ error: "Draft not found", code: "draft_not_found" }, { status: 404 }),
  org: () => Response.json({ owned: true, canWrite: false }),
  meta: () =>
    Response.json({
      jsonrpc: "2.0",
      id: 1,
      result: { content: [{ type: "text", text: "{}" }], structuredContent: { items: [{ id: "vir_1", title: "Acme", organization_id: "org_1", metadata: { siteSlug: "acme", blocksV8: true, previewServerUrl: "https://preview.acme.com" } }] } },
    }),
  domains: () => Response.json({ items: [{ host: "www.acme.com", canonical: true }] }),
  user: () => Response.json({ sub: "usr_ana" }),
};

function which(url: string): CheckName {
  if (url.includes(`/drafts/${CHECK_DRAFT}/rpc`)) return "write";
  if (url.includes(`/drafts/${CHECK_DRAFT}`)) return "read";
  if (url.endsWith("/hosting/acme/access")) return "org";
  if (url.endsWith("/hosting/acme/domains")) return "domains";
  if (url.endsWith("/mcp/self")) return "meta";
  if (url.endsWith("/api/auth/mcp/userinfo")) return "user";
  throw new Error(`unexpected Studio call ${url}`);
}

function harness(overrides: Partial<Record<CheckName, Answer>> = {}) {
  const studio: string[] = [];
  const objectCalls: Array<{ url: string; method: string; ctx: unknown; body: string | null; readAhead: boolean }> = [];
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const c = which(url);
    studio.push(c);
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer tok");
    return (overrides[c] ?? ok[c])();
  }) as typeof fetch;
  const env = {
    STUDIO_ORIGIN: "https://studio.test",
    DELIVERY: {} as R2Bucket,
    CMS_SITE: {
      idFromName: (n: string) => n,
      get: () => ({
        fetch: async (url: string, init: RequestInit) => {
          const h = new Headers(init.headers);
          const raw = h.get("x-editor-ctx");
          objectCalls.push({ url, method: init.method ?? "GET", ctx: raw ? JSON.parse(decodeURIComponent(raw)) : null, body: (init.body as string) ?? null, readAhead: h.get("x-editor-read-ahead") === "1" });
          return Response.json({ ok: true, readAhead: h.get("x-editor-read-ahead") === "1", ...(/\/drafts\/[^/]+$/.test(url) ? { pointer: "p 1", previewUrl: null } : {}) });
        },
      }),
    },
  } as never;
  const call = (method: string, path: string, body: string | null = null) => directCmsCall(env, "acme-org", "acme", { bearer: "tok" }, method, path, "", body, { f });
  return { call, studio, objectCalls };
}

const ROUTES: Array<[string, string]> = [
  ["GET", "drafts"],
  ["POST", "drafts"],
  ["GET", "drafts/d1"],
  ["DELETE", "drafts/d1"],
  ["PATCH", "drafts/d1"],
  ["POST", "drafts/d1/rpc"],
  ["POST", "drafts/d1/publish"],
  ["GET", "releases"],
  ["POST", "releases/r1/rollback"],
];

describe("checks per route", () => {
  test("reads ask read + org; writes ask write + org + the project; publish and rollback also the domains", () => {
    expect(checksOf("GET", "drafts")).toEqual(["read", "org", "user"]);
    expect(checksOf("POST", "drafts/d1/publish")).toEqual(["write", "org", "meta", "domains", "user"]);
    expect(checksOf("PUT", "schema")).toBeNull();
    expect(checksOf("POST", "site-tokens")).toBeNull();
  });

  test.each(ROUTES)("%s %s: all checks pass -> the object gets the request with the proven context", async (method, path) => {
    const t = harness();
    const res = await t.call(method, path, method === "GET" ? null : "{}");
    expect(res.status).toBe(200);
    expect(res.headers.get("server-timing")).toContain("total;dur=");
    expect(t.objectCalls).toHaveLength(1);
    const needs = checksOf(method, path)!;
    expect(new Set(t.studio.filter((c) => c !== "user"))).toEqual(new Set(needs.filter((c) => c !== "user")));
    if (method === "GET") {
      // A read starts in the object before the checks (read-ahead), with no context; a draft's link is built here.
      expect(t.objectCalls[0]).toEqual(expect.objectContaining({ readAhead: true, ctx: null }));
      const out = (await res.json()) as Record<string, unknown>;
      if (path === "drafts/d1") expect(out.previewUrl).toBe("https://preview.acme.com/?__draft=p%201");
      return;
    }
    const ctx = t.objectCalls[0]!.ctx as Record<string, unknown>;
    expect(ctx.userId).toBe("usr_ana");
    expect(ctx.via).toBe("cli");
    // userinfo is kept per token for 10 minutes (identity, not a permission), so it may not be asked again.
    if (needs.includes("meta")) {
      expect(ctx.owner).toBe("org_1");
      expect(ctx.project).toEqual({ id: "vir_1", metadata: { previewServerUrl: "https://preview.acme.com", productionUrl: null } });
    } else expect(ctx.owner).toBe("acme-org");
    expect(ctx.domains).toEqual(needs.includes("domains") ? ["www.acme.com"] : null);
  });
});

/** Answers that must refuse a check, and the status the caller then gets. */
const REFUSALS: Array<[string, Answer, number]> = [
  ["401", () => Response.json({ error: "Unauthorized" }, { status: 401 }), 401],
  ["403 forbidden", () => Response.json({ error: "no", code: "forbidden" }, { status: 403 }), 403],
  ["404 site_not_found", () => Response.json({ error: "Site not found", code: "site_not_found" }, { status: 404 }), 404],
  ["404 with another body", () => Response.json({ error: "Draft not found", code: "draft_not_found", extra: 1 }, { status: 404 }), 404],
  ["404 not JSON", () => new Response("Draft not found", { status: 404 }), 404],
  ["500", () => new Response("boom", { status: 500 }), 502],
  ["503", () => new Response("down", { status: 503 }), 502],
];

describe("a refused check is the answer, and the object is never called", () => {
  for (const [method, path] of ROUTES) {
    for (const check of checksOf(method, path)!.filter((c) => c !== "user" && c !== "meta" && c !== "domains")) {
      test.each(REFUSALS)(`${method} ${path}: ${check} answering %s`, async (_label, answer, status) => {
        const t = harness({ [check]: answer });
        const res = await t.call(method, path, method === "GET" ? null : "{}");
        expect(res.status).toBe(status);
        // Only a read-ahead reaches the object, and its answer is dropped.
        expect(t.objectCalls.filter((c) => !c.readAhead)).toHaveLength(0);
        expect(await res.text()).not.toContain("readAhead");
      });
      test(`${method} ${path}: ${check} failing on the network`, async () => {
        const t = harness({ [check]: () => Promise.reject(new TypeError("network")) });
        await expect(t.call(method, path, method === "GET" ? null : "{}")).rejects.toThrow("network");
        expect(t.objectCalls.filter((c) => !c.readAhead)).toHaveLength(0);
      });
    }
  }

  test("the org check refuses owned: false", async () => {
    const t = harness({ org: () => Response.json({ owned: false, canWrite: false }) });
    const res = await t.call("GET", "drafts");
    expect(res.status).toBe(404);
    expect(((await res.json()) as { code: string }).code).toBe("site_not_found");
    expect(t.objectCalls.filter((c) => !c.readAhead)).toHaveLength(0);
  });

  test("a write check of 200 passes (the draft exists and the no-op ran after the gates)", async () => {
    const t = harness({ write: () => Response.json({ jsonrpc: "2.0", id: 0, error: { code: -32602 } }) });
    expect((await t.call("POST", "drafts/d1/rpc", "{}")).status).toBe(200);
  });

  test("the project must be in the org's list", async () => {
    const t = harness({ meta: () => Response.json({ jsonrpc: "2.0", id: 1, result: { content: [], structuredContent: { items: [] } } }) });
    const res = await t.call("POST", "drafts", "{}");
    expect(res.status).toBe(404);
    expect(t.objectCalls).toHaveLength(0);
  });

  test("userinfo refusing a Bearer token is api_key_unsupported", async () => {
    const studio: string[] = [];
    const f = (async (input: RequestInfo | URL) => {
      const c = which(String(input));
      studio.push(c);
      return c === "user" ? new Response("no", { status: 401 }) : ok[c]();
    }) as typeof fetch;
    const objectCalls: unknown[] = [];
    const env = { STUDIO_ORIGIN: "https://studio.test", DELIVERY: {}, CMS_SITE: { idFromName: (n: string) => n, get: () => ({ fetch: async () => (objectCalls.push(1), Response.json({})) }) } } as never;
    const res = await directCmsCall(env, "acme-org", "acme", { bearer: "an-api-key" }, "POST", "drafts", "", "{}", { f, bearer: true });
    expect(res.status).toBe(401);
    expect(((await res.json()) as { code: string }).code).toBe("api_key_unsupported");
    expect(objectCalls).toHaveLength(0);
  });
});

describe("the boot batch's read-ahead", () => {
  const boot = JSON.stringify([
    { jsonrpc: "2.0", id: 1, method: "schema.get", params: {} },
    { jsonrpc: "2.0", id: 2, method: "cms.index", params: {} },
    { jsonrpc: "2.0", id: 3, method: "changes.list", params: {} },
  ]);

  test("a batch of pure reads starts in the object at once, without context, and is answered after the checks", async () => {
    const t = harness();
    const res = await t.call("POST", "drafts/d1/rpc", boot);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, readAhead: true });
    expect(t.objectCalls).toEqual([expect.objectContaining({ readAhead: true, ctx: null })]);
    // It builds no link and writes nothing: no project list, only the permission checks.
    expect(t.studio).not.toContain("meta");
    expect(t.studio).toEqual(expect.arrayContaining(["write", "org"]));
  });

  test.each(REFUSALS)("a refused check (%s) drops the read-ahead's answer", async (_label, answer, status) => {
    const t = harness({ write: answer });
    const res = await t.call("POST", "drafts/d1/rpc", boot);
    expect(res.status).toBe(status);
    expect(await res.text()).not.toContain("readAhead");
  });

  test("a batch that writes, or asks for the draft or describe, waits for the checks", async () => {
    for (const method of ["blocks.apply", "changes.discard", "cms.draft", "describe"]) {
      const t = harness();
      await t.call("POST", "drafts/d1/rpc", JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "cms.index" }, { jsonrpc: "2.0", id: 2, method }]));
      expect(t.objectCalls).toEqual([expect.objectContaining({ readAhead: false })]);
    }
  });
});

describe("domains (previewHosts)", () => {
  test("404: the site is outside the control plane, publish goes on with the live hosts", async () => {
    const t = harness({ domains: () => Response.json({ error: "Site not found in organization" }, { status: 404 }) });
    expect((await t.call("POST", "drafts/d1/publish", "{}")).status).toBe(200);
    expect((t.objectCalls[0]!.ctx as { domains: unknown }).domains).toBeNull();
  });

  test("a 5xx refuses a publish before it writes (502 studio_domains)", async () => {
    const t = harness({ domains: () => new Response("down", { status: 503 }) });
    const res = await t.call("POST", "drafts/d1/publish", "{}");
    expect(res.status).toBe(502);
    expect(((await res.json()) as { code: string }).code).toBe("studio_domains");
    expect(t.objectCalls).toHaveLength(0);
  });

  test("a rollback goes on with the live hosts when domains fail", async () => {
    const t = harness({ domains: () => new Response("down", { status: 503 }) });
    expect((await t.call("POST", "releases/r1/rollback", "{}")).status).toBe(200);
    expect((t.objectCalls[0]!.ctx as { domains: unknown }).domains).toBeNull();
  });
});

describe("an interrupted publish (the object threw)", () => {
  test("502 publish_unknown with the live revision", async () => {
    const env = {
      STUDIO_ORIGIN: "https://studio.test",
      DELIVERY: { get: async () => null } as unknown as R2Bucket,
      CMS_SITE: { idFromName: (n: string) => n, get: () => ({ fetch: async () => Promise.reject(new Error("reset")) }) },
    } as never;
    const f = (async (input: RequestInfo | URL) => ok[which(String(input))]()) as typeof fetch;
    const res = await directCmsCall(env, "acme-org", "acme", { bearer: "tok2" }, "POST", "drafts/d1/publish", "", "{}", { f });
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
    expect(isBearerCmsCall(new Request("https://e.test/api/o/s/settings", { headers: h }))).toBe(false);
    expect(isBearerCmsCall(new Request("https://e.test/api/o/s/cms/drafts"))).toBe(false);
  });

  test("this Worker's own OAuth tokens (x:y:z) are refused and never become a Studio credential", () => {
    expect(bearerOf("Bearer user:grant:secret")).toHaveProperty("refuse");
    expect(bearerOf("Basic abc")).toHaveProperty("refuse");
    expect(bearerOf("Bearer studio-token")).toEqual({ auth: { bearer: "studio-token" } });
  });
});

describe("draftPreviewUrl", () => {
  test("is the link Studio's draftResource builds from the same preview server", () => {
    const row = { site: "acme", name: "d1", slug: "1t8_vYXx0sx3h3dA7Y9MLA", createdBy: "u", via: "cli" as const, createdAt: "2026-12-04T00:00:00.000Z" };
    const studio = draftResource(row, '"e1"', "tok", "https://preview.acme.com");
    expect(draftPreviewUrl({ previewServerUrl: "https://preview.acme.com/some/path", productionUrl: "https://www.acme.com" }, studio.pointer)).toBe(studio.previewUrl);
    expect(draftPreviewUrl({ previewServerUrl: null, productionUrl: "https://preview.acme.com" }, studio.pointer)).toBe(studio.previewUrl);
    expect(draftPreviewUrl(null, studio.pointer)).toBeNull();
    expect(draftPreviewUrl({ previewServerUrl: "https://preview.acme.com" }, null)).toBeNull();
  });
});
