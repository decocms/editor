// What a release changed, for the Releases table (web/editor/releases.tsx): its index compared with the index of the
// release before it (`meta.previous`, the one that was live when it was made). Releases are immutable, so the answer
// for a release id never changes: it is kept per isolate and, in a Worker, in the colo's cache.
//
// Cost of one release, once: its meta (already cached by the listing), two indexes and the bodies of at most
// `MAX_BODIES` changed entries (pages first), every one an immutable object read through the delivery CDN first
// (src/cms/r2-store.ts). A changed page's bodies say which sections changed; the other entries are named only.
import { readBlockBody, readRevisionIndex, readRevisionMeta, MalformedObjectError, type RevisionIndex } from "./studio/cms-release";
import type { DeliveryStore } from "./studio/delivery-store";
import type { IndexEntry } from "./studio/block-meta";

export type ReleaseChangeStatus = "new" | "edited" | "removed";

/** One block a release added, changed or removed. */
export interface ReleaseChange {
  name: string;
  status: ReleaseChangeStatus;
  /** A page: its entry has a `path`. */
  kind: "page" | "block";
  type?: string;
  path?: string;
  /** The body's own `name` (a page's title), when its body was read. */
  title?: string;
  /** An edited page whose bodies were read: the sections (their `__resolveType`) it added, changed and removed, and
   * whether the rest only moved. */
  sections?: { added: string[]; changed: string[]; removed: string[]; moved: boolean };
  /** An edited entry whose bodies were read: its top-level keys besides `sections` that differ (`seo`, `name`…). */
  fields?: string[];
  /** A new page whose body was read: how many sections it has. */
  sectionCount?: number;
}

export interface ReleaseChanges {
  revision: string;
  previous: string | null;
  /** The release copies another one's content (a rollback). */
  reapplyOf: string | null;
  /** The changes, pages first (`/` first, then by path), then blocks by name; at most `MAX_CHANGES`. */
  changes: ReleaseChange[];
  /** How many changes are left out of `changes`. */
  more: number;
}

export const MAX_CHANGES = 40;
/** At most this many changed entries have their bodies read (both sides of an edit). */
export const MAX_BODIES = 8;
/** At most this many section names per list. */
const MAX_SECTIONS = 12;
const MAX_FIELDS = 6;

const isPage = (e: IndexEntry | undefined) => typeof e?.meta?.path === "string";
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** JSON with sorted keys: two bodies that differ only in key order compare equal. */
export function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (isRecord(v))
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable(v[k])}`)
      .join(",")}}`;
  return JSON.stringify(v) ?? "null";
}

/** A page's sections as one flat list: every variant's list (a multivariate `sections`), lazy and deferred wrappers
 * opened. */
export function flatSections(v: unknown, depth = 0): unknown[] {
  if (depth > 6) return [];
  if (Array.isArray(v)) return v.flatMap((s) => (isRecord(s) && isRecord(s.section) && /lazy|deferred/i.test(String(s.__resolveType)) ? [s.section] : [s]));
  if (!isRecord(v)) return [];
  if (Array.isArray(v.variants)) return v.variants.flatMap((x) => flatSections(isRecord(x) ? x.value : null, depth + 1));
  if (Array.isArray(v.value)) return flatSections(v.value, depth + 1);
  return [];
}

const typeOf = (s: unknown) => (isRecord(s) && typeof s.__resolveType === "string" ? s.__resolveType : "?");

/** The sections that differ between two lists, matched by content, then by type. */
export function sectionDiff(before: unknown[], after: unknown[]): NonNullable<ReleaseChange["sections"]> {
  const left = before.map((s) => ({ s, key: stable(s) }));
  const right = after.map((s) => ({ s, key: stable(s) }));
  const pool = new Map<string, number>();
  for (const l of left) pool.set(l.key, (pool.get(l.key) ?? 0) + 1);
  const unmatched: typeof right = [];
  for (const r of right) {
    const n = pool.get(r.key) ?? 0;
    if (n > 0) pool.set(r.key, n - 1);
    else unmatched.push(r);
  }
  const rest = left.filter((l) => {
    const n = pool.get(l.key) ?? 0;
    if (n > 0) {
      pool.set(l.key, n - 1);
      return true;
    }
    return false;
  });
  const added: string[] = [];
  const changed: string[] = [];
  for (const r of unmatched) {
    const i = rest.findIndex((l) => typeOf(l.s) === typeOf(r.s));
    if (i >= 0) {
      rest.splice(i, 1);
      changed.push(typeOf(r.s));
    } else added.push(typeOf(r.s));
  }
  const removed = rest.map((l) => typeOf(l.s));
  const moved = !added.length && !changed.length && !removed.length && left.map((l) => l.key).join("\n") !== right.map((r) => r.key).join("\n");
  return { added: added.slice(0, MAX_SECTIONS), changed: changed.slice(0, MAX_SECTIONS), removed: removed.slice(0, MAX_SECTIONS), moved };
}

/** The top-level keys besides `sections` whose values differ. */
function fieldDiff(before: Record<string, unknown>, after: Record<string, unknown>): string[] {
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => k !== "sections" && k !== "__resolveType");
  return keys.filter((k) => stable(before[k]) !== stable(after[k])).slice(0, MAX_FIELDS);
}

/** The entries two indexes differ in, pages first. */
export function indexDiff(before: RevisionIndex["blocks"], after: RevisionIndex["blocks"]): ReleaseChange[] {
  const out: ReleaseChange[] = [];
  for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const b = before[name];
    const a = after[name];
    if (a && b && a.version === b.version) continue;
    const e = (a ?? b)!;
    const status: ReleaseChangeStatus = !b ? "new" : !a ? "removed" : "edited";
    out.push({ name, status, kind: isPage(e) ? "page" : "block", ...(e.meta?.type ? { type: e.meta.type } : {}), ...(typeof e.meta?.path === "string" ? { path: e.meta.path } : {}) });
  }
  const rank = (c: ReleaseChange) => (c.kind === "page" ? (c.path === "/" ? 0 : 1) : 2);
  return out.sort((x, y) => rank(x) - rank(y) || (x.path ?? "").localeCompare(y.path ?? "") || x.name.localeCompare(y.name));
}

/** What `revision` changed from the release before it. Throws `MalformedObjectError` when it has no readable meta. */
export async function releaseChanges(store: DeliveryStore, site: string, revision: string): Promise<ReleaseChanges> {
  const meta = await readRevisionMeta(store, site, revision);
  if (!meta) throw new MalformedObjectError(revision);
  const [after, before] = await Promise.all([readRevisionIndex(store, site, revision), meta.previous ? readRevisionIndex(store, site, meta.previous) : null]);
  const all = indexDiff(before?.blocks ?? {}, after.blocks);
  const changes = all.slice(0, MAX_CHANGES);
  let failed = false;
  const body = (idx: RevisionIndex | null, name: string) => {
    const v = idx?.blocks[name]?.version;
    return v
      ? readBlockBody(store, site, v).catch(() => {
          failed = true;
          return null;
        })
      : Promise.resolve(null);
  };
  // The first release has no previous one: every block is new, and nothing more is read.
  if (before)
    await Promise.all(
      changes.slice(0, MAX_BODIES).map(async (c) => {
        const [b, a] = await Promise.all([c.status === "new" ? null : body(before, c.name), c.status === "removed" ? null : body(after, c.name)]);
        const own = isRecord(a) ? a : isRecord(b) ? b : null;
        if (own && typeof own.name === "string" && own.name.trim()) c.title = own.name.trim();
        if (c.status === "edited" && isRecord(a) && isRecord(b)) {
          if (c.kind === "page" && ("sections" in a || "sections" in b)) c.sections = sectionDiff(flatSections(b.sections), flatSections(a.sections));
          c.fields = fieldDiff(b, a);
        }
        if (c.status === "new" && c.kind === "page" && isRecord(a)) c.sectionCount = flatSections(a.sections).length;
      }),
    );
  const out: ReleaseChanges = { revision, previous: meta.previous, reapplyOf: meta.reapplyOf ?? null, changes, more: all.length - changes.length };
  if (failed) partial.add(out);
  return out;
}

/** Answers built while a body read failed: shown, but never kept, so a passing failure is not remembered for a year. */
const partial = new WeakSet<ReleaseChanges>();

/** Answers kept per isolate: a release's changes never change. */
const kept = new Map<string, ReleaseChanges>();
const KEEP = 500;
/** The colo's cache key of an answer (a URL the Cache API accepts; nothing is fetched from it). v: the answer's shape. */
const cacheKey = (site: string, revision: string) => `https://release-changes.cache/v1/${encodeURIComponent(site)}/${revision}`;

/** `releaseChanges`, kept: in this isolate, then in the colo's cache (a Worker's `caches.default`, when there is one). */
export async function cachedReleaseChanges(store: DeliveryStore, site: string, revision: string): Promise<ReleaseChanges> {
  const key = `${site}\0${revision}`;
  const hit = kept.get(key);
  if (hit) return hit;
  const cache = (globalThis as { caches?: { default?: Cache } }).caches?.default ?? null;
  const cached = cache ? await cache.match(cacheKey(site, revision)).catch(() => undefined) : undefined;
  const value = cached ? ((await cached.json()) as ReleaseChanges) : await releaseChanges(store, site, revision);
  if (!cached && partial.has(value)) return value;
  if (!cached && cache) await cache.put(cacheKey(site, revision), Response.json(value, { headers: { "cache-control": "public, max-age=31536000, immutable" } })).catch(() => {});
  kept.set(key, value);
  if (kept.size > KEEP) kept.delete(kept.keys().next().value!);
  return value;
}

/** Test-only. */
export const forgetReleaseChanges = () => kept.clear();
