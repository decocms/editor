// Does a value fit a field's form schema (`SchemaProperty`, the dialect of resolve-schema)? For values that the form did
// not make, such as a site widget's `change`. The check is structural: JSON only, `type`, `enum`, the required keys of an
// object, its known properties, array items and the branches of an inline union. `null` passes at any place, because
// the dialect drops `| null`. A type that the form cannot check here (a block-ref, `anyOf`) takes any JSON value.
import type { SchemaProperty } from "@/components/sections-editor/resolve-schema";

/** Deeper values are refused: a widget's value is a field, not a document. */
const MAX_DEPTH = 64;

const isPlainObject = (v: unknown): v is Record<string, unknown> => {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const proto: unknown = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};

const same = (a: unknown, b: unknown): boolean => a === b || (typeof a === "object" && a !== null && JSON.stringify(a) === JSON.stringify(b));

/** The first problem of `value` against `schema` (`path: what`), or null when it fits. */
export function schemaValueProblem(schema: SchemaProperty | undefined, value: unknown): string | null {
  return problemAt(schema, value, "value", 0);
}

function problemAt(schema: SchemaProperty | undefined, value: unknown, path: string, depth: number): string | null {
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
      return Array.isArray(value) ? itemsProblem(schema.items, value, path, depth) : `${path}: not a list`;
    case "object":
      return isPlainObject(value) ? objectProblem(schema, value, path, depth) : `${path}: not an object`;
    case "inline-union": {
      if (!isPlainObject(value)) return `${path}: not an object`;
      const branches = schema.inlineUnionBranches ?? [];
      if (branches.length === 0) return objectProblem(undefined, value, path, depth);
      const fits = branches.some((b) => Object.entries(b.discriminators ?? {}).every(([k, v]) => value[k] === v) && !(b.schema ? problemAt(b.schema, value, path, depth) : objectProblem(undefined, value, path, depth)));
      return fits ? null : `${path}: fits no option of the union`;
    }
    default:
      // No type that this check knows: JSON only.
      if (Array.isArray(value)) return itemsProblem(undefined, value, path, depth);
      if (isPlainObject(value)) return objectProblem(undefined, value, path, depth);
      return null;
  }
}

function itemsProblem(items: SchemaProperty | undefined, value: unknown[], path: string, depth: number): string | null {
  for (let i = 0; i < value.length; i++) {
    const problem = problemAt(items, value[i], `${path}[${i}]`, depth + 1);
    if (problem) return problem;
  }
  return null;
}

function objectProblem(schema: SchemaProperty | undefined, value: Record<string, unknown>, path: string, depth: number): string | null {
  for (const key of schema?.required ?? []) if (value[key] === undefined) return `${path}.${key}: required`;
  for (const [key, child] of Object.entries(value)) {
    // An absent optional key: JSON has no `undefined`, so it is dropped on save.
    if (child === undefined) continue;
    const problem = problemAt(schema?.properties?.[key], child, `${path}.${key}`, depth + 1);
    if (problem) return problem;
  }
  return null;
}
