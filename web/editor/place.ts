// A place in the editor, as the query of its address: what a person looks at, so that a colleague who opens the link
// sees the same thing.
//
//   /<org>/<site>/editor?block=<page>&section=<index>-<type>.<mark>&variant=<n>&path=<path>&view=mobile&draft=<name>
//   /<org>/<site>/content?block=<page or saved block>&section=…&field=<path>&draft=<name>
//
// It says what is open, never how the screen is arranged, and never a value, a search or a dialog. `draft` is the draft's
// NAME: its slug and its preview address let anyone read it with no login, so they are never here. A value that is not
// understood is left out; it never stops the page. The older links (`?block&section=<index>&field`) are the same format.
import { canonicalBlockJson } from "@decocms/shared/decofile";
import { isLazyResolveType } from "@/components/sections-editor/section-lazy";
import { isMultivariateResolveType, readVariantValue } from "@/components/sections-editor/variant-shape";
import { DRAFT_NAME } from "../../src/cms/names";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/** A section of a page: where it was (from 0), its type, and a mark of its content. The last two find it again after it moved. */
export interface SectionRef {
  index: number;
  type?: string;
  mark?: string;
}

export interface Place {
  /** A page or a saved block. */
  block?: string;
  section?: SectionRef;
  /** The path of a field, as the form writes it (`slides.2.label`). Only in a link that a person copies. */
  field?: string;
  /** The page's variant, from 0. Left out for the first one. */
  variant?: number;
  /** The address that the preview shows, when it is not the page's own (a product, for `/:slug/p`). */
  path?: string;
  mobile?: boolean;
  /** The name of the draft. */
  draft?: string;
}

const BLOCK_MAX = 255;
const FIELD_MAX = 300;
const PATH_MAX = 500;
/** The sign-in keeps the address in a cookie, which holds about 4 KB. */
const QUERY_MAX = 1_500;

/** Characters that no name or path has: controls. */
const CONTROL = /[\u0000-\u001f\u007f]/; // oxlint-disable-line no-control-regex
const text = (v: string | null, max: number): string | undefined => (v && v.length <= max && !CONTROL.test(v) ? v : undefined);

/** A path of the site without its query and hash (they can hold a person's data), or undefined for anything else:
 * another site's address (`//host`, `/\host`), a scheme, a value that is too long. */
export function sitePath(v: string | null | undefined): string | undefined {
  if (!v || v.length > PATH_MAX * 4 || CONTROL.test(v) || v.includes("\\") || !v.startsWith("/")) return undefined;
  const base = "https://site.invalid";
  let url: URL;
  try {
    url = new URL(v, base);
  } catch {
    return undefined;
  }
  return url.origin === base && !url.pathname.startsWith("//") && url.pathname.length <= PATH_MAX ? url.pathname : undefined;
}

const SECTION = /^(\d{1,4})(?:-([a-z0-9-]{1,60})(?:\.([a-z0-9]{1,8}))?)?$/;

/** The place in an address's query. */
export function parsePlace(search: string): Place {
  const q = new URLSearchParams(search);
  const place: Place = {};
  const block = text(q.get("block"), BLOCK_MAX);
  if (block?.trim()) place.block = block;
  const s = SECTION.exec(q.get("section") ?? "");
  // A section, a field and a variant are of a block.
  if (block && s) place.section = { index: Number(s[1]), ...(s[2] ? { type: s[2] } : {}), ...(s[3] ? { mark: s[3] } : {}) };
  const field = text(q.get("field")?.trim() ?? null, FIELD_MAX);
  if (block && field) place.field = field;
  const variant = q.get("variant");
  if (block && variant && /^\d{1,3}$/.test(variant) && Number(variant) > 0) place.variant = Number(variant);
  const path = sitePath(q.get("path"));
  if (path) place.path = path;
  if (q.get("view") === "mobile") place.mobile = true;
  const draft = q.get("draft");
  if (draft && DRAFT_NAME.test(draft)) place.draft = draft;
  return place;
}

/** The query of a place, without its `?`; always in the same order. Too long: without its field, then its path. */
export function placeQuery(place: Place): string {
  const write = (p: Place): string => {
    const q = new URLSearchParams();
    const block = text(p.block ?? null, BLOCK_MAX);
    if (block) {
      q.set("block", block);
      if (p.section) q.set("section", `${p.section.index}${p.section.type ? `-${p.section.type}${p.section.mark ? `.${p.section.mark}` : ""}` : ""}`);
      const field = text(p.field ?? null, FIELD_MAX);
      if (field) q.set("field", field);
      if (p.variant) q.set("variant", String(p.variant));
    }
    const path = sitePath(p.path);
    if (path) q.set("path", path);
    if (p.mobile) q.set("view", "mobile");
    if (p.draft && DRAFT_NAME.test(p.draft)) q.set("draft", p.draft);
    // `URLSearchParams` leaves `*`, which some apps read as the end of a link or as bold.
    return q.toString().replaceAll("*", "%2A");
  };
  for (const p of [place, { ...place, field: undefined }]) {
    const query = write(p);
    if (query.length <= QUERY_MAX) return query;
  }
  return write({ ...place, field: undefined, path: undefined });
}

/** The absolute address of a place in a tab of a site. */
export function placeUrl(origin: string, org: string, site: string, tab: string, place: Place): string {
  const q = placeQuery(place);
  return `${origin}/${encodeURIComponent(org)}/${encodeURIComponent(site)}/${tab}${q ? `?${q}` : ""}`;
}

/** The type of a section, or the key of the saved block it shows, as a short word: `site/sections/HeroBanner.tsx` is
 * `hero-banner`. A lazy wrapper and a section with variants say what is in them. */
export function sectionType(section: unknown): string {
  let at = section;
  for (let i = 0; i < 4 && isObj(at); i++) {
    const inner = isLazyResolveType(String(at.__resolveType ?? "")) ? at.section : isMultivariateResolveType(at.__resolveType) && Array.isArray(at.variants) ? readVariantValue(at.variants[0]) : null;
    if (!isObj(inner)) break;
    at = inner;
  }
  const type = isObj(at) && typeof at.__resolveType === "string" ? at.__resolveType : "";
  return type
    .replace(/^.*\/(?=[^/]+\.[jt]sx?$)/, "")
    .replace(/\.[jt]sx?$/, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 60)
    .replace(/^-+|-+$/g, "");
}

/** A short mark of a section's content (32 bits of a hash, FNV-1a): it tells two sections of one type apart while nobody
 * edits them, and the content cannot be read from it. */
function sectionMark(section: unknown): string {
  const s = canonicalBlockJson(section);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

/** How an address names the section at `index`; undefined when it is not there. */
export function sectionRef(sections: readonly unknown[], index: number): SectionRef | undefined {
  if (index < 0 || index >= sections.length) return undefined;
  const type = sectionType(sections[index]);
  return { index, ...(type ? { type, mark: sectionMark(sections[index]) } : {}) };
}

/**
 * Where the section of a link is now. "moved": it can be one of some sections, so none is taken; "gone": the page has
 * none of its type. The mark says which one it is. After an edit no section has the mark: then it is the one in
 * its place if the type is the same, else the only one of its type. `sure` is false when it can be another one: the
 * person is asked to look.
 */
export function findSection(ref: SectionRef, sections: readonly unknown[]): { index: number; sure: boolean } | "moved" | "gone" {
  if (!ref.type) return ref.index < sections.length ? { index: ref.index, sure: true } : "gone";
  const of = sections.flatMap((s, i) => (sectionType(s) === ref.type ? [i] : []));
  if (!of.length) return "gone";
  const marked = ref.mark ? of.filter((i) => sectionMark(sections[i]) === ref.mark) : [];
  if (marked.includes(ref.index)) return { index: ref.index, sure: true };
  if (marked.length) return marked.length === 1 ? { index: marked[0]!, sure: true } : "moved";
  if (of.includes(ref.index)) return { index: ref.index, sure: !ref.mark || of.length === 1 };
  return of.length === 1 ? { index: of[0]!, sure: false } : "moved";
}
