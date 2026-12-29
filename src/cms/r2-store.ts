// Studio's `DeliveryStore` (src/cms/studio/delivery-store.ts) over the Worker's R2 binding to the delivery bucket
// (`deco-delivery`, served at delivery.decocms.com). Studio writes the same bucket through R2's S3 API; this store keeps
// the same semantics, so the two writers see each other's objects as their own:
//
// - ETags look like S3's: quoted (`"<md5>"`, `httpEtag`). Studio only ever exposes them bare (`bareEtag`), as the draft
//   token, the draft resource's `etag` and the `s-<etag>` revision of a save, and R2 gives both APIs the same MD5.
// - A conditional PUT is `If-Match: <etag>` or `If-None-Match: *`. A refused one (the binding answers null, or a
//   precondition / conflict error) is `ObjectChangedError`; any other failure is `DeliveryUnavailableError` (never a
//   lost race, never a success). Nothing is retried here, as in Studio.
// - A conditional PUT of a draft object waits at most `CONDITIONAL_PUT_TIMEOUT_MS`, as Studio's S3 store does.
// - Content-Type and Cache-Control are the ones Studio sends.
// - Immutable objects (a block body by its hash, a revision's index or meta) are read through the delivery CDN first
//   (delivery.decocms.com serves this bucket and caches them for a year at the edge near the person), then from R2 when
//   the CDN does not answer 200. A Worker request has only six connections at a time, and each R2 read crosses to the
//   bucket's region, so 50 bodies from R2 took ~3 s; from the edge cache they take a few ms each.
import {
  CONDITIONAL_PUT_TIMEOUT_MS,
  DeliveryUnavailableError,
  DRAFT_KEY_RE,
  ObjectChangedError,
  type DeliveryStore,
  type GetOptions,
  type NotModified,
  type PutCondition,
  type StoredObject,
} from "./studio/delivery-store";

const CONTENT_TYPE = "application/json; charset=utf-8";

/** Keys whose object never changes once written (content-addressed bodies, revisions). */
const IMMUTABLE_KEY = /^sites\/[a-z0-9][a-z0-9-]{0,59}\/(blocks\/[A-Za-z0-9_-]{22}\.json|revisions\/[0-9a-f-]{49}\/(index|meta)\.json)$/;

const unquote = (etag: string) => etag.replace(/^W\//, "").replace(/^"|"$/g, "");

/** A binding error that means "the object is not as you read it" (S3's 412 / 409 ConditionalRequestConflict). */
export function isConditionError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  return /precondition|\b412\b|conditional ?request ?conflict|10031/i.test(msg);
}

function timeout<T>(ms: number, key: string, run: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new DeliveryUnavailableError(key, new Error(`no answer within ${ms} ms`))), ms);
  });
  return Promise.race([run, limit]).finally(() => clearTimeout(timer));
}

export function createR2DeliveryStore(
  bucket: R2Bucket,
  options: {
    conditionalTimeoutMs?: number;
    /** The CDN of the bucket for immutable reads; null reads R2 only. */
    publicOrigin?: string | null;
    fetch?: typeof fetch;
    /** Called after each bucket operation (`get`, `put`, `cdn`) with its duration, for Server-Timing. */
    trace?: (op: string, ms: number) => void;
    /** Called with the characters of each body read (from R2 or the CDN), for Server-Timing. */
    onRead?: (chars: number) => void;
  } = {},
): DeliveryStore {
  const timeoutMs = options.conditionalTimeoutMs ?? CONDITIONAL_PUT_TIMEOUT_MS;
  const cdn = options.publicOrigin === undefined ? "https://delivery.decocms.com" : options.publicOrigin;
  const doFetch = options.fetch ?? fetch;
  const trace = options.trace;
  const onRead = options.onRead;
  const timed = async <T>(op: string, run: () => Promise<T>): Promise<T> => {
    if (!trace) return run();
    const t = performance.now();
    try {
      return await run();
    } finally {
      trace(op, performance.now() - t);
    }
  };

  /** An immutable object from the CDN, or null to read it from R2. */
  const fromCdn = async (key: string): Promise<StoredObject | null> => {
    if (!cdn || !IMMUTABLE_KEY.test(key)) return null;
    try {
      const res = await timed("cdn", () => doFetch(`${cdn}/${key}`, { cf: { cacheEverything: true } } as RequestInit));
      if (res.status !== 200) {
        await res.body?.cancel();
        return null;
      }
      const text = await res.text();
      onRead?.(text.length);
      return { text, etag: res.headers.get("etag") };
    } catch {
      return null;
    }
  };

  const put = async (key: string, text: string, cacheControl: string, condition: PutCondition | undefined) => {
    const onlyIf: R2Conditional | Headers | undefined = !condition
      ? undefined
      : "ifMatch" in condition
        ? { etagMatches: unquote(condition.ifMatch) }
        : new Headers({ "if-none-match": "*" });
    const run = (async () => {
      let written: R2Object | null;
      try {
        written = await timed("put", () => bucket.put(key, text, { httpMetadata: { contentType: CONTENT_TYPE, cacheControl }, ...(onlyIf ? { onlyIf } : {}) }));
      } catch (error) {
        if (condition && isConditionError(error)) throw new ObjectChangedError(key);
        throw new DeliveryUnavailableError(key, error);
      }
      // The binding answers null when the precondition failed.
      if (!written) throw new ObjectChangedError(key);
      return { etag: written.httpEtag };
    })();
    return condition && DRAFT_KEY_RE.test(key) ? timeout(timeoutMs, key, run) : run;
  };

  function get(key: string): Promise<StoredObject | null>;
  function get(key: string, options: GetOptions): Promise<StoredObject | NotModified | null>;
  async function get(key: string, options?: GetOptions): Promise<StoredObject | NotModified | null> {
    if (!options?.ifNoneMatch) {
      const hit = await fromCdn(key);
      if (hit) return hit;
    }
    let object: R2Object | R2ObjectBody | null;
    try {
      object = await timed("get", () => bucket.get(key, options?.ifNoneMatch ? { onlyIf: { etagDoesNotMatch: unquote(options.ifNoneMatch) } } : undefined));
    } catch (error) {
      throw new DeliveryUnavailableError(key, error);
    }
    if (!object) return null;
    // With onlyIf, the binding answers the object without a body when the precondition failed: unchanged (304).
    if (typeof (object as Partial<R2ObjectBody>).text !== "function") {
      if (options?.ifNoneMatch) return { notModified: true };
      throw new DeliveryUnavailableError(key, new Error("no body"));
    }
    try {
      const body = object as R2ObjectBody;
      const text = await timed("body", () => body.text());
      onRead?.(text.length);
      return { text, etag: object.httpEtag };
    } catch (error) {
      throw new DeliveryUnavailableError(key, error);
    }
  }

  return {
    putJson: (key, value, cacheControl, condition) => put(key, JSON.stringify(value), cacheControl, condition),
    putText: (key, text, cacheControl, condition) => put(key, text, cacheControl, condition),
    get,
    async delete(key) {
      try {
        await bucket.delete(key);
      } catch (error) {
        throw new DeliveryUnavailableError(key, error);
      }
    },
    async listPage(prefix, { delimiter, maxKeys, continuationToken, startAfter }) {
      let res: R2Objects;
      try {
        res = await bucket.list({
          prefix,
          delimiter,
          limit: maxKeys,
          ...(continuationToken ? { cursor: continuationToken } : startAfter ? { startAfter } : {}),
        });
      } catch (error) {
        throw new DeliveryUnavailableError(prefix, error);
      }
      return { prefixes: res.delimitedPrefixes, nextToken: res.truncated ? res.cursor : null };
    },
  };
}
