import { isV8Schema } from "@decocms/shared/blocks-major";
import Mustache from "mustache";
import { formatMustacheValue } from "./array-item-display";
import type { LiveMeta } from "./resolve-schema";
import { sectionSchemaChain } from "./section-schema";
import { resolveSectionPreviewContext } from "./section-variants";
import type { ParsedSection } from "./parse-sections";
import type { RawSection } from "./section-types";

/** Render the label as plain text — the section name is shown as-is, never as
 * HTML, so the default entity-escaping (`&` → `&amp;`) would corrupt it. An
 * object/array prop collapses to `""`/a join instead of `[object Object]`. */
const RENDER_CONFIG = { escape: formatMustacheValue };

/**
 * Read the `@title` from the section's schema chain (mirror of
 * `resolveSectionImageTemplate`). A Mustache template anywhere in the chain
 * wins; otherwise the first plain title (the block's `@title`, e.g.
 * "Prateleira de produtos") names the section instead of its file name.
 */
export function resolveSectionTitleTemplate(
  resolveType: string,
  meta: LiveMeta,
): string | undefined {
  let plain: string | undefined;
  for (const schema of sectionSchemaChain(resolveType, meta)) {
    const title =
      typeof schema.title === "string" ? schema.title.trim() : undefined;
    if (!title) continue;
    if (title.includes("{{")) return title;
    plain ??= title;
  }
  return plain;
}

/**
 * Resolve a section's display name from its component's `@title`: a Mustache
 * template is evaluated against the section's own props, a plain title is used
 * as-is. Returns undefined when there is no title, it renders empty, or
 * rendering fails — callers fall back to the resolve-type-derived label.
 */
export function getSectionDisplayTitle(
  formData: RawSection,
  meta: LiveMeta | null | undefined,
): string | undefined {
  if (!meta) return undefined;

  const ctx = resolveSectionPreviewContext(formData, isV8Schema(meta));
  if (!ctx) return undefined;

  try {
    const titleTpl = resolveSectionTitleTemplate(ctx.resolveType, meta);
    if (!titleTpl) return undefined;
    const rendered = Mustache.render(titleTpl, ctx.data, {}, RENDER_CONFIG);
    return rendered.trim() || undefined;
  } catch {
    return undefined;
  }
}

/**
 * The name the editor shows for a parsed page section — the tree row, the pane
 * header and its breadcrumb all use this, so they never diverge. Saved blocks
 * and multivariate rows keep their own labels; any other section takes its
 * `@title` (template rendered with its props, or plain), else `parsed.label`.
 */
export function sectionDisplayLabel(
  parsed: ParsedSection,
  raw: RawSection | undefined,
  meta: LiveMeta | null | undefined,
): string {
  if (!raw || parsed.isSavedBlock || parsed.isMultivariate) return parsed.label;
  return getSectionDisplayTitle(raw, meta) ?? parsed.label;
}
