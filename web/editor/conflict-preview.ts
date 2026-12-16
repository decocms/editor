// How the conflict dialog shows one version of a value: copied from deco Studio's form-conflict.ts (decocms/studio,
// apps/web/src/components/sections-editor/form-conflict.ts, the part from `ValuePreview` to `diffWords`), unchanged.
import type { SchemaProperty } from "@/components/sections-editor/resolve-schema";

/** How the dialog shows one version of a value. */
export type ValuePreview =
  | { kind: "empty" }
  | { kind: "text"; text: string }
  | { kind: "image"; src: string }
  | { kind: "yesNo"; value: boolean }
  | { kind: "list"; count: number; items: string[] }
  | { kind: "fields"; entries: Array<{ label: string; text: string }> };

const IMAGE_URL = /\.(png|jpe?g|gif|webp|avif|svg)(\?.*)?$/i;
const SUMMARY_LENGTH = 60;
const LISTED = 3;

function looksLikeImage(text: string, schema: SchemaProperty | null): boolean {
  if (schema?.format === "image-uri") return true;
  return (
    text.startsWith("data:image/") ||
    (/^(https?:)?\/\//.test(text) && IMAGE_URL.test(text))
  );
}

/** Text a person reads from a value: rich text without its tags. */
function plainText(text: string, schema: SchemaProperty | null): string {
  const rich =
    schema?.format === "rich-text" ||
    schema?.format === "rich-text-inline" ||
    schema?.format === "html" ||
    /<\/?[a-z][^>]*>/i.test(text);
  if (!rich) return text;
  // Line breaks for the tags that end a line, then the text the browser would show: the parser
  // drops every tag and decodes every entity once (no regex sanitizing, no double unescaping).
  const marked = text
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6])>/gi, "\n");
  return htmlToText(marked)
    .replace(/\u00a0/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

const ENTITIES: Record<string, string> = {
  "&nbsp;": " ",
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
};

/** The text content of an HTML fragment. Shown as text, never as markup. */
function htmlToText(html: string): string {
  if (typeof DOMParser !== "undefined") {
    return (
      new DOMParser().parseFromString(html, "text/html").body.textContent ?? ""
    );
  }
  // No DOM (tests, server): drop tags until none is left, then decode each entity once.
  let out = html;
  for (let previous = ""; previous !== out; ) {
    previous = out;
    out = out.replace(/<[^<>]*>/g, "");
  }
  return out
    .replace(/<|>/g, "")
    .replace(/&(nbsp|amp|lt|gt|quot|#39);/g, (m) => ENTITIES[m] ?? m);
}

function shorten(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > SUMMARY_LENGTH
    ? `${flat.slice(0, SUMMARY_LENGTH - 1)}…`
    : flat;
}

function fileName(src: string): string {
  if (src.startsWith("data:")) return "image";
  const path = src.split(/[?#]/)[0] ?? src;
  return decodeURIComponent(path.split("/").pop() || src);
}

/**
 * One line that names a value: its text, an image's file name, a list's
 * size, an item's title. `labels` words the parts that aren't the user's
 * content.
 */
export function summarizeValue(
  value: unknown,
  schema: SchemaProperty | null,
  labels: ValueLabels,
): string {
  const preview = previewValue(value, schema);
  switch (preview.kind) {
    case "empty":
      return labels.empty;
    case "text":
      return shorten(preview.text);
    case "image":
      return fileName(preview.src);
    case "yesNo":
      return preview.value ? labels.yes : labels.no;
    case "list":
      return labels.items(preview.count);
    case "fields":
      return shorten(
        preview.entries.map((entry) => entry.text).join(" · ") || labels.empty,
      );
  }
}

export interface ValueLabels {
  empty: string;
  yes: string;
  no: string;
  items: (count: number) => string;
}

/** What to show for one version of a value, by its kind. */
export function previewValue(
  value: unknown,
  schema: SchemaProperty | null,
): ValuePreview {
  if (value === undefined || value === null || value === "") {
    return { kind: "empty" };
  }
  if (typeof value === "string") {
    if (looksLikeImage(value, schema)) return { kind: "image", src: value };
    return { kind: "text", text: plainText(value, schema) };
  }
  if (typeof value === "number" || typeof value === "bigint") {
    return { kind: "text", text: String(value) };
  }
  if (typeof value === "boolean") return { kind: "yesNo", value };
  if (Array.isArray(value)) {
    const itemSchema = schema?.items ?? null;
    return {
      kind: "list",
      count: value.length,
      items: value
        .slice(0, LISTED)
        .map((item) => itemTitle(item, itemSchema) ?? ""),
    };
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    // A value wrapped by a loader or a flag (`{ __resolveType, value }`)
    // reads as the value it wraps.
    if ("value" in record && Object.keys(record).length <= 2) {
      return previewValue(record.value, schema?.properties?.value ?? schema);
    }
    const entries = Object.entries(record)
      .filter(([key, inner]) => !key.startsWith("__") && inner !== undefined)
      .flatMap(([key, inner]) => {
        const innerSchema = schema?.properties?.[key] ?? null;
        const preview = previewValue(inner, innerSchema);
        if (preview.kind === "empty") return [];
        const text =
          preview.kind === "text"
            ? shorten(preview.text)
            : preview.kind === "image"
              ? fileName(preview.src)
              : preview.kind === "yesNo"
                ? preview.value
                  ? "✓"
                  : "✗"
                : preview.kind === "list"
                  ? `${preview.count}`
                  : "…";
        return [{ label: innerSchema?.title?.trim() || key, text }];
      })
      .slice(0, 4);
    return entries.length > 0 ? { kind: "fields", entries } : { kind: "empty" };
  }
  return { kind: "text", text: String(value) };
}

/** A list item's title: its `titleBy` field, else its first text field. */
function itemTitle(item: unknown, schema: SchemaProperty | null) {
  if (typeof item === "string") return shorten(plainText(item, schema));
  if (!item || typeof item !== "object" || Array.isArray(item)) return null;
  const record = item as Record<string, unknown>;
  const by = schema?.titleBy;
  const titled = by ? record[by] : undefined;
  if (typeof titled === "string" && titled.trim()) return shorten(titled);
  for (const [key, inner] of Object.entries(record)) {
    if (key.startsWith("__") || typeof inner !== "string" || !inner.trim()) {
      continue;
    }
    if (looksLikeImage(inner, schema?.properties?.[key] ?? null)) continue;
    return shorten(plainText(inner, null));
  }
  return null;
}

/** A stretch of text in a word diff: in both versions, or in one only. */
export interface DiffPart {
  text: string;
  /** "same": in both; "changed": only in the version it is shown in. */
  kind: "same" | "changed";
}

const DIFF_TOKEN_LIMIT = 1500;

/**
 * A word-level comparison of two texts, as each side shows it: the words the
 * other version doesn't have are marked. Long texts are shown whole, unmarked.
 */
export function diffWords(
  mine: string,
  theirs: string,
): { mine: DiffPart[]; theirs: DiffPart[] } {
  const a = mine.split(/(\s+)/).filter((token) => token !== "");
  const b = theirs.split(/(\s+)/).filter((token) => token !== "");
  if (a.length > DIFF_TOKEN_LIMIT || b.length > DIFF_TOKEN_LIMIT) {
    return {
      mine: [{ text: mine, kind: "changed" }],
      theirs: [{ text: theirs, kind: "changed" }],
    };
  }
  // Longest common subsequence of the tokens, filled from the end.
  const lcs: number[][] = Array.from({ length: a.length + 1 }, () =>
    new Array<number>(b.length + 1).fill(0),
  );
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      const row = lcs[i] as number[];
      row[j] =
        a[i] === b[j]
          ? ((lcs[i + 1] as number[])[j + 1] as number) + 1
          : Math.max(
              (lcs[i + 1] as number[])[j] as number,
              row[j + 1] as number,
            );
    }
  }
  const mineParts: DiffPart[] = [];
  const theirParts: DiffPart[] = [];
  const push = (parts: DiffPart[], text: string, kind: DiffPart["kind"]) => {
    const last = parts.at(-1);
    // Whitespace between two changed words reads as part of the change.
    if (last && (last.kind === kind || (kind === "same" && !text.trim()))) {
      last.text += text;
    } else parts.push({ text, kind });
  };
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      push(mineParts, a[i] as string, "same");
      push(theirParts, b[j] as string, "same");
      i++;
      j++;
    } else if (
      ((lcs[i + 1] as number[])[j] as number) >=
      ((lcs[i] as number[])[j + 1] as number)
    ) {
      push(mineParts, a[i] as string, "changed");
      i++;
    } else {
      push(theirParts, b[j] as string, "changed");
      j++;
    }
  }
  for (; i < a.length; i++) push(mineParts, a[i] as string, "changed");
  for (; j < b.length; j++) push(theirParts, b[j] as string, "changed");
  return { mine: mineParts, theirs: theirParts };
}
