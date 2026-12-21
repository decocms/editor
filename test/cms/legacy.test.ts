// The direct routes (src/cms/direct.ts): nothing written and nothing answered before Studio's checks pass on the same
// request; Studio's refusals go back as they are; a draft whose slug moved is written on the new slug only.
import { beforeEach, describe, expect, it } from "bun:test";
import { draftRpc, forgetDraft, gatedStore, getDraft, previewOrigin, Refused, rememberDrafts, runRpcJob, type Checks, type RpcJob } from "../../src/cms/legacy";
import { createR2DeliveryStore } from "../../src/cms/r2-store";
import { clearRevisionCache } from "../../src/cms/studio/cms-release";
import { clearSchemaCache } from "../../src/cms/studio/cms-storage";
import { CACHE_DRAFT, deliveryKeys } from "../../src/cms/studio/delivery-store";
import type { CmsDraftRow } from "../../src/cms/studio/shared";
import type { Project } from "../../src/studio";
import { seedRelease } from "./cms-test-helpers";
import { fakeR2 } from "./fake-r2";

const SITE = "acme";
const SLUG = "AAAAAAAAAAAAAAAAAAAAAA";
const SLUG2 = "BBBBBBBBBBBBBBBBBBBBBB";
const R1 = "fe6c5e0d97ff-0193a1f2-6800-7c3e-9d2a-4b8e1f0c7a55";
const row = (slug = SLUG): CmsDraftRow => ({ site: SITE, name: "d1", slug, createdBy: "usr_ana", via: "cli", createdAt: "2026-12-04T00:00:00.000Z" });
const project: Project = {
  id: "p1",
  title: "Acme",
  icon: null,
  site: SITE,
  settings: { previewServerUrl: "https://acme.deco.site/", productionUrl: null, fastPreviewInPlace: false },
  assetStorageConfigId: null,
  vtexMediaUpload: false,
};

const refuse = (status: number, code: string) => new Refused(Response.json({ error: code, code }, { status }));

function checks(over: Partial<Checks> & { rows?: CmsDraftRow[] } = {}): Checks & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    drafts: over.drafts ?? (async () => (calls.push("drafts"), over.rows ?? [row()])),
    write: over.write ?? (async () => void calls.push("write")),
    project: over.project ?? (async () => (calls.push("project"), project)),
    userId: over.userId ?? (async () => "usr_ana"),
  };
}

const save = (title: string, guard: string | null = null) =>
  JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "blocks.apply", params: { set: { Home: { __resolveType: "page", path: "/", title } }, ifMatch: { Home: guard } } }]);
const index = JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "cms.index", params: {} }]);

async function setup() {
  const r2 = fakeR2();
  const store = createR2DeliveryStore(r2.bucket, { publicOrigin: null });
  await seedRelease(store, SITE, R1, { Home: { __resolveType: "page", path: "/", title: "old" } });
  for (const slug of [SLUG, SLUG2]) await store.putJson(deliveryKeys.draftIndex(SITE, slug), { names: [] }, CACHE_DRAFT, { ifNoneMatch: "*" });
  r2.log.length = 0;
  return { r2, store };
}

beforeEach(() => {
  clearRevisionCache();
  clearSchemaCache();
  forgetDraft(SITE, "d1");
});

describe("draftRpc", () => {
  it("saves after the checks pass, and the save is Studio's", async () => {
    const { r2, store } = await setup();
    const res = await draftRpc({ store, checks: checks(), site: SITE, via: "cli" }, "d1", save("new"));
    expect(res.status).toBe(200);
    const [a] = (await res.json()) as Array<{ result?: unknown; error?: unknown }>;
    expect(a!.error).toBeUndefined();
    expect(JSON.parse(r2.objects.get(deliveryKeys.draftFile(SITE, SLUG, "Home"))!.text).via).toBe("cli");
  });

  for (const [what, over] of [
    ["the write check", { write: async () => Promise.reject(refuse(403, "forbidden")) }],
    ["the read check", { drafts: async () => Promise.reject(refuse(404, "site_not_found")) }],
    ["the org check", { project: async () => Promise.reject(refuse(404, "site_not_found")) }],
  ] as const) {
    it(`writes nothing and answers Studio's refusal when ${what} fails, also with the slug known ahead`, async () => {
      const { r2, store } = await setup();
      rememberDrafts(SITE, [row()]);
      const res = await draftRpc({ store, checks: checks(over), site: SITE, via: "cli" }, "d1", save("evil"));
      expect(res.status).toBeGreaterThanOrEqual(403);
      expect(r2.log.filter((l) => !l.startsWith("get"))).toEqual([]);
      // A read is refused too (Studio's RPC route needs CMS write for every call).
      const read = await draftRpc({ store, checks: checks(over), site: SITE, via: "cli" }, "d1", index);
      expect(read.status).toBeGreaterThanOrEqual(403);
      expect(await read.text()).not.toContain("entries");
    });
  }

  it("holds a write until the write check answers", async () => {
    const { r2, store } = await setup();
    rememberDrafts(SITE, [row()]);
    let allow!: () => void;
    const pending = draftRpc({ store, checks: checks({ write: () => new Promise<void>((r) => (allow = r)) }), site: SITE, via: "cli" }, "d1", save("new"));
    await new Promise((r) => setTimeout(r, 30));
    expect(r2.log.filter((l) => l.startsWith("put"))).toEqual([]);
    allow();
    expect((await pending).status).toBe(200);
    expect(r2.log.filter((l) => l.startsWith("put")).length).toBeGreaterThan(0);
  });

  it("a save batch with cms.draft reads ahead, writes after the checks, and answers the resource", async () => {
    const { r2, store } = await setup();
    rememberDrafts(SITE, [row()]);
    let allow!: () => void;
    const body = JSON.stringify([
      { jsonrpc: "2.0", id: 1, method: "blocks.apply", params: { set: { Home: { __resolveType: "page", path: "/", title: "n" } }, ifMatch: { Home: null } } },
      { jsonrpc: "2.0", id: 2, method: "changes.list", params: {} },
      { jsonrpc: "2.0", id: 3, method: "cms.draft" },
    ]);
    const pending = draftRpc({ store, checks: checks({ write: () => new Promise<void>((r) => (allow = r)) }), site: SITE, via: "cli" }, "d1", body);
    await new Promise((r) => setTimeout(r, 30));
    expect(r2.log.some((l) => l.startsWith("get"))).toBe(true);
    expect(r2.log.filter((l) => l.startsWith("put"))).toEqual([]);
    allow();
    const answers = (await (await pending).json()) as Array<{ result?: { previewUrl?: string; slug?: string } }>;
    expect(answers[2]!.result!.slug).toBe(SLUG);
    expect(answers[2]!.result!.previewUrl).toStartWith("https://acme.deco.site/?__draft=");
  });

  it("answers draft_not_found when Studio's list has no such draft", async () => {
    const { r2, store } = await setup();
    rememberDrafts(SITE, [row()]);
    const res = await draftRpc({ store, checks: checks({ rows: [] }), site: SITE, via: "cli" }, "d1", save("x"));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Draft not found", code: "draft_not_found" });
    expect(r2.log.filter((l) => l.startsWith("put"))).toEqual([]);
  });

  it("writes on the slug Studio gives now, never on the one known ahead", async () => {
    const { r2, store } = await setup();
    rememberDrafts(SITE, [row(SLUG)]);
    const res = await draftRpc({ store, checks: checks({ rows: [row(SLUG2)] }), site: SITE, via: "cli" }, "d1", save("new"));
    expect(res.status).toBe(200);
    expect(r2.objects.has(deliveryKeys.draftFile(SITE, SLUG2, "Home"))).toBe(true);
    expect(r2.objects.has(deliveryKeys.draftFile(SITE, SLUG, "Home"))).toBe(false);
  });

  it("refuses a save without a guard, after the checks, as Studio does", async () => {
    const { store } = await setup();
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "blocks.apply", params: { set: { Home: {} } } });
    const res = await draftRpc({ store, checks: checks(), site: SITE, via: "cli" }, "d1", body);
    expect(((await res.json()) as { error: { code: number } }).error.code).toBe(-32602);
  });
});

describe("saves in the site's Durable Object", () => {
  it("sends a save there only after the checks pass, with the slug, user and origin they gave", async () => {
    const { r2, store } = await setup();
    const jobs: RpcJob[] = [];
    const remote = async (job: RpcJob) => (jobs.push(job), runRpcJob(store, job));
    const res = await draftRpc({ store, checks: checks({ rows: [row(SLUG2)] }), site: SITE, via: "studio-agent", remote }, "d1", save("new"));
    expect(res.status).toBe(200);
    expect(jobs.map((j) => [j.slug, j.userId, j.via, j.origin])).toEqual([[SLUG2, "usr_ana", "studio-agent", "https://acme.deco.site"]]);
    expect(JSON.parse(r2.objects.get(deliveryKeys.draftFile(SITE, SLUG2, "Home"))!.text).via).toBe("studio-agent");
    // A read batch stays in the Worker.
    await draftRpc({ store, checks: checks({ rows: [row(SLUG2)] }), site: SITE, via: "cli", remote }, "d1", index);
    expect(jobs).toHaveLength(1);
  });

  it("never sends a refused save", async () => {
    const { r2, store } = await setup();
    const jobs: RpcJob[] = [];
    const res = await draftRpc({ store, checks: checks({ write: async () => Promise.reject(refuse(403, "forbidden")) }), site: SITE, via: "cli", remote: async (j) => (jobs.push(j), new Response("[]")) }, "d1", save("x"));
    expect(res.status).toBe(403);
    expect(jobs).toEqual([]);
    expect(r2.log.filter((l) => l.startsWith("put"))).toEqual([]);
  });
});

describe("getDraft", () => {
  it("answers Studio's draft resource after the read and org checks", async () => {
    const { store } = await setup();
    const res = await getDraft({ store, checks: checks(), site: SITE, via: "cli" }, "d1");
    const body = (await res.json()) as Record<string, unknown>;
    expect(Object.keys(body)).toEqual(["name", "slug", "createdBy", "via", "createdAt", "etag", "pointer", "previewUrl"]);
    expect(body.previewUrl).toStartWith("https://acme.deco.site/?__draft=delivery.decocms.com%2Fsites%2Facme%2Fdrafts%2F");
    const refused = await getDraft({ store, checks: checks({ drafts: async () => Promise.reject(refuse(401, "unauthorized")) }), site: SITE, via: "cli" }, "d1");
    expect(refused.status).toBe(401);
  });
});

describe("helpers", () => {
  it("previewOrigin follows Studio's resolvePreviewServerUrl", () => {
    expect(previewOrigin({ previewServerUrl: "https://a.com/x", productionUrl: "https://b.com", fastPreviewInPlace: false })).toBe("https://a.com");
    expect(previewOrigin({ previewServerUrl: "not a url", productionUrl: "https://b.com", fastPreviewInPlace: false })).toBe("https://b.com");
    expect(previewOrigin({ previewServerUrl: null, productionUrl: null, fastPreviewInPlace: false })).toBeNull();
  });

  it("gatedStore holds writes, not reads", async () => {
    const { store } = await setup();
    const gated = gatedStore(store, Promise.reject(new Error("no")).catch((e) => Promise.reject(e)));
    expect(await gated.get(deliveryKeys.latest(SITE))).not.toBeNull();
    await expect(gated.putText("sites/acme/x.json", "{}", "x")).rejects.toThrow("no");
  });
});
