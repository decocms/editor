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
//   the draft as `changes.list` just read it, in the same request, microseconds later.
//
// Freshness. Until the request's first write, every read goes to the bucket (whole or 304): the first `blocks.apply`
// of a batch checks its guards against the draft as it is. A later `blocks.apply` of the same batch may take its guard
// reads from the copies confirmed since the previous write; its writes stay conditional on those ETags, so a draft
// that changed meanwhile answers Conflict, never an overwrite.
//
// The draft's lock (site-object.ts `locked`) is in memory, per object: it orders this object's saves, publishes and
// discards of the draft, but not Studio's writes through S3 to the same bucket nor the `/rpc` job of a site on hold
// (`legacyRpc`). A write of theirs that lands between `changes.list` and `cms.draft` is not in `cms.draft`'s answer:
// that answer is the draft a moment before, the same as if their write had landed just after `cms.draft` read (before,
// `cms.draft` read `latest.json` and the draft at once, with no atomicity either). The next request reads it. The same
// holds for `latest.json`: `cms.draft` takes the read `changes.list` began after the request's last write
// (studio/cms-storage.ts `pointerState`), and `changes.list` reads latest.json, the index and the files it expects at
// once (`readDraftState`'s `likely`).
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
      // Refused, or no answer in time (r2-store's timeout). A write given up on may still land in R2 later, after a
      // read here: then this request's `changes.list` / `cms.draft` answer without it. Nothing is lost: the client's
      // next save guards with the ETag it knows (If-Match), so R2 refuses it (Conflict, or cms-storage's "own write
      // landed late" check), never an overwrite. The copy is forgotten and the step counts as a write, so the next read
      // of any draft object goes to the bucket.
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
