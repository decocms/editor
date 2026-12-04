// An in-memory R2Bucket with the binding's semantics the CMS store relies on: put/get with `onlyIf` (etagMatches,
// etagDoesNotMatch, `If-None-Match: *` as Headers), null on a failed put precondition, a body-less object on a failed
// get precondition, delimiter listing. ETags are MD5 hex like R2's.
import { createHash } from "node:crypto";

interface Stored {
  text: string;
  etag: string;
  httpMetadata: R2HTTPMetadata;
}

export interface FakeR2 {
  bucket: R2Bucket;
  objects: Map<string, Stored>;
  /** `get <key>`, `put <key>`, `refused <key>`, `delete <key>`, in order. */
  log: string[];
  /** Runs before each put: a test throws here (an R2 error). */
  beforePut?: (key: string) => void | Promise<void>;
}

function meta(key: string, o: Stored) {
  return { key, etag: o.etag, httpEtag: `"${o.etag}"`, size: o.text.length, httpMetadata: o.httpMetadata };
}

export function fakeR2(): FakeR2 {
  const objects = new Map<string, Stored>();
  const log: string[] = [];
  const self: FakeR2 = { bucket: null as unknown as R2Bucket, objects, log };
  const cond = (onlyIf: R2Conditional | Headers | undefined, current: Stored | undefined): boolean => {
    if (!onlyIf) return true;
    if (onlyIf instanceof Headers) {
      const inm = onlyIf.get("if-none-match");
      const im = onlyIf.get("if-match");
      if (inm === "*") return current === undefined;
      if (inm) return current?.etag !== inm.replace(/"/g, "");
      if (im) return current?.etag === im.replace(/"/g, "");
      return true;
    }
    if (onlyIf.etagMatches !== undefined) return current?.etag === onlyIf.etagMatches;
    if (onlyIf.etagDoesNotMatch !== undefined) return onlyIf.etagDoesNotMatch === "*" ? current === undefined : current?.etag !== onlyIf.etagDoesNotMatch;
    return true;
  };
  const bucket = {
    async get(key: string, options?: R2GetOptions) {
      log.push(`get ${key}`);
      const o = objects.get(key);
      if (!o) return null;
      const m = meta(key, o);
      if (!cond(options?.onlyIf as R2Conditional | Headers | undefined, o)) return m; // no body: precondition failed
      return { ...m, body: new Response(o.text).body, text: async () => o.text, json: async () => JSON.parse(o.text) };
    },
    async head(key: string) {
      const o = objects.get(key);
      return o ? meta(key, o) : null;
    },
    async put(key: string, value: string, options?: R2PutOptions) {
      await self.beforePut?.(key);
      const current = objects.get(key);
      if (!cond(options?.onlyIf as R2Conditional | Headers | undefined, current)) {
        log.push(`refused ${key}`);
        return null;
      }
      const etag = createHash("md5").update(value).digest("hex");
      const o: Stored = { text: value, etag, httpMetadata: (options?.httpMetadata ?? {}) as R2HTTPMetadata };
      objects.set(key, o);
      log.push(`put ${key}`);
      return meta(key, o);
    },
    async delete(key: string) {
      objects.delete(key);
      log.push(`delete ${key}`);
    },
    async list(options?: R2ListOptions) {
      const prefix = options?.prefix ?? "";
      const keys = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
      const prefixes = new Set<string>();
      for (const k of keys) {
        const slash = options?.delimiter ? k.indexOf(options.delimiter, prefix.length) : -1;
        if (slash > 0) prefixes.add(k.slice(0, slash + 1));
      }
      return { objects: [], delimitedPrefixes: [...prefixes].sort(), truncated: false };
    },
  };
  self.bucket = bucket as unknown as R2Bucket;
  return self;
}
