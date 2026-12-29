// Page and section variants in the Editor panel: which variant's content the panel edits, how an edit is written back
// into it, and the preview link that shows that variant. Pure; the panel (content.tsx) and the pill (variant-pill.tsx)
// use it. The shapes are Studio's (page-variants.ts, section-variants.ts): a page's `sections` can be a `multivariate`
// whose variants each hold a list of sections; a section can be a `multivariate` whose variants each hold a section.
import { tr, trn } from "@/i18n/use-t.ts";
import { isMultivariateArrayWrapper } from "@/components/sections-editor/page-variants";
import type { ParsedSection } from "@/components/sections-editor/parse-sections";
import { isLazyWrapper } from "@/components/sections-editor/lazy-value";
import { isLazyResolveType } from "@/components/sections-editor/section-lazy";
import { getMultivariateSectionObject, numberRepeatedLabels, rebuildSectionWithMultivariate } from "@/components/sections-editor/section-variants";
import type { RawSection } from "@/components/sections-editor/section-types";
import { isNeverMatcherResolveType } from "@/components/sections-editor/section-types";
import { readVariantValue, withVariantValue } from "@/components/sections-editor/variant-shape";
import { matcherFormatter } from "@/components/sections-editor/format-matcher";
import { resolveEffectiveMatcherRule, resolveVariantRuleLabel } from "@/components/sections-editor/matcher-rules";
import type { LiveMeta } from "@/components/sections-editor/resolve-schema";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/** A `multivariate` block as the panel reads it. */
export type Multivariate = { __resolveType: string; variants: Obj[] };

/** A variant @decocms/blocks shows in a draft preview whatever its rule (`__variant=<block>@<path>=<index>`). */
export type ForcedVariant = { block: string; path: string; index: number };

/** An index into a list of `n`, kept inside it (0 for an empty list). */
export function clampIndex(i: number, n: number): number {
  return n <= 0 ? 0 : Math.min(Math.max(0, Math.trunc(i) || 0), n - 1);
}

/** The page's variants block, or null when its `sections` is a plain list. */
export function pageMultivariate(sections: unknown): Multivariate | null {
  return isMultivariateArrayWrapper(sections, true) ? (sections as Multivariate) : null;
}

/** The section list the panel edits: the plain list, or the list of the page variant at `index`. */
export function pageSectionsAt(sections: unknown, index: number): RawSection[] | null {
  if (Array.isArray(sections)) return sections as RawSection[];
  const mv = pageMultivariate(sections);
  if (!mv) return null;
  const value = readVariantValue(mv.variants[clampIndex(index, mv.variants.length)]);
  return Array.isArray(value) ? (value as RawSection[]) : [];
}

/** The page's `sections` with the list of the variant at `index` (or the plain list) replaced by `next`. */
export function withPageSectionsAt(sections: unknown, index: number, next: RawSection[]): unknown {
  const mv = pageMultivariate(sections);
  if (!mv) return next;
  const at = clampIndex(index, mv.variants.length);
  return { ...mv, variants: mv.variants.map((v, j) => (j === at ? withVariantValue(mv.__resolveType, v, next) : v)) };
}

/** A section's variants block (inside a Lazy render wrapper too), or null. */
export function sectionMultivariate(raw: RawSection, parsed: ParsedSection | undefined): Multivariate | null {
  if (!parsed?.isMultivariate) return null;
  const mv = getMultivariateSectionObject(raw, parsed);
  return mv && Array.isArray(mv.variants) ? (mv as Multivariate) : null;
}

/** The section with its variants block replaced by `next`: a block, or the plain section that "Remove all" leaves. */
export function withSectionMultivariate(raw: RawSection, parsed: ParsedSection, next: unknown): RawSection | null {
  if (!isObj(next)) return null;
  return rebuildSectionWithMultivariate(raw, parsed, next);
}

/** Whether a variant can show: its rule is not `never`. */
export function variantLive(variant: unknown): boolean {
  const rule = isObj(variant) ? variant.rule : undefined;
  return !(isObj(rule) && isNeverMatcherResolveType(rule.__resolveType, true));
}

/** The row label of a section with variants in the list: its own name and how many variants it has. */
export function sectionListLabel(parsed: ParsedSection, raw: RawSection): string {
  const mv = sectionMultivariate(raw, parsed);
  if (!mv) return parsed.label;
  const n = mv.variants.length;
  return trn("variants.count", n, { name: parsed.variantOf ?? parsed.label });
}

/** Where a section's variants block sits in the page's saved JSON, as a `__variant` path walks it. */
export function sectionVariantPath(pageSections: unknown, pageVariant: number, sectionIndex: number, raw: RawSection): string {
  const mv = pageMultivariate(pageSections);
  let base = `sections.${sectionIndex}`;
  if (mv) {
    const at = clampIndex(pageVariant, mv.variants.length);
    const lazy = isLazyWrapper(mv.variants[at]?.value);
    base = `sections.variants.${at}.value${lazy ? ".value" : ""}.${sectionIndex}`;
  }
  return isLazyResolveType(typeof raw.__resolveType === "string" ? raw.__resolveType : "") ? `${base}.section` : base;
}

// The pointer's path allows none of !'()*, which encodeURIComponent leaves as they are (@decocms/blocks' encodeParam).
const encodeParam = (value: string) => encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** The preview link with `variants` forced in its draft pointer (`?__draft=<host><path>?__variant=…@<version>`), so the
 * preview shows the variants the panel edits. Any other link, or none to force, is returned as is. */
export function withForcedVariants(url: string | null, variants: readonly ForcedVariant[]): string | null {
  if (!url || variants.length === 0) return url;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  const pointer = u.searchParams.get("__draft");
  const at = pointer ? pointer.lastIndexOf("@") : -1;
  if (!pointer || at <= 0) return url;
  const location = pointer.slice(0, at);
  const params = variants.map((v) => `__variant=${encodeParam(`${v.block}@${v.path}=${v.index}`)}`).join("&");
  u.searchParams.set("__draft", `${location}${location.includes("?") ? "&" : "?"}${params}${pointer.slice(at)}`);
  return u.toString();
}

/** One variant as the pill and its menu show it: its name (the rule's, or the saved rule's), a short form of the rule
 * when that says more than the name, and whether it can show. */
export type VariantEntry = { label: string; rule: string; live: boolean };

export function variantEntries(mv: Multivariate, decofile: Obj, meta?: LiveMeta | null): VariantEntry[] {
  const fmt = matcherFormatter(true);
  const labels = numberRepeatedLabels(mv.variants.map((v, i) => resolveVariantRuleLabel(isObj(v.rule) ? v.rule : undefined, decofile, fmt, meta) || tr("variants.variant", { count: i + 1 })));
  return mv.variants.map((v, i) => {
    const label = labels[i]!;
    // A renamed variant points at a saved rule: what that rule does decides its summary and whether it can show.
    const effective = isObj(v.rule) ? resolveEffectiveMatcherRule(v.rule, decofile, meta) : undefined;
    const rule = effective ? fmt(effective) : "";
    return { label, rule: rule && !label.startsWith(rule) ? rule : "", live: variantLive({ rule: effective }) };
  });
}

/** The variant picked for each page and section in the panel (see the keys below); a missing one is the first. */
export type VariantSel = Record<string, number>;
export const pageVariantKey = (page: string) => `p\u0000${page}`;
export const sectionVariantKey = (page: string, pageVariant: number, section: number) => `s\u0000${page}\u0000${pageVariant}\u0000${section}`;

/** The page variant the panel edits: the picked one, inside the page's variants; 0 for a page without variants. */
export function selectedPageVariant(sel: VariantSel, page: string, sections: unknown): number {
  const mv = pageMultivariate(sections);
  return mv ? clampIndex(sel[pageVariantKey(page)] ?? 0, mv.variants.length) : 0;
}

/** The variant of section `i` (of page variant `pageVariant`) the panel edits. */
export function selectedSectionVariant(sel: VariantSel, page: string, pageVariant: number, i: number, mv: Multivariate): number {
  return clampIndex(sel[sectionVariantKey(page, pageVariant, i)] ?? 0, mv.variants.length);
}

/** The variants the preview of `page` forces: the page variant, the open section's and each section's picked one. */
export function forcedVariantsOf(
  page: string,
  sections: unknown,
  pageVariant: number,
  raw: RawSection[],
  parsed: ParsedSection[],
  sel: VariantSel,
  open: number | null,
): ForcedVariant[] {
  const out: ForcedVariant[] = [];
  if (pageMultivariate(sections)) out.push({ block: page, path: "sections", index: pageVariant });
  const prefix = sectionVariantKey(page, pageVariant, 0).slice(0, -1);
  const picked = new Set(Object.keys(sel).filter((k) => k.startsWith(prefix)).map((k) => Number(k.slice(prefix.length))));
  if (open !== null) picked.add(open);
  for (const i of [...picked].sort((a, b) => a - b)) {
    const r = raw[i];
    const mv = r ? sectionMultivariate(r, parsed[i]) : null;
    if (r && mv) out.push({ block: page, path: sectionVariantPath(sections, pageVariant, i, r), index: selectedSectionVariant(sel, page, pageVariant, i, mv) });
  }
  return out;
}

/**
 * The variants the preview of `page` forces while its body is still being read: its page variant (the picked one, else
 * the first) when `hinted`, that is when this browser already read this very version of the page and it had page
 * variants, or else the last body of this page read here had them (CmsClient.hasPageVariants, H-PV1). That is what forcedVariantsOf gives once the body arrives, so the preview's
 * first address is already the right one and it does not load the page a second time (H-PL4). Not hinted: none, as
 * before.
 */
export function forcedVariantsBeforeBody(page: string, hinted: boolean, sel: VariantSel): ForcedVariant[] {
  return hinted ? [{ block: page, path: "sections", index: Math.max(0, Math.trunc(sel[pageVariantKey(page)] ?? 0) || 0) }] : [];
}
