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

/** 6 random characters of a-z and 0-9, for a slug that is taken. */
export function randomSuffix(): string {
  const abc = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return Array.from(bytes, (b) => abc[b % abc.length]).join("");
}

/** `base-xxxxxx` (6 random a-z0-9), `base` cut so the whole fits in `max`. Site and org slugs are global: a name clash gets this. */
export function suffixedSlug(base: string, max: number, suffix: string = randomSuffix()): string {
  const head = base.slice(0, max - suffix.length - 1).replace(/-+$/, "");
  return head ? `${head}-${suffix}` : suffix;
}

/** A slug Studio accepts, of at most `max` characters. */
export const validSlug = (slug: string, max: number) => slug.length <= max && /^[a-z0-9][a-z0-9-]*$/.test(slug);
