// What the form of a page's section edits, and how an edit is written back: the panel's section form (content.tsx) and
// the edit inside the preview (preview-edit.tsx) both write through here, so an edit made in either place lands where
// the other reads it.
import type { ParsedSection } from "@/components/sections-editor/parse-sections";
import {
  isLazyWrapper,
  unwrapLazy,
  wrapLazy,
} from "@/components/sections-editor/lazy-value";
import {
  resolveSchema,
  type LiveMeta,
  type SchemaProperty,
} from "@/components/sections-editor/resolve-schema";
import { isLazyResolveType } from "@/components/sections-editor/section-lazy";
import { updateMultivariateSectionVariantValue } from "@/components/sections-editor/section-variants";
import type { RawSection } from "@/components/sections-editor/section-types";
import { savedBlockKey } from "@/components/sections-editor/unwrap-section";
import {
  isVariantsBlockType,
  readVariantValue,
} from "@/components/sections-editor/variant-shape";
import type { EditTarget } from "./preview-edit-protocol";
import {
  sectionMultivariate,
  selectedSectionVariant,
  withPageSectionsAt,
  withSectionMultivariate,
  type VariantSel,
} from "./variants";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** A section's form: a saved block of its own (a global section, also inside a variant), or a value inside the page, and
 * the page's section that an edit of it makes (null: it cannot be written back). */
export type SectionForm =
  | { kind: "saved"; key: string }
  | { kind: "inline"; value: Obj; toRaw(next: Obj): RawSection | null };

/** The form of section `r` (parsed as `p`), at section variant `sv` when it has variants. */
export function sectionFormOf(
  r: RawSection,
  p: ParsedSection,
  sv: number,
  decofile: Obj,
): SectionForm {
  const shared = savedBlockKey(r, p);
  if (shared) return { kind: "saved", key: shared };
  const mv = sectionMultivariate(r, p);
  if (mv) {
    // The picked variant's section; a Lazy render wrapper inside it is written back by Studio's helper.
    const value = readVariantValue(mv.variants[sv]);
    const v = isObj(value) ? value : {};
    const lazyRender =
      typeof v.__resolveType === "string" &&
      isLazyResolveType(v.__resolveType) &&
      isObj(v.section);
    const inner = (lazyRender ? v.section : v) as Obj;
    const rt = inner.__resolveType;
    if (typeof rt === "string" && !rt.includes("/") && rt in decofile)
      return { kind: "saved", key: rt };
    return {
      kind: "inline",
      value: inner,
      toRaw: (next) =>
        withSectionMultivariate(
          r,
          p,
          updateMultivariateSectionVariantValue(mv, sv, next),
        ),
    };
  }
  const lazy = isLazyWrapper(r);
  return {
    kind: "inline",
    value: (lazy ? unwrapLazy(r) : r) as Obj,
    toRaw: (next) => (lazy ? wrapLazy(next) : next) as RawSection,
  };
}

/** The page's body with section `i` of page variant `pv` (whose sections are `raw`) replaced by `next`. */
export function withSectionAt(
  body: Obj,
  pv: number,
  raw: RawSection[],
  i: number,
  next: RawSection,
): Obj {
  return {
    ...body,
    sections: withPageSectionsAt(
      body.sections,
      pv,
      raw.map((s, j) => (j === i ? next : s)),
    ),
  };
}

export interface PreviewEditInput {
  draft: string | null;
  page: string;
  /** The page's body, its page variant and that variant's sections (raw and parsed). */
  body: Obj;
  pv: number;
  raw: RawSection[];
  parsed: ParsedSection[];
  /** The selected section. */
  index: number;
  variants: VariantSel;
  decofile: Obj;
  meta: LiveMeta;
  /** The loaded blocks of the draft (a saved section's body). */
  blocks: Record<string, { body: unknown } | undefined>;
  /** The store's edit: the same autosave and conflict handling as the panel's forms. */
  edit(name: string, body: unknown): void;
  /** The store's draft when a change comes: a change of the edit of another draft is not written into this one. */
  draftNow?(): string | null;
  log?(message: string): void;
}

/**
 * What the page's edit gets for the selected section: its module, its props and how a change is written (the panel's
 * form of the section, `sectionFormOf`). `{ load }`: the section is a saved block that is not loaded yet. Null: nothing
 * the page can edit (a hidden section, a section with no schema, a variants block in a hidden section).
 *
 * The section index is the page's (variant's) sections index, as the wireframe aligns them. The props are, by shape:
 * a section, its own props; a `lazy` block, the section in its `value`; a section with variants, the picked variant's
 * section; a saved block (also inside a variant), that block's body, written to the block itself. A Lazy render wrapper
 * (`website/sections/Rendering/Lazy.tsx`) at any of these places gives the section in its `section`.
 */
export function previewEditOf(
  x: PreviewEditInput,
): EditTarget | { load: string } | null {
  const i = x.index;
  const r = x.raw[i];
  const p = x.parsed[i];
  // A hidden section does not render: the page has nothing to edit.
  if (!r || !p || p.isHidden) return null;
  const mv = sectionMultivariate(r, p);
  const sv = mv ? selectedSectionVariant(x.variants, x.page, x.pv, i, mv) : 0;
  const form = sectionFormOf(r, p, sv, x.decofile);
  const log =
    x.log ?? ((message: string) => console.warn(`[preview edit] ${message}`));
  let value: Obj;
  let write: (next: Obj) => void;
  if (form.kind === "saved") {
    const body = x.blocks[form.key]?.body;
    if (!isObj(body)) return { load: form.key };
    value = body;
    write = (next) => x.edit(form.key, next);
  } else {
    value = form.value;
    write = (next) => {
      const out = form.toRaw(next);
      if (!out)
        return log("change dropped: the section cannot be written back");
      x.edit(x.page, withSectionAt(x.body, x.pv, x.raw, i, out));
    };
  }
  if (
    typeof value.__resolveType === "string" &&
    isLazyResolveType(value.__resolveType) &&
    isObj(value.section)
  ) {
    const wrapper = value;
    const outer = write;
    value = wrapper.section as Obj;
    write = (next) => outer({ ...wrapper, section: next });
  }
  const rt = value.__resolveType;
  // Only a section module: not a saved block's name, a variants block or a wrapper. A v8 module key is short
  // (`journal-cards`), so a saved block is told apart by being in the decofile, not by the shape of the name.
  if (
    typeof rt !== "string" ||
    !rt ||
    isLazyResolveType(rt) ||
    isVariantsBlockType(rt, true) ||
    Object.hasOwn(x.decofile ?? {}, rt)
  )
    return null;
  const resolved = resolveSchema(rt, x.meta);
  if (!resolved) return null;
  // The page edits the props without `__resolveType` (the editor keeps it on write), so the check must not ask for
  // it: a v8 section's schema lists it as a required property.
  const { __resolveType: _rtSchema, ...propsSchema } = resolved.properties ?? {};
  const schema: SchemaProperty = {
    ...resolved,
    ...(resolved.properties ? { properties: propsSchema } : {}),
    ...(resolved.required ? { required: resolved.required.filter((k) => k !== "__resolveType") } : {}),
  };
  const { __resolveType: _rt, ...props } = value;
  const block = form.kind === "saved" ? form.key : x.page;
  return {
    id: [x.draft ?? "", x.page, x.pv, i, sv, block, rt].join("\u0000"),
    scope: [x.draft ?? "", x.page].join("\u0000"),
    sectionIndex: i,
    manifestKey: rt,
    props,
    schema,
    apply: (next) => {
      if (x.draftNow && x.draftNow() !== x.draft)
        return log("change dropped: the draft changed");
      write({ __resolveType: rt, ...next });
    },
  };
}
