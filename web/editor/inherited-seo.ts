// What a page's empty SEO fields show: the global SEO block's values, as the site renders them. Read-only: nothing here
// is written to the page.
//
// The block is the one the page's SEO names as its fallback in the v7 `SEOControl` convention, `globalSEO`; a site with
// no such block falls back to `Site SEO` (osklenbr-faststore's `resolveSourceSeo` does the same). A page whose SEO says
// `withoutGlobalSeo` has no fallback.
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown) => (typeof v === "string" && v.trim() ? v : undefined);

/** The block names a page's SEO falls back to, in order. */
export const GLOBAL_SEO_BLOCKS = ["globalSEO", "Site SEO"] as const;

/** The global SEO block of a page's SEO, from the names the draft has; null when it has none or the SEO opts out. */
export function globalSeoBlock(names: Iterable<string>, seo: unknown): string | null {
  if (isObj(seo) && seo.withoutGlobalSeo === true) return null;
  const have = new Set(names);
  return GLOBAL_SEO_BLOCKS.find((n) => have.has(n)) ?? null;
}

/** A template with `%s` takes the value; a template without one is the whole text (the site's `render`). */
function render(template: string | undefined, value: string | undefined) {
  if (value === undefined) return undefined;
  return template ? template.replace("%s", value) : value;
}

/** The values the page's top-level SEO fields inherit, by field name. Only the fields the block gives. */
export function inheritedSeo(global: unknown): Obj {
  if (!isObj(global)) return {};
  const g = isObj(global.props) ? global.props : global;
  const og = isObj(g.openGraphConfig) ? g.openGraphConfig : {};
  const out: Obj = {};
  const title = render(text(g.titleTemplate), text(g.title));
  const description = render(text(g.descriptionTemplate), text(g.description));
  const image = text(og.image) ?? text(g.image);
  const canonical = text(g.canonical);
  if (title) out.title = title;
  if (description) out.description = description;
  if (image) out.image = image;
  if (canonical) out.canonical = canonical;
  if (typeof g.noIndexing === "boolean") out.noIndexing = g.noIndexing;
  return out;
}

/** The title the page's head shows: its own, else the inherited one. */
export function effectiveSeoTitle(seo: unknown, inherited: Obj): string | undefined {
  return (isObj(seo) ? text(seo.title) : undefined) ?? text(inherited.title);
}
