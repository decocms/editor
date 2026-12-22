import { isIndexStub } from "@/cms/block-body";
import { isV8Schema } from "@decocms/shared/blocks-major";
import { arrayItemDisplayValue } from "./array-item-hidden";
import { cachedResolveSchema } from "./fields/resolved-schema-cache";
import { isSavedBlockResolveType } from "./block-type-utils";
import {
  demandsRequiredChildren,
  isEmptyFieldValue,
} from "./fields/required-field-context";
import { isLazyWrapper } from "./lazy-value";
import type { LiveMeta, SchemaProperty } from "./resolve-schema";
import type { ParsedSection } from "./parse-sections";
import { isLazyResolveType } from "./section-lazy";
import { isNeverMatcherResolveType, type RawSection } from "./section-types";
import { isVariantsBlockType, variantValueOn } from "./variant-shape";

/** Internal deco props the form never renders — see schema-form's HIDDEN_PROPS. */
const HIDDEN_PROPS = new Set(["__resolveType", "@type"]);

/**
 * The value to validate for an array item: a hidden item unwrapped to its inner
 * value (the form does the same via `arrayItemDisplayValue`). Returns
 * `SKIP_ARRAY_ITEM` for anything still carrying a `__resolveType` — a
 * block/multivariate wrapper whose shape can't be checked against the plain
 * item schema and would otherwise read as an empty required prop.
 */
const SKIP_ARRAY_ITEM = Symbol("skip-array-item");
function arrayItemValueToValidate(
  item: unknown,
): unknown | typeof SKIP_ARRAY_ITEM {
  const display = arrayItemDisplayValue(item);
  if (
    display != null &&
    typeof display === "object" &&
    !Array.isArray(display) &&
    typeof (display as Record<string, unknown>).__resolveType === "string"
  ) {
    return SKIP_ARRAY_ITEM;
  }
  return display;
}

/** Matches schema-form's structural descent cap; a section tree is far shallower. */
const MAX_DEPTH = 32;

/**
 * Whether an object's config is missing a required prop the open form would
 * flag as empty. Mirrors schema-form's per-object
 * `required && isEmptyFieldValue(value[key])` rule (skipping hidden props),
 * recursing through nested plain-object properties and plain-object array items
 * — the same places the form renders a required marker. Block-ref/section
 * arrays (whose items are wrappers, not plain objects) are skipped via the
 * `items.properties` guard, so their null-hole `required` guard never counts.
 * An optional object that is blank is skipped too (`demandsRequiredChildren`).
 */
export function hasMissingRequiredField(
  schema: SchemaProperty | null | undefined,
  value: unknown,
  depth = 0,
): boolean {
  if (!schema?.properties || depth > MAX_DEPTH) return false;
  const properties = schema.properties;
  const obj =
    value != null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  for (const key of schema.required ?? []) {
    if (HIDDEN_PROPS.has(key) || properties[key]?.hidden === true) continue;
    if (isEmptyFieldValue(obj[key])) return true;
  }
  for (const [key, childSchema] of Object.entries(properties)) {
    const childValue = obj[key];
    if (childValue == null) continue;
    if (
      childSchema.properties &&
      typeof childValue === "object" &&
      !Array.isArray(childValue) &&
      demandsRequiredChildren(
        schema.required?.includes(key) ?? false,
        childValue,
      ) &&
      hasMissingRequiredField(childSchema, childValue, depth + 1)
    ) {
      return true;
    }
    if (
      childSchema.items?.properties &&
      Array.isArray(childValue) &&
      childValue.some((item) => {
        const itemValue = arrayItemValueToValidate(item);
        return (
          itemValue !== SKIP_ARRAY_ITEM &&
          hasMissingRequiredField(childSchema.items, itemValue, depth + 1)
        );
      })
    ) {
      return true;
    }
  }
  return false;
}

/** What a section row holds in the end, or the saved block to load to know it. */
type RowEnd =
  | { data: Record<string, unknown>; resolveType: string }
  | { unloaded: string };

/**
 * Follow a row to its real section: past lazy wrappers, the hidden wrapper and
 * saved blocks, a saved block that points to another one included. A
 * reference's own values go over the saved ones, as the runtime does
 * (`{ ...saved, ...arguments }`). `null` for a row with variants.
 */
function followRow(
  raw: RawSection,
  decofile: Record<string, unknown>,
  meta: LiveMeta,
): RowEnd | null {
  const v8 = isV8Schema(meta);
  let value: unknown = raw;
  for (let step = 0; step < MAX_DEPTH; step++) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const data = value as Record<string, unknown>;
    const rt = data.__resolveType;
    if (typeof rt !== "string" || !rt) return null;
    if (isLazyResolveType(rt)) value = data.section;
    else if (v8 && isLazyWrapper(data)) value = data.value;
    else if (isVariantsBlockType(rt, v8)) {
      const variants = Array.isArray(data.variants) ? data.variants : [];
      const hidden =
        variants.length === 1 &&
        isNeverMatcherResolveType(variants[0]?.rule?.__resolveType, v8);
      if (!hidden) return null;
      value = variantValueOn(variants[0], v8);
    } else if (
      isSavedBlockResolveType(rt, meta) &&
      Object.hasOwn(decofile, rt)
    ) {
      const saved = decofile[rt] as Record<string, unknown> | null;
      if (isIndexStub(saved)) return { unloaded: rt };
      value = { ...saved, ...data, __resolveType: saved?.__resolveType };
    } else return { data, resolveType: rt };
  }
  return null;
}

/** Whether a value of this schema can have what {@link hasMissingRequiredField} looks for. */
function canMissRequiredField(
  schema: SchemaProperty | null | undefined,
  seen = new Set<SchemaProperty>(),
): boolean {
  if (!schema?.properties || seen.has(schema)) return false;
  seen.add(schema);
  const { properties, required = [] } = schema;
  return (
    required.some(
      (key) => !HIDDEN_PROPS.has(key) && properties[key]?.hidden !== true,
    ) ||
    Object.values(properties).some(
      (child) =>
        canMissRequiredField(child, seen) ||
        canMissRequiredField(child.items, seen),
    )
  );
}

/** Whether a saved block of this type (from the index) can make its row warn. */
function typeCanWarn(
  type: unknown,
  decofile: Record<string, unknown>,
  meta: LiveMeta,
): boolean {
  const v8 = isV8Schema(meta);
  let rt = type;
  for (let step = 0; step < MAX_DEPTH; step++) {
    if (typeof rt !== "string" || isVariantsBlockType(rt, v8)) return false;
    // What a lazy wrapper holds is only in the body.
    if (isLazyResolveType(rt) || (v8 && rt === "lazy")) return true;
    if (!isSavedBlockResolveType(rt, meta) || !Object.hasOwn(decofile, rt)) {
      return canMissRequiredField(cachedResolveSchema(rt, meta));
    }
    rt = (decofile[rt] as Record<string, unknown> | null)?.__resolveType;
  }
  return false;
}

/**
 * The saved block to load for a row's warning: the index stub in its way.
 * `null` when the row needs nothing more, or can't warn whatever the body is
 * (a row with variants, a type with no required field).
 */
export function unloadedSectionBlock(
  raw: RawSection,
  decofile: Record<string, unknown>,
  meta: LiveMeta,
): string | null {
  try {
    const end = followRow(raw, decofile, meta);
    if (!end || !("unloaded" in end)) return null;
    const stub = decofile[end.unloaded] as Record<string, unknown>;
    return typeCanWarn(stub.__resolveType, decofile, meta)
      ? end.unloaded
      : null;
  } catch {
    return null;
  }
}

/**
 * Whether a section row's real section (see {@link followRow}) has an empty
 * required prop. `false` for multivariate rows, a row whose saved block isn't
 * loaded (its fields are unknown, not empty) and anything that fails to
 * resolve — the dot is an accelerator, never a blocker.
 */
export function sectionHasMissingRequiredField(
  raw: RawSection | undefined,
  parsed: ParsedSection | undefined,
  decofile: Record<string, unknown>,
  meta: LiveMeta | null | undefined,
): boolean {
  if (!raw || !parsed || !meta) return false;
  try {
    const end = followRow(raw, decofile, meta);
    if (!end || "unloaded" in end) return false;
    const schema = cachedResolveSchema(end.resolveType, meta);
    return hasMissingRequiredField(schema, end.data);
  } catch {
    return false;
  }
}
