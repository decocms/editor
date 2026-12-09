// Slugs derived from a name, for a new organization or site. Pure: the standalone app shows the same preview the server
// saves. A site slug is Studio's `SITE_SLUG_RE` (packages/shared/src/site-slug.ts): at most 60 characters, an org slug
// ORGANIZATION_CREATE's: at most 50.

export const SITE_SLUG_MAX = 60;
export const ORG_SLUG_MAX = 50;

/** `name` as a slug: lowercase a-z, 0-9 and single dashes, no dash at either end, at most `max` characters. "" when nothing is left. */
export function slugify(name: string, max: number): string {
  return name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, max)
    .replace(/-+$/, "");
}

/** `base`, or `base-2`, `base-3`… (cut to fit `max`) when `taken` has it. */
export function uniqueSlug(base: string, taken: Iterable<string>, max: number): string {
  const used = new Set(taken);
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const slug = `${base.slice(0, max - suffix.length).replace(/-+$/, "")}${suffix}`;
    if (!used.has(slug)) return slug;
  }
}

/** A slug Studio accepts, of at most `max` characters. */
export const validSlug = (slug: string, max: number) => slug.length <= max && /^[a-z0-9][a-z0-9-]*$/.test(slug);
