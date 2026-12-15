// The few Studio modules the vendored hosted CMS files import, outside `apps/api/src/hosted` (see ./README.md):
// `@/storage/types` (CmsVia, CmsDraftRow), `@/storage/ports` (DraftStoragePort), `@decocms/shared/site-slug`
// (isValidSiteSlug), `@/lib/ttl-lru-cache`, `@decocms/shared/release-notes`, `@decocms/shared/deco-site-production-url`
// (sanitizeSiteUrl, resolvePreviewServerUrl, productionUrlFromDomain), `@decocms/shared/editor-v8` (isEditorV8Project)
// and the one field of `StudioContext["auth"]` that via.ts reads. Copied unchanged except where noted.

/** How a draft file or a revision was made (`via`, Studio's storage/types.ts). */
export type CmsVia = "studio" | "cli" | "token" | "studio-agent" | "editor";

/** One row of Studio's `drafts` table, as `GET /api/cms/:site/drafts` lists it. */
export interface CmsDraftRow {
  site: string;
  name: string;
  slug: string;
  createdBy: string;
  via: CmsVia;
  createdAt: string;
  /**
   * deco Editor addition (not in Studio): the address that previews this draft instead of the site's (a pull
   * request's deploy preview), or null/absent for the site's.
   */
  previewServerUrl?: string | null;
  /** deco Editor addition: the draft has its own schema (`deco schema push --draft`), read instead of the site's. */
  ownSchema?: boolean;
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

/** apps/api/src/storage/ports.ts (DraftStoragePort) */
export interface DraftStoragePort {
  /** The site's drafts, newest first. */
  list(site: string): Promise<CmsDraftRow[]>;
  get(site: string, name: string): Promise<CmsDraftRow | null>;
  /**
   * Inserts the row unless (site, name) exists, then reads the row that is
   * there: the race loser gets the winner's slug. `created` says whether
   * this call inserted it.
   */
  insertIfAbsent(
    row: Omit<CmsDraftRow, "createdAt">,
  ): Promise<{ row: CmsDraftRow; created: boolean }>;
  /** Deletes the row; false when there was none. */
  delete(site: string, name: string): Promise<boolean>;
}

/**
 * `StudioContext["auth"]`, only what via.ts reads (apps/api/src/core/studio-context.ts). deco Editor maps its own
 * sign-ins to these methods (src/cms/direct.ts).
 */
export interface StudioContext {
  auth: { method?: "session" | "mcpOAuth" | "apiKey" | "studioJwt"; onBehalfOf?: boolean };
}

/** packages/shared/src/release-notes.ts */
export const MADE_CURRENT_PREFIX = "Made current: ";
export const LEGACY_MADE_CURRENT_PREFIX = "Reapply: ";
export const MADE_CURRENT_PREFIXES = [MADE_CURRENT_PREFIX, LEGACY_MADE_CURRENT_PREFIX] as const;
export const NO_NOTE_TITLE = /^chore\(decofile\):/;
export function datedReleaseNote(utcMinute: string): string {
  return `release from ${utcMinute}`;
}
export const DATED_RELEASE_NOTE = /^(?:release|version) from (\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}) UTC$/;
export const UNKNOWN_RELEASE_NOTE = "earlier release";
export const UNKNOWN_RELEASE_NOTES: ReadonlySet<string> = new Set([UNKNOWN_RELEASE_NOTE, "earlier version"]);

/** packages/shared/src/deco-site-production-url.ts */
export function sanitizeSiteUrl(value: string | null | undefined): string | null {
  const raw = value?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.href;
  } catch {
    return null;
  }
}

export function resolvePreviewServerUrl(
  metadata: { previewServerUrl?: string | null; productionUrl?: string | null } | null | undefined,
): string | null {
  return sanitizeSiteUrl(metadata?.previewServerUrl) ?? sanitizeSiteUrl(metadata?.productionUrl);
}

export function productionUrlFromDomain(domain: string | null | undefined): string | null {
  const raw = domain?.trim();
  if (!raw) return null;
  const withProtocol = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  return sanitizeSiteUrl(withProtocol);
}

/** packages/shared/src/editor-v8.ts */
export const EDITOR_V8_METADATA_KEY = "editorV8";
export function isEditorV8Project(metadata: object | null | undefined): boolean {
  return (metadata as Record<string, unknown> | null | undefined)?.[EDITOR_V8_METADATA_KEY] === true;
}
