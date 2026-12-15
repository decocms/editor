import { isV8Schema } from "@decocms/shared/blocks-major";
import { renderMustacheTemplate } from "./array-item-display";
import type { LiveMeta } from "./resolve-schema";
import { safeImageUrl } from "@/lib/safe-image-url";
import { sectionSchemaChain } from "./section-schema";
import { underlyingSectionResolveType } from "./section-catalog";
import { resolveSectionPreviewContext } from "./section-variants";
import type { RawSection } from "./section-types";

/**
 * Read `@image` from the section's schema chain (own definition, then
 * allOf → Props). Port of admin `getItemImageSrc` schema lookup.
 */
export function resolveSectionImageTemplate(
  resolveType: string,
  meta: LiveMeta,
): string | undefined {
  for (const schema of sectionSchemaChain(resolveType, meta)) {
    const imageTpl =
      typeof schema.image === "string" ? schema.image : undefined;
    if (imageTpl?.includes("{{{")) return imageTpl;
  }
  return undefined;
}

/**
 * Section list thumbnail — direct port of admin `getItemImageSrc`.
 * Evaluated from raw section `formData` on each render (lazy/hidden detected inline).
 */
export function getSectionPreviewImageSrc(
  formData: RawSection,
  meta: LiveMeta | null | undefined,
): string | undefined {
  if (!meta) return undefined;

  const ctx = resolveSectionPreviewContext(formData, isV8Schema(meta));
  if (!ctx) return undefined;

  const imageTpl = resolveSectionImageTemplate(ctx.resolveType, meta);
  if (!imageTpl) return undefined;

  const rendered = renderMustacheTemplate(imageTpl, ctx.data);
  if (!rendered) return undefined;

  return safeImageUrl(rendered);
}

/** How many saved-block hops a global section may take to reach its type. */
const MAX_BLOCK_HOPS = 5;

function schemaGalleryImage(
  resolveType: string,
  meta: LiveMeta,
): string | undefined {
  for (const schema of sectionSchemaChain(resolveType, meta)) {
    const image = typeof schema.image === "string" ? schema.image : undefined;
    if (image && !image.includes("{{")) return safeImageUrl(image);
  }
  return undefined;
}

/**
 * A gallery card's image when nothing can render the section (the content
 * protocol never runs site code): the schema's `@image` when it is a plain
 * URL rather than a per-item template. A global section (a saved block) with
 * no image of its own uses the image of the section type it resolves to,
 * following block → block chains in `decofile`.
 */
export function resolveSectionGalleryImage(
  resolveType: string,
  meta: LiveMeta,
  decofile?: Record<string, unknown> | null,
): string | undefined {
  const seen = new Set<string>();
  let current = resolveType;
  for (let hop = 0; hop <= MAX_BLOCK_HOPS; hop++) {
    const image = schemaGalleryImage(current, meta);
    if (image) return image;

    seen.add(current);
    const block = decofile?.[current];
    if (!block || typeof block !== "object" || Array.isArray(block)) {
      return undefined;
    }
    const next = underlyingSectionResolveType(
      meta,
      block as Record<string, unknown>,
    );
    if (!next || seen.has(next)) return undefined;
    current = next;
  }
  return undefined;
}
