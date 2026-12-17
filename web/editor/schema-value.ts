// Does a value fit a field's form schema (`SchemaProperty`, the dialect of resolve-schema)? For values that the form did
// not make, such as a site widget's `change`. The check is structural: JSON only, `type`, `enum`, the required keys of an
// object, its known properties, array items and the branches of an inline union. `null` passes at any place, because
// the dialect drops `| null`. A type that the form cannot check here (a block-ref, `anyOf`) takes any JSON value.
//
// Two rules keep such a value data, never a way to run or embed blocks (`__resolveType` makes the runtime resolve an
// object as a block: call a loader with those props, or pull in a saved block):
// - an object whose schema lists its properties takes no other key, unless the field's current value has that key there;
// - no object may carry `__resolveType` unless the same object (same JSON) is already in the field's current value.
import type { SchemaProperty } from "@/components/sections-editor/resolve-schema";

/** Deeper values are refused: a widget's value is a field, not a document. */
const MAX_DEPTH = 64;

const isPlainObject = (v: unknown): v is Record<string, unknown> => {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const proto: unknown = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};

const same = (a: unknown, b: unknown): boolean => a === b || (typeof a === "object" && a !== null && JSON.stringify(a) === JSON.stringify(b));

const RESOLVE_TYPE = "__resolveType";

/** JSON with sorted object keys: equal values give equal strings. `undefined` (no value) has its own string. */
export function stableJson(value: unknown): string {
  if (value === undefined) return "undefined";
  return JSON.stringify(value, (_key, v: unknown) => (isPlainObject(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v));
}

/**
 * The first problem of `value` against `schema` (`path: what`), or null when it fits. `current` is the field's value
 * now: a key that the schema does not list, or a block (`__resolveType`), passes only when `current` already has it.
 */
export function schemaValueProblem(schema: SchemaProperty | undefined, value: unknown, current?: unknown): string | null {
  return problemAt(schema, value, "value", 0, current) ?? blockProblem(value, blocksOf(current), "value", 0);
}

/** The blocks (objects with `__resolveType`) in a value, as `stableJson`. */
function blocksOf(value: unknown, found = new Set<string>(), depth = 0): Set<string> {
  if (depth > MAX_DEPTH) return found;
  if (Array.isArray(value)) for (const item of value) blocksOf(item, found, depth + 1);
  else if (isPlainObject(value)) {
    if (Object.hasOwn(value, RESOLVE_TYPE)) found.add(stableJson(value));
    for (const child of Object.values(value)) blocksOf(child, found, depth + 1);
  }
  return found;
}

/** A block in `value` that is not one of `allowed` (the blocks the field already has). */
function blockProblem(value: unknown, allowed: Set<string>, path: string, depth: number): string | null {
  if (depth > MAX_DEPTH) return null;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const problem = blockProblem(value[i], allowed, `${path}[${i}]`, depth + 1);
      if (problem) return problem;
    }
    return null;
  }
  if (!isPlainObject(value)) return null;
  if (Object.hasOwn(value, RESOLVE_TYPE)) {
    // The same block as before, kept as it was: nothing inside it changed.
    if (allowed.has(stableJson(value))) return null;
    return `${path}: a block reference (${RESOLVE_TYPE}) that the field does not have`;
  }
  for (const [key, child] of Object.entries(value)) {
    const problem = blockProblem(child, allowed, `${path}.${key}`, depth + 1);
    if (problem) return problem;
  }
  return null;
}

const childOf = (current: unknown, key: string | number): unknown => {
  if (typeof key === "number") return Array.isArray(current) ? current[key] : undefined;
  return isPlainObject(current) && Object.hasOwn(current, key) ? current[key] : undefined;
};

function problemAt(schema: SchemaProperty | undefined, value: unknown, path: string, depth: number, current?: unknown): string | null {
  if (depth > MAX_DEPTH) return `${path}: nested deeper than ${MAX_DEPTH} levels`;
  if (value === undefined) return `${path}: no value`;
  if (value === null) return null;
  const kind = typeof value;
  if (kind === "number" && !Number.isFinite(value)) return `${path}: not a finite number`;
  if (kind !== "string" && kind !== "number" && kind !== "boolean" && !Array.isArray(value) && !isPlainObject(value)) return `${path}: not JSON`;

  if (schema?.enum && schema.enum.length > 0 && !schema.enum.some((option) => same(option, value))) return `${path}: not one of the options`;

  switch (schema?.type) {
    case "string":
      return kind === "string" ? null : `${path}: not a string`;
    case "number":
      return kind === "number" ? null : `${path}: not a number`;
    case "integer":
      return Number.isInteger(value) ? null : `${path}: not an integer`;
    case "boolean":
      return kind === "boolean" ? null : `${path}: not a boolean`;
    case "array":
      return Array.isArray(value) ? itemsProblem(schema.items, value, path, depth, current) : `${path}: not a list`;
    case "object":
      return isPlainObject(value) ? objectProblem(schema, value, path, depth, current) : `${path}: not an object`;
    case "inline-union": {
      if (!isPlainObject(value)) return `${path}: not an object`;
      const branches = schema.inlineUnionBranches ?? [];
      if (branches.length === 0) return objectProblem(undefined, value, path, depth, current);
      const fits = branches.some((b) => {
        const discriminators = b.discriminators ?? {};
        if (!Object.entries(discriminators).every(([k, v]) => value[k] === v)) return false;
        // A branch's schema may not list its discriminator keys: they are its fields too.
        const schema = b.schema?.properties ? { ...b.schema, properties: { ...Object.fromEntries(Object.entries(discriminators).map(([k, v]): [string, SchemaProperty] => [k, { type: typeof v, enum: [v] }])), ...b.schema.properties } } : b.schema;
        return !(schema ? problemAt(schema, value, path, depth, current) : objectProblem(undefined, value, path, depth, current));
      });
      return fits ? null : `${path}: fits no option of the union`;
    }
    default:
      // No type that this check knows: JSON only.
      if (Array.isArray(value)) return itemsProblem(undefined, value, path, depth, current);
      if (isPlainObject(value)) return objectProblem(undefined, value, path, depth, current);
      return null;
  }
}

function itemsProblem(items: SchemaProperty | undefined, value: unknown[], path: string, depth: number, current: unknown): string | null {
  for (let i = 0; i < value.length; i++) {
    const problem = problemAt(items, value[i], `${path}[${i}]`, depth + 1, childOf(current, i));
    if (problem) return problem;
  }
  return null;
}

function objectProblem(schema: SchemaProperty | undefined, value: Record<string, unknown>, path: string, depth: number, current: unknown): string | null {
  for (const key of schema?.required ?? []) if (value[key] === undefined) return `${path}.${key}: required`;
  const known = schema?.properties && Object.keys(schema.properties).length > 0 ? schema.properties : null;
  for (const [key, child] of Object.entries(value)) {
    // An absent optional key: JSON has no `undefined`, so it is dropped on save.
    if (child === undefined) continue;
    // `__resolveType` is checked as a whole block (blockProblem), not as a field.
    if (known && key !== RESOLVE_TYPE && !Object.hasOwn(known, key) && childOf(current, key) === undefined) return `${path}.${key}: not a field of this type`;
    const problem = problemAt(known && Object.hasOwn(known, key) ? known[key] : undefined, child, `${path}.${key}`, depth + 1, childOf(current, key));
    if (problem) return problem;
  }
  return null;
}
