// Pure helpers of the Assets gallery, ported from Studio (apps/web/src/components/file-picker/asset-utils.ts and
// apps/web/src/layouts/main-panel-tabs/asset-columns.ts): file kinds, names, sizes, the masonry columns and the
// checks of an in-place replace.
import { decimal, tr } from "@/i18n/use-t.ts";

import { limitLabel } from "../../src/asset-limits";

export type AssetKind = "image" | "video" | "document";

export const isImageKey = (key: string) => /\.(png|jpe?g|gif|webp|svg|avif|bmp|ico)$/i.test(key);
export const isVideoKey = (key: string) => /\.(mp4|webm|mov|m4v|ogv)$/i.test(key);

export function assetKind(key: string): AssetKind {
  if (isImageKey(key)) return "image";
  if (isVideoKey(key)) return "video";
  return "document";
}

export function extensionTag(key: string): string {
  const dot = key.lastIndexOf(".");
  if (dot < 0 || dot === key.length - 1) return "file";
  return key.slice(dot + 1).toLowerCase();
}

const UPLOAD_ID_PREFIX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-(?=.)/i;

/** The file name a person uploaded: the basename without the upload's uuid prefix. */
/** The hash VTEX's File Manager appends to a stored name (`<id>___<hash>.png`), as Studio's picker hides it. */
const VTEX_HASH_SUFFIX = /(?<=.)___[0-9a-z]+(?=\.[^.]+$|$)/i;
export const displayName = (key: string) => (key.split("/").pop() ?? key).replace(UPLOAD_ID_PREFIX, "").replace(VTEX_HASH_SUFFIX, "");

const formatExtension = (name: string) => {
  const ext = extensionTag(name);
  return ext === "jpeg" ? "jpg" : ext;
};

/** Whether `fileName` can replace `key` without changing its format. */
export const sameFormat = (key: string, fileName: string) => formatExtension(key) === formatExtension(fileName);

/** The file input filter that keeps a replacement in the same format. */
export function acceptFor(key: string): string | undefined {
  const ext = extensionTag(key);
  if (ext === "file") return undefined;
  return ext === "jpg" || ext === "jpeg" ? ".jpg,.jpeg" : `.${ext}`;
}

/** The URL a preview loads. A replace keeps the public URL, so the version makes the browser fetch the new bytes. */
export function previewUrl(publicUrl: string, lastModified: string | null): string {
  const version = lastModified ? Date.parse(lastModified) : Number.NaN;
  if (Number.isNaN(version)) return publicUrl;
  return `${publicUrl}${publicUrl.includes("?") ? "&" : "?"}v=${version}`;
}

export interface Dimensions {
  width: number;
  height: number;
}

/** Whether two sizes differ in proportion by more than 1%. */
export function aspectRatioDiffers(a: Dimensions, b: Dimensions): boolean {
  if (a.height <= 0 || b.height <= 0) return false;
  return Math.abs(a.width / a.height - b.width / b.height) / (b.width / b.height) > 0.01;
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${decimal(bytes / 1024, 1)} KB`;
  return `${decimal(bytes / (1024 * 1024), 1)} MB`;
}

/** Throws when the file is over the limit of the transport; `hint` says what else the person can do. */
export function checkSize(file: Pick<File, "size">, max: number, hint = ""): void {
  if (file.size > max) throw new Error(tr("assets.tooLarge", { size: formatSize(file.size), max: limitLabel(max) }) + (hint && ` ${hint}`));
}

/** Masonry column count from the measured grid width (`-1`: not measured yet). */
export function assetColumnCount(width: number): number {
  if (width < 640) return 2;
  if (width < 768) return 3;
  if (width < 1024) return 4;
  return 5;
}

/** Round-robin into columns so reading order stays left-to-right, top-to-bottom. */
export function distributeIntoColumns<T>(items: T[], count: number): T[][] {
  const columns: T[][] = Array.from({ length: count }, () => []);
  items.forEach((item, i) => columns[i % count]!.push(item));
  return columns;
}
