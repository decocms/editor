// The R2 binding store (src/cms/r2-store.ts) keeps Studio's S3 store semantics, and Studio's content handler runs over
// it unchanged (blocks.apply, cms.index, cms.blocks, changes.*, cms.draft) with Studio's object layout and JSON shapes.
import { beforeEach, describe, expect, it } from "bun:test";
import { createContentHandler } from "@decocms/blocks-npm/protocol/server";
import { createR2DeliveryStore } from "../../src/cms/r2-store";
import { blockVersion } from "../../src/cms/studio/block-version";
import { draftResource } from "../../src/cms/studio/cms-drafts";
import { clearRevisionCache } from "../../src/cms/studio/cms-release";
import { applyNamesOf, dispatchCmsRpc } from "../../src/cms/studio/cms-rpc";
import { clearSchemaCache, createCmsStorage } from "../../src/cms/studio/cms-storage";
import { CACHE_DRAFT, DeliveryUnavailableError, deliveryKeys, ObjectChangedError } from "../../src/cms/studio/delivery-store";
import { seedRelease } from "./cms-test-helpers";
import { fakeR2 } from "./fake-r2";

const SITE = "acme";
const SLUG = "AAAAAAAAAAAAAAAAAAAAAA";
const R1 = "fe6c5e0d97ff-0193a1f2-6800-7c3e-9d2a-4b8e1f0c7a55";

beforeEach(() => {
  clearRevisionCache();
  clearSchemaCache();
});

describe("createR2DeliveryStore", () => {
  it("writes create-only and If-Match like S3, with S3-shaped (quoted) ETags and Studio's headers", async () => {
    const r2 = fakeR2();
    const store = createR2DeliveryStore(r2.bucket, { publicOrigin: null });
    const key = deliveryKeys.draftIndex(SITE, SLUG);
    const a = await store.putJson(key, { names: [] }, CACHE_DRAFT, { ifNoneMatch: "*" });
    expect(a.etag).toMatch(/^"[0-9a-f]{32}"$/);
    await expect(store.putJson(key, { names: ["x"] }, CACHE_DRAFT, { ifNoneMatch: "*" })).rejects.toBeInstanceOf(ObjectChangedError);
    await expect(store.putJson(key, { names: ["x"] }, CACHE_DRAFT, { ifMatch: '"0000"' })).rejects.toBeInstanceOf(ObjectChangedError);
    const b = await store.putJson(key, { names: ["x"] }, CACHE_DRAFT, { ifMatch: a.etag! });
    expect(r2.objects.get(key)!.httpMetadata).toEqual({ contentType: "application/json; charset=utf-8", cacheControl: CACHE_DRAFT });
    expect(await store.get(key)).toEqual({ text: '{"names":["x"]}', etag: b.etag });
    expect(await store.get(key, { ifNoneMatch: b.etag })).toEqual({ notModified: true });
    expect(await store.get(key, { ifNoneMatch: a.etag })).toEqual({ text: '{"names":["x"]}', etag: b.etag });
    expect(await store.get(`${key}.missing`)).toBeNull();
  });

  it("answers Unavailable (never a lost race) when R2 fails, and a precondition error as a lost race", async () => {
    const r2 = fakeR2();
    const store = createR2DeliveryStore(r2.bucket, { publicOrigin: null });
    r2.beforePut = () => {
      throw new Error("put: We encountered an internal error. Please try again. (10001)");
    };
    await expect(store.putText("sites/acme/latest.json", "{}", "x", { ifNoneMatch: "*" })).rejects.toBeInstanceOf(DeliveryUnavailableError);
    r2.beforePut = () => {
      throw new Error("put: Precondition Failed (10031)");
    };
    await expect(store.putText("sites/acme/latest.json", "{}", "x", { ifNoneMatch: "*" })).rejects.toBeInstanceOf(ObjectChangedError);
  });

  it("gives up on a stalled conditional draft write as Unavailable", async () => {
    const r2 = fakeR2();
    const store = createR2DeliveryStore(r2.bucket, { conditionalTimeoutMs: 20, publicOrigin: null });
    r2.beforePut = () => new Promise((resolve) => setTimeout(resolve, 200));
    await expect(store.putJson(deliveryKeys.draftIndex(SITE, SLUG), { names: [] }, CACHE_DRAFT, { ifNoneMatch: "*" })).rejects.toBeInstanceOf(DeliveryUnavailableError);
  });
});

describe("immutable reads", () => {
  it("read block bodies and revisions through the CDN, the rest (and a CDN miss) from R2", async () => {
    const r2 = fakeR2();
    const urls: string[] = [];
    const store = createR2DeliveryStore(r2.bucket, {
      publicOrigin: "https://cdn.test",
      fetch: (async (url: string) => {
        urls.push(url);
        return url.endsWith("AAAAAAAAAAAAAAAAAAAAAA.json") ? new Response('{"cdn":1}', { headers: { etag: '"e"' } }) : new Response("no", { status: 404 });
      }) as unknown as typeof fetch,
    });
    await r2.bucket.put("sites/acme/blocks/BBBBBBBBBBBBBBBBBBBBBB.json", '{"r2":1}');
    expect(await store.get("sites/acme/blocks/AAAAAAAAAAAAAAAAAAAAAA.json")).toEqual({ text: '{"cdn":1}', etag: '"e"' });
    expect((await store.get("sites/acme/blocks/BBBBBBBBBBBBBBBBBBBBBB.json"))!.text).toBe('{"r2":1}');
    await store.get("sites/acme/latest.json");
    await store.get(deliveryKeys.draftIndex(SITE, SLUG));
    expect(urls).toEqual(["https://cdn.test/sites/acme/blocks/AAAAAAAAAAAAAAAAAAAAAA.json", "https://cdn.test/sites/acme/blocks/BBBBBBBBBBBBBBBBBBBBBB.json"]);
  });

  it("reports the characters of each body read, from the CDN or R2; an unchanged (304) or missing object reads none", async () => {
    const r2 = fakeR2();
    const reads: number[] = [];
    const store = createR2DeliveryStore(r2.bucket, {
      publicOrigin: "https://cdn.test",
      fetch: (async (url: string) => (url.endsWith("AAAAAAAAAAAAAAAAAAAAAA.json") ? new Response('{"cdn":1}') : new Response("no", { status: 404 }))) as unknown as typeof fetch,
      onRead: (chars) => reads.push(chars),
    });
    const { etag } = await store.putText("sites/acme/latest.json", "x".repeat(100), CACHE_DRAFT);
    await store.get("sites/acme/blocks/AAAAAAAAAAAAAAAAAAAAAA.json");
    await store.get("sites/acme/latest.json");
    await store.get("sites/acme/latest.json", { ifNoneMatch: etag });
    await store.get("sites/acme/missing.json");
    expect(reads).toEqual([9, 100]);
  });
});

async function rpc(store: ReturnType<typeof createR2DeliveryStore>, body: unknown) {
  const storage = createCmsStorage({ store, site: SITE, slug: SLUG, userId: "usr_ana", via: "cli", applyNames: applyNamesOf(body), now: () => 1793800000 });
  const handler = createContentHandler(storage, { server: { name: "studio-cms", version: "1" }, maxCommitAttempts: 1, bodyCacheBytes: 0, preview: null });
  const request = new Request("https://x/rpc", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const draftOf = async () => {
    const { etag, token } = await storage.pointerState();
    return draftResource({ site: SITE, name: "d1", slug: SLUG, createdBy: "usr_ana", via: "cli", createdAt: "2026-12-04T00:00:00.000Z" }, etag, token, "https://acme.deco.site");
  };
  const res = await dispatchCmsRpc(storage, handler, request, body, () => {}, draftOf);
  return (await res.json()) as Array<{ result?: Record<string, unknown>; error?: { code: number } }>;
}

describe("Studio's content protocol over R2", () => {
  it("saves into the draft with Studio's layout and shapes, and reads latest ⊕ draft", async () => {
    const r2 = fakeR2();
    const store = createR2DeliveryStore(r2.bucket, { publicOrigin: null });
    await seedRelease(store, SITE, R1, { Home: { __resolveType: "page", path: "/", title: "old" }, Header: { __resolveType: "header" } });
    // The draft exists (Studio's ensure writes an empty index).
    await store.putJson(deliveryKeys.draftIndex(SITE, SLUG), { names: [] }, CACHE_DRAFT, { ifNoneMatch: "*" });

    const home = { __resolveType: "page", path: "/", title: "new" };
    const [applied, changes, draft] = await rpc(store, [
      { jsonrpc: "2.0", id: 1, method: "blocks.apply", params: { set: { Home: home }, ifMatch: { Home: null } } },
      { jsonrpc: "2.0", id: 2, method: "changes.list", params: {} },
      { jsonrpc: "2.0", id: 3, method: "cms.draft" },
    ]);
    expect(applied!.error).toBeUndefined();
    expect((applied!.result as { versions: Record<string, string> }).versions).toEqual({ Home: blockVersion(home) });
    expect(Object.keys((changes!.result as { changes: object }).changes)).toEqual(["Home"]);
    expect((draft!.result as { pointer: string }).pointer).toMatch(/^delivery\.decocms\.com\/sites\/acme\/drafts\/A{22}\/index\.json@[A-Za-z0-9_-]{22}$/);
    expect((draft!.result as { previewUrl: string }).previewUrl).toStartWith("https://acme.deco.site/?__draft=");

    // The objects Studio reads: the index, then one file per name, as Studio writes them.
    expect(JSON.parse(r2.objects.get(deliveryKeys.draftIndex(SITE, SLUG))!.text)).toEqual({ names: ["Home"] });
    expect(JSON.parse(r2.objects.get(deliveryKeys.draftFile(SITE, SLUG, "Home"))!.text)).toEqual({ operation: "set", data: home, user: "usr_ana", via: "cli", at: 1793800000, base: blockVersion({ __resolveType: "page", path: "/", title: "old" }) });

    const [index, blocks] = await rpc(store, [
      { jsonrpc: "2.0", id: 1, method: "cms.index", params: {} },
      { jsonrpc: "2.0", id: 2, method: "cms.blocks", params: { names: ["Home", "Header"] } },
    ]);
    const idx = index!.result as { entries: Record<string, { version: string }>; draft: Record<string, unknown>; resolvedRef: string; revision: string };
    expect(idx.resolvedRef).toBe(R1);
    expect(idx.entries.Home!.version).toBe(blockVersion(home));
    expect(idx.draft.Home).toEqual({ operation: "set", version: blockVersion(home), editor: { userId: "usr_ana", at: 1793800000 } });
    expect((blocks!.result as { blocks: Record<string, unknown> }).blocks).toEqual({ Home: home, Header: { __resolveType: "header" } });
    // ifNoneMatch on the same revision: notModified.
    const [again] = await rpc(store, [{ jsonrpc: "2.0", id: 1, method: "cms.index", params: { ifNoneMatch: idx.revision } }]);
    expect(again!.result).toEqual({ notModified: true, revision: idx.revision });

    // A stale guard is a conflict, nothing written.
    const puts = r2.log.filter((l) => l.startsWith("put")).length;
    const [conflict] = await rpc(store, [{ jsonrpc: "2.0", id: 1, method: "blocks.apply", params: { set: { Home: { ...home, title: "x" } }, ifMatch: { Home: null } } }]);
    expect(conflict!.error?.code).toBe(-32002);
    expect(r2.log.filter((l) => l.startsWith("put")).length).toBe(puts);

    // Discard leaves Studio's `published` marker and drops the name.
    const [discarded] = await rpc(store, [{ jsonrpc: "2.0", id: 1, method: "changes.discard", params: { names: ["Home"] } }]);
    expect(discarded!.error).toBeUndefined();
    expect(JSON.parse(r2.objects.get(deliveryKeys.draftFile(SITE, SLUG, "Home"))!.text)).toEqual({ operation: "published", revision: R1, version: blockVersion({ __resolveType: "page", path: "/", title: "old" }) });
    expect(JSON.parse(r2.objects.get(deliveryKeys.draftIndex(SITE, SLUG))!.text)).toEqual({ names: [] });
  });
});
