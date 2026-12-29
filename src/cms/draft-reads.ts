// One request's reads of a draft's objects (its `index.json` and block files), kept so that a save batch reads each
// once. The editor's save is one batch (web/editor/cms.ts `save`): `blocks.apply`, then `changes.list` and `cms.draft`,
// and each of the three used to read the draft's index and files whole (`4·N + 11` bucket operations for a draft of N
// names). Over the request's store (src/cms/site-object.ts, the `/rpc` route only):
//
// - A draft object read again is asked with `If-None-Match` on the copy kept: an unchanged object answers 304 with no
//   body (one operation, no transfer), and the kept text and ETag are given back, the bytes a whole read gives.
// - A conditional write of this request keeps what it wrote (the text sent and the ETag R2 answered), so the next read
//   of that object is the 304 above. A write that failed (or may have landed: a timeout) forgets the copy.
// - After this request wrote, an object read (or revalidated) since that write is not asked again: `cms.draft` takes
//   the draft as `changes.list` just read it. Both read after the save's writes, in the same request, under the draft's
//   lock (site-object.ts `locked`): the answer is the draft as it was after the save, as a fresh read would give it.
//   Before any write of the request every read goes to the bucket (whole or 304), so what a save checks its guards
//   against is never older than the save.
//
// Only draft keys (`DRAFT_KEY_RE`) are kept; everything else (latest.json, bodies, schemas) passes through.
import { DRAFT_KEY_RE, type DeliveryStore, type StoredObject } from "./studio/delivery-store";

interface Kept {
  text: string;
  etag: string;
  /** The request's step when the bucket last confirmed this copy (a read or a 304); -1 for a copy from a write. */
  checked: number;
}

export function draftReadsOnce(store: DeliveryStore): DeliveryStore {
  const kept = new Map<string, Kept>();
  let step = 0;
  /** The step of this request's last write to a draft object; -1 before any. */
  let lastWrite = -1;

  const wrote = (key: string, etag: string | null, text: string | null) => {
    lastWrite = ++step;
    if (etag && text !== null) kept.set(key, { text, etag, checked: -1 });
    else kept.delete(key);
  };
  const put = async (key: string, text: string, run: () => Promise<{ etag: string | null }>) => {
    if (!DRAFT_KEY_RE.test(key)) return run();
    try {
      const out = await run();
      wrote(key, out.etag, text);
      return out;
    } catch (error) {
      wrote(key, null, null);
      throw error;
    }
  };

  async function get(key: string, options?: Parameters<DeliveryStore["get"]>[1]): Promise<StoredObject | null> {
    if (options || !DRAFT_KEY_RE.test(key)) return store.get(key, options as never) as Promise<StoredObject | null>;
    const had = kept.get(key);
    if (had && lastWrite >= 0 && had.checked > lastWrite) return { text: had.text, etag: had.etag };
    const at = ++step;
    const read = had ? await store.get(key, { ifNoneMatch: had.etag }) : await store.get(key);
    if (!read) {
      kept.delete(key);
      return null;
    }
    if ("notModified" in read) {
      if (kept.get(key) === had) kept.set(key, { ...had!, checked: at });
      return { text: had!.text, etag: had!.etag };
    }
    if (read.etag) kept.set(key, { text: read.text, etag: read.etag, checked: at });
    else kept.delete(key);
    return read;
  }

  return {
    ...store,
    get: get as DeliveryStore["get"],
    putJson: (key, value, cacheControl, condition) => {
      const text = JSON.stringify(value);
      return put(key, text, () => store.putText(key, text, cacheControl, condition));
    },
    putText: (key, text, cacheControl, condition) => put(key, text, () => store.putText(key, text, cacheControl, condition)),
    async delete(key) {
      try {
        return await store.delete(key);
      } finally {
        if (DRAFT_KEY_RE.test(key)) wrote(key, null, null);
      }
    },
  };
}
