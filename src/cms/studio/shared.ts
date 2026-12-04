// The few Studio modules the vendored hosted CMS files import, outside `apps/api/src/hosted` (see ./README.md):
// `@/storage/types` (CmsVia, CmsDraftRow), `@decocms/shared/site-slug` (isValidSiteSlug) and `@/lib/ttl-lru-cache`.

/** How a draft file or a revision was made (`via`, Studio's storage/types.ts). */
export type CmsVia = "studio" | "cli" | "token" | "studio-agent";

/** One row of Studio's `drafts` table, as `GET /api/cms/:site/drafts` lists it. */
export interface CmsDraftRow {
  site: string;
  name: string;
  slug: string;
  createdBy: string;
  via: CmsVia;
  createdAt: string;
}

/** packages/shared/src/site-slug.ts */
export const SITE_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,59}$/;

export function isValidSiteSlug(slug: string): boolean {
  return SITE_SLUG_RE.test(slug);
}

/** apps/api/src/lib/ttl-lru-cache.ts */
export interface TtlLruCache<T> {
  get(key: string): T | undefined;
  set(key: string, value: T): void;
  delete(key: string): void;
  clear(): void;
  size(): number;
}

interface Entry<T> {
  value: T;
  expiresAt: number;
}

export function createTtlLruCache<T>(options?: {
  ttlMs?: number;
  maxSize?: number;
  /** Promote entries to most-recently-used on read (true access-ordered LRU). */
  updateRecencyOnGet?: boolean;
}): TtlLruCache<T> {
  const ttlMs = options?.ttlMs ?? 60_000;
  const maxSize = options?.maxSize ?? 10_000;
  const updateRecencyOnGet = options?.updateRecencyOnGet ?? false;
  const cache = new Map<string, Entry<T>>();

  function evict() {
    if (cache.size <= maxSize) return;
    const now = Date.now();
    for (const [key, entry] of cache) {
      if (entry.expiresAt <= now) cache.delete(key);
    }
    // Still over the cap after dropping expired entries: shed oldest-inserted.
    while (cache.size > maxSize) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  }

  return {
    get(key) {
      const entry = cache.get(key);
      if (!entry) return undefined;
      if (entry.expiresAt <= Date.now()) {
        cache.delete(key);
        return undefined;
      }
      if (updateRecencyOnGet) {
        // Move to newest position, preserving the original expiry.
        cache.delete(key);
        cache.set(key, entry);
      }
      return entry.value;
    },

    set(key, value) {
      // Delete-then-set so re-inserted keys move to the newest position,
      // keeping insertion order aligned with recency on writes.
      cache.delete(key);
      cache.set(key, { value, expiresAt: Date.now() + ttlMs });
      evict();
    },

    delete(key) {
      cache.delete(key);
    },

    clear() {
      cache.clear();
    },

    size() {
      return cache.size;
    },
  };
}
