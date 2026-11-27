// A site's assets, through Studio's file storage as the person: the storage config (FILE_CONFIG_LIST, matched like
// Studio's assets tab), its files (FILE_OBJECTS_LIST, FILE_OBJECT_DELETE) and uploads (Studio's REST upload route, raw
// body). Uploaded files get a public URL (https://assets.decocms.com/<site>/… for the managed storage) that image
// fields store as is. No Studio change.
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
}

/** Studio's upload limit (upload-policy.ts). */
export const ASSET_MAX_BYTES = 100 * 1024 * 1024;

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

export async function listAssets(env: Env, org: string, auth: StudioAuth, configId: string, opts: { cursor?: string | null; search?: string | null }) {
  const args: Record<string, unknown> = { configId, maxKeys: 100 };
  if (opts.cursor) args.cursor = opts.cursor;
  if (opts.search) args.search = opts.search.slice(0, 256);
  const out = (await selfTool(env, org, auth, "FILE_OBJECTS_LIST", args)) as { items?: Asset[]; nextCursor?: string | null; listingError?: string };
  if (out.listingError === "access_denied") throw new StudioError(403, "The storage refused the listing.");
  return { items: out.items ?? [], next: out.nextCursor ?? null };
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
  file: { body: ReadableStream | ArrayBuffer | string; type: string; length: number | null; filename?: string | null; replace?: string | null },
): Promise<{ key: string; publicUrl: string; contentType: string; size: number }> {
  const q = new URLSearchParams();
  if (file.replace) q.set("replace", file.replace);
  else q.set("filename", (file.filename || "file").slice(0, 200));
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
