import { afterEach, describe, expect, test } from "bun:test";
import { CmsClient, CmsError } from "../web/editor/cms";
import { siteAccess } from "../src/studio";

describe("a save is one request", () => {
  const resource = { name: "d", slug: "s", createdBy: "u", via: "studio", createdAt: "t", etag: "e", pointer: "p@2", previewUrl: "https://site/?__draft=p%402" };
  test("blocks.apply, changes.list and cms.draft go in one batch, in that order", async () => {
    const calls: Array<{ tool: string; draft: unknown; body: Array<{ method: string }> }> = [];
    const client = new CmsClient(async (tool, args) => {
      const b = args.calls as Array<{ method: string }>;
      calls.push({ tool, draft: args.draft, body: b });
      return {
        status: 200,
        body: {
          results: [
            { result: { revision: "r", versions: { a: "v2" } } },
            { result: { revision: "r", changes: { a: { kind: "set", version: "v2", baseVersion: null } } } },
            { result: resource },
          ],
        },
      };
    });
    const r = await client.save("d", { set: { a: {} }, ifMatch: { a: null } });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.tool).toBe("content_rpc");
    expect(calls[0]!.draft).toBe("d");
    expect(calls[0]!.body.map((c) => c.method)).toEqual(["blocks.apply", "changes.list", "cms.draft"]);
    expect(r.versions).toEqual({ a: "v2" });
    expect(r.draft?.pointer).toBe("p@2");
    expect(Object.keys(r.changes ?? {})).toEqual(["a"]);
  });

  test("a Studio without cms.draft: the save still answers, draft is null", async () => {
    const client = new CmsClient(async () => ({
      status: 200,
      body: { results: [{ result: { revision: "r", versions: {} } }, { result: { revision: "r", changes: {} } }, { error: { code: -32601, message: 'unknown method "cms.draft"' } }] },
    }));
    const r = await client.save("d", { set: {}, ifMatch: {} });
    expect(r.draft).toBeNull();
    expect(r.changes).toEqual({});
  });

  test("the save's own conflict throws", async () => {
    const client = new CmsClient(async (_tool, args) => ({ status: 200, body: { results: (args.calls as unknown[]).map(() => ({ error: { code: -32002, message: "conflict" } })) } }));
    const e = await client.save("d", { set: {}, ifMatch: {} }).catch((x) => x);
    expect(e).toBeInstanceOf(CmsError);
    expect((e as CmsError).code).toBe(-32002);
  });
});

describe("siteAccess", () => {
  const real = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = real;
  });
  test("calls that miss the cache together do not share an in-flight exchange (Workers forbid cross-request I/O)", async () => {
    const { fakeStudio, memoryKv, mint, claims, resetTokenCaches } = await import("./app-token-helpers");
    resetTokenCaches();
    const studio = fakeStudio(async () => Response.json({}, { status: 404 }));
    studio.issue = async () => {
      await new Promise((r) => setTimeout(r, 5));
      return mint(claims({ org: { id: "org_1", slug: "o" }, sites: { s: { projectId: null, perms: ["editor:site.read"] } } }));
    };
    globalThis.fetch = studio.fetch;
    const env = { STUDIO_ORIGIN: "https://studio.test", DELIVERY_ORIGIN: "https://delivery.test", OAUTH_KV: memoryKv() } as never;
    const cred = { studioBearer: "together" };
    const [a, b] = await Promise.all([siteAccess(env, "o", "s", cred), siteAccess(env, "o", "s", cred)]);
    expect(a.canRead && b.canRead).toBe(true);
    expect(a.userId).toBe(claims().sub as string);
    // Each request runs its own exchange: a Promise from another request's I/O would throw in a Worker.
    expect(studio.calls.filter((c) => c === "/api/_apps/editor/token")).toHaveLength(2);
  });
});
