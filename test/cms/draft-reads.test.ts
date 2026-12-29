// One request's draft reads (src/cms/draft-reads.ts) over the R2 store and an in-memory bucket: a draft object read
// again is a 304, a write keeps what it wrote, and after a write an object read since is not asked again. What it gives
// back is always the bytes and ETag a whole read gives.
import { describe, expect, test } from "bun:test";
import { draftReadsOnce } from "../../src/cms/draft-reads";
import { createR2DeliveryStore } from "../../src/cms/r2-store";
import { CACHE_DRAFT, DeliveryUnavailableError, ObjectChangedError } from "../../src/cms/studio/delivery-store";
import { fakeR2 } from "./fake-r2";

const DRAFT = "sites/acme/drafts/AAAAAAAAAAAAAAAAAAAAAA";
const INDEX = `${DRAFT}/index.json`;
const FILE = `${DRAFT}/b0.json`;

function setup() {
  const r2 = fakeR2();
  const raw = createR2DeliveryStore(r2.bucket, { publicOrigin: null });
  const store = draftReadsOnce(raw);
  /** Another writer: straight to the bucket. */
  const other = (key: string, text: string) => r2.bucket.put(key, text);
  const ops = () => {
    const out = [...r2.log];
    r2.log.length = 0;
    return out;
  };
  return { r2, raw, store, other, ops };
}

describe("draftReadsOnce", () => {
  test("a draft object read again is asked with If-None-Match: same text and ETag as a whole read", async () => {
    const t = setup();
    await t.other(INDEX, '{"names":["b0"]}');
    t.ops();
    const first = await t.store.get(INDEX);
    const again = await t.store.get(INDEX);
    expect(again).toEqual(first);
    expect(again).toEqual(await t.raw.get(INDEX));
    // Two bucket reads: the second without a body (fake-r2 logs a get either way).
    expect(t.ops()).toEqual([`get ${INDEX}`, `get ${INDEX}`, `get ${INDEX}`]);
  });

  test("before any write of the request, a change by another writer is seen", async () => {
    const t = setup();
    await t.other(FILE, '{"v":1}');
    expect((await t.store.get(FILE))!.text).toBe('{"v":1}');
    await t.other(FILE, '{"v":2}');
    expect(await t.store.get(FILE)).toEqual(await t.raw.get(FILE));
  });

  test("a write keeps what it wrote; the next read revalidates it (another writer's change after it is seen)", async () => {
    const t = setup();
    const { etag } = await t.store.putText(FILE, '{"v":1}', CACHE_DRAFT, { ifNoneMatch: "*" });
    t.ops();
    expect(await t.store.get(FILE)).toEqual({ text: '{"v":1}', etag });
    expect(t.ops()).toEqual([`get ${FILE}`]);
    const t2 = setup();
    await t2.store.putJson(FILE, { v: 1 }, CACHE_DRAFT, { ifNoneMatch: "*" });
    await t2.other(FILE, '{"v":"theirs"}');
    expect(await t2.store.get(FILE)).toEqual(await t2.raw.get(FILE));
  });

  test("after a write, an object read since is not asked again (cms.draft after changes.list)", async () => {
    const t = setup();
    await t.other(INDEX, '{"names":["b0","b1"]}');
    await t.other(`${DRAFT}/b1.json`, '{"v":1}');
    await t.store.get(INDEX); // the save's read
    await t.store.putText(FILE, '{"v":1}', CACHE_DRAFT); // its write
    const listed = await t.store.get(INDEX); // changes.list: revalidated
    const b1 = await t.store.get(`${DRAFT}/b1.json`); // changes.list: read whole (the save did not read it)
    t.ops();
    expect(await t.store.get(INDEX)).toEqual(listed); // cms.draft
    expect(await t.store.get(`${DRAFT}/b1.json`)).toEqual(b1);
    expect(t.ops()).toEqual([]);
    // Another write: asked again.
    await t.store.putText(FILE, '{"v":2}', CACHE_DRAFT);
    t.ops();
    await t.store.get(INDEX);
    expect(t.ops()).toEqual([`get ${INDEX}`]);
  });

  test("a write that failed or may have landed forgets the copy: the next read is whole", async () => {
    const t = setup();
    await t.other(FILE, '{"v":1}');
    await t.store.get(FILE);
    await expect(t.store.putText(FILE, '{"v":2}', CACHE_DRAFT, { ifMatch: '"nope"' })).rejects.toBeInstanceOf(ObjectChangedError);
    expect(await t.store.get(FILE)).toEqual(await t.raw.get(FILE));
    t.r2.beforePut = () => {
      throw new Error("R2 down");
    };
    await expect(t.store.putText(FILE, '{"v":3}', CACHE_DRAFT)).rejects.toBeInstanceOf(DeliveryUnavailableError);
    t.r2.beforePut = undefined;
    await t.other(FILE, '{"v":"landed"}');
    expect((await t.store.get(FILE))!.text).toBe('{"v":"landed"}');
  });

  test("a copy confirmed after a write is dropped when a later write of that key fails or may have landed", async () => {
    // Refused (412).
    const a = setup();
    const { etag } = await a.store.putText(FILE, '{"v":1}', CACHE_DRAFT, { ifNoneMatch: "*" });
    await a.store.get(FILE); // confirmed after the write: the next read would be served from the copy
    a.ops();
    await expect(a.store.putText(FILE, '{"v":2}', CACHE_DRAFT, { ifMatch: '"nope"' })).rejects.toBeInstanceOf(ObjectChangedError);
    a.ops();
    await a.other(FILE, '{"v":"theirs"}');
    a.ops();
    expect(await a.store.get(FILE)).toEqual(await a.raw.get(FILE));
    expect(a.ops()).toEqual([`get ${FILE}`, `get ${FILE}`]);
    expect(etag).not.toBe((await a.raw.get(FILE))!.etag);
    // No answer, but it landed (R2 committed the write the binding reported as failed).
    const b = setup();
    await b.store.putText(FILE, '{"v":1}', CACHE_DRAFT, { ifNoneMatch: "*" });
    await b.store.get(FILE);
    b.r2.beforePut = async (key) => {
      b.r2.beforePut = undefined;
      await b.r2.bucket.put(key, '{"v":"landed late"}');
      throw new Error("network");
    };
    await expect(b.store.putText(FILE, '{"v":2}', CACHE_DRAFT)).rejects.toBeInstanceOf(DeliveryUnavailableError);
    b.ops();
    expect((await b.store.get(FILE))!.text).toBe('{"v":"landed late"}');
    expect(b.ops()).toEqual([`get ${FILE}`]);
  });

  test("a copy confirmed after a write is dropped when the key is deleted: the next read asks the bucket", async () => {
    const t = setup();
    await t.store.putText(FILE, '{"v":1}', CACHE_DRAFT, { ifNoneMatch: "*" });
    await t.store.get(FILE);
    await t.store.delete(FILE);
    t.ops();
    expect(await t.store.get(FILE)).toBeNull();
    expect(t.ops()).toEqual([`get ${FILE}`]);
  });

  test("a deleted object is read again; a missing one is null", async () => {
    const t = setup();
    await t.other(FILE, '{"v":1}');
    await t.store.get(FILE);
    await t.store.delete(FILE);
    expect(await t.store.get(FILE)).toBeNull();
  });

  test("other keys, and reads with their own If-None-Match, pass through", async () => {
    const t = setup();
    await t.other("sites/acme/latest.json", "{}");
    await t.other(FILE, '{"v":1}');
    t.ops();
    await t.store.get("sites/acme/latest.json");
    await t.store.get("sites/acme/latest.json");
    expect(t.ops()).toEqual(["get sites/acme/latest.json", "get sites/acme/latest.json"]);
    const whole = (await t.store.get(FILE))!;
    expect(await t.store.get(FILE, { ifNoneMatch: whole.etag })).toEqual({ notModified: true });
  });
});
