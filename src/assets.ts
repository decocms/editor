// A site's assets, through Studio's file storage as the person: the storage config (FILE_CONFIG_LIST, matched like
// Studio's assets tab), its files (FILE_OBJECTS_LIST, FILE_OBJECT_DELETE) and uploads (Studio's REST upload route, raw
// body). Uploaded files get a public URL (https://assets.decocms.com/<site>/… for the managed storage) that image
// fields store as is. With the project's VTEX media uploads on (and only then: the callers check it), Studio sends an upload to the store's File Manager
// first (the `project` parameter), and the list also pages the store's Multimedia gallery (FILE_VTEX_MEDIA_LIST),
// read-only here.
import type { Env } from "./env";
import { authHeaders, selfTool, StudioError, studioOrigin, type Project, type StudioAuth } from "./studio";

export interface AssetStorage {
  id: string;
  name: string;
  publicUrlBase: string | null;
}

export interface Asset {
  key: string;
  size: number;
  lastModified: string | null;
  publicUrl: string;
  /** In the project's VTEX store, not in Studio's storage: no replace or delete here. */
  source?: "vtex";
}

const ASSET_TYPE = /^(image\/(png|jpeg|gif|webp|svg\+xml|avif|x-icon|vnd\.microsoft\.icon)|video\/(mp4|webm|quicktime)|audio\/[a-z0-9.+-]+|application\/pdf|font\/(woff2?|ttf|otf))$/;
export const assetTypeAllowed = (type: string) => ASSET_TYPE.test(type.split(";")[0]!.trim().toLowerCase());

/**
 * The site's storage, as Studio's assets tab picks it: the project's `assetStorageConfigId` when set (and nothing
 * else), else a config whose siteSlug, bucket, or `deco-assets-<site>` bucket names the site.
 */
export async function assetStorage(env: Env, org: string, site: string, project: Pick<Project, "assetStorageConfigId"> | null, auth: StudioAuth): Promise<AssetStorage | null> {
  const out = (await selfTool(env, org, auth, "FILE_CONFIG_LIST", {})) as { configs?: Array<Record<string, unknown>> };
  const configs = out.configs ?? [];
  const slug = site.toLowerCase();
  const pick = project?.assetStorageConfigId
    ? configs.find((c) => c.id === project.assetStorageConfigId)
    : (configs.find((c) => c.siteSlug === slug) ?? configs.find((c) => c.bucket === slug) ?? configs.find((c) => c.bucket === `deco-assets-${slug}`));
  if (!pick || typeof pick.id !== "string") return null;
  return { id: pick.id, name: typeof pick.name === "string" ? pick.name : pick.id, publicUrlBase: typeof pick.publicUrlBase === "string" ? pick.publicUrlBase : null };
}

/** The project's VTEX Multimedia gallery, newest first. Empty when Studio, the project or the store has none. */
/** A page of the project's VTEX Multimedia gallery, newest first. Empty when Studio, the project or the store has none. */
async function vtexMedia(env: Env, org: string, auth: StudioAuth, projectId: string, cursor: string | null, search: string | undefined) {
  try {
    const out = (await selfTool(env, org, auth, "FILE_VTEX_MEDIA_LIST", { projectId, ...(cursor ? { cursor } : {}), ...(search ? { search } : {}) })) as { items?: Asset[]; nextCursor?: string | null };
    return { items: (out.items ?? []).map((a) => ({ ...a, source: "vtex" as const })), next: out.nextCursor ?? null };
  } catch {
    return { items: [] as Asset[], next: null };
  }
}

const newestFirst = (a: Asset, b: Asset) => (b.lastModified ?? "").localeCompare(a.lastModified ?? "");

/**
 * The cursor of the next page holds where each list stopped: the storage's (`b`) and the gallery's (`v`). A list
 * whose cursor is null has ended. A cursor without the prefix is a storage cursor alone (a page from before the gallery).
 */
type Cursor = { b: string | null; v: string | null };
const CURSOR_PREFIX = "m.";
const MAX_CURSOR = 4096;
const encodeCursor = (c: Cursor) => CURSOR_PREFIX + btoa(JSON.stringify(c));
export function decodeCursor(raw: string): Cursor {
  if (!raw.startsWith(CURSOR_PREFIX)) return { b: raw, v: null };
  try {
    const c = JSON.parse(atob(raw.slice(CURSOR_PREFIX.length))) as Partial<Cursor>;
    const ok = (x: unknown): x is string | null => x === null || (typeof x === "string" && x.length > 0 && x.length <= MAX_CURSOR);
    if (ok(c.b) && ok(c.v)) return { b: c.b, v: c.v };
  } catch {}
  throw new StudioError(400, "Invalid cursor.");
}

/**
 * A page of the storage's files. With a `projectId`, the page also holds the next files of the store's VTEX gallery,
 * newest first. Each list keeps its own place, so both page to the end. The order between pages is by list, not by
 * date: a page holds the next 100 of each.
 */
export async function listAssets(env: Env, org: string, auth: StudioAuth, configId: string, opts: { cursor?: string | null; search?: string | null; projectId?: string | null }) {
  const search = opts.search ? opts.search.slice(0, 256) : undefined;
  const first = !opts.cursor;
  const at = opts.cursor ? decodeCursor(opts.cursor) : { b: null, v: null };
  const readBucket = first || at.b !== null;
  const readVtex = !!opts.projectId && (first || at.v !== null);
  const args: Record<string, unknown> = { configId, maxKeys: 100 };
  if (at.b) args.cursor = at.b;
  if (search) args.search = search;
  const [out, vtex] = await Promise.all([
    readBucket ? (selfTool(env, org, auth, "FILE_OBJECTS_LIST", args) as Promise<{ items?: Asset[]; nextCursor?: string | null; listingError?: string }>) : Promise.resolve({ items: [], nextCursor: null }),
    readVtex ? vtexMedia(env, org, auth, opts.projectId!, at.v, search) : Promise.resolve({ items: [] as Asset[], next: null }),
  ]);
  if ("listingError" in out && out.listingError === "access_denied") throw new StudioError(403, "The storage refused the listing.");
  const items = out.items ?? [];
  const keys = new Set(items.map((a) => a.key));
  const merged = vtex.items.length ? [...items, ...vtex.items.filter((a) => !keys.has(a.key))].sort(newestFirst) : items;
  const nextB = readBucket ? (out.nextCursor ?? null) : null;
  // Without the gallery, the cursor stays the storage's own, as before.
  const next = !opts.projectId ? nextB : nextB || vtex.next ? encodeCursor({ b: nextB, v: vtex.next }) : null;
  return { items: merged, next };
}

export async function deleteAsset(env: Env, org: string, auth: StudioAuth, configId: string, key: string) {
  await selfTool(env, org, auth, "FILE_OBJECT_DELETE", { configId, key });
}

/** Stream one file to Studio's upload route. `replace` overwrites that key instead of making a new one. */
export async function uploadAsset(
  env: Env,
  org: string,
  auth: StudioAuth,
  configId: string,
  file: { body: ReadableStream | ArrayBuffer | Uint8Array<ArrayBuffer> | string; type: string; length: number | null; filename?: string | null; replace?: string | null; project?: string | null },
): Promise<{ key: string; publicUrl: string; contentType: string; size: number }> {
  const q = new URLSearchParams();
  if (file.replace) q.set("replace", file.replace);
  else q.set("filename", (file.filename || "file").slice(0, 200));
  // Studio sends a new image or MP4 to the project's VTEX store when the project turned that on.
  if (file.project && !file.replace) q.set("project", file.project);
  const headers: Record<string, string> = { ...authHeaders(auth), "content-type": file.type, accept: "application/json" };
  if (file.length !== null) headers["content-length"] = String(file.length);
  const res = await fetch(`${studioOrigin(env)}/api/${encodeURIComponent(org)}/file-configs/${encodeURIComponent(configId)}/upload?${q}`, {
    method: "POST",
    headers,
    body: file.body,
  });
  const text = await res.text();
  if (!res.ok) {
    let message = `Upload failed (HTTP ${res.status})`;
    try {
      message = (JSON.parse(text) as { message?: string }).message || message;
    } catch {}
    throw new StudioError(res.status === 413 || res.status === 415 ? 400 : res.status, message);
  }
  return JSON.parse(text);
}
