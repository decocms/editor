import { displayName } from "../../../../editor/asset-utils";

/** Shared filename helpers for ImageField/FileField previews (URL → display name/extension). */
export function basename(url: string): string {
  try {
    const path = new URL(url).pathname;
    return decodeURIComponent(path.split("/").pop() ?? url);
  } catch {
    return url.split("/").pop() ?? url;
  }
}

export function extension(filename: string): string {
  const dot = filename.lastIndexOf(".");
  if (dot < 0 || dot === filename.length - 1) return "";
  return filename.slice(dot + 1).toLowerCase();
}

/** What a media field shows of its value: the uploaded file's own name, and its extension. Nothing for inline data. */
export function mediaName(url: string): { name: string; ext: string } {
  if (!url || /^data:/i.test(url)) return { name: "", ext: "" };
  const name = displayName(basename(url.split(/[?#]/)[0]!));
  return { name, ext: extension(name) };
}
