// The check of a value that the form did not make (a site widget's change) against the field's form schema.
import { describe, expect, test } from "bun:test";
import type { SchemaProperty } from "../web/studio/components/sections-editor/resolve-schema";
import { schemaValueProblem } from "../web/editor/schema-value";

const pins: SchemaProperty = {
  type: "array",
  items: {
    type: "object",
    required: ["x", "y"],
    properties: { x: { type: "number" }, y: { type: "number" }, product: { type: "string" }, size: { type: "string", enum: ["s", "m"] } },
  },
};
const banner: SchemaProperty = { type: "object", required: ["image"], properties: { image: { type: "string", format: "image-uri" }, pins } };

describe("schemaValueProblem", () => {
  test("a value that fits has no problem", () => {
    expect(schemaValueProblem(banner, { image: "/a.png", pins: [{ x: 1, y: 2.5, product: "p", size: "m" }] })).toBeNull();
    expect(schemaValueProblem(pins, [])).toBeNull();
  });
  test("a key that the schema does not list passes only when the field already has it there", () => {
    expect(schemaValueProblem(banner, { image: "/a.png", pins: [], note: "x" })).toBe("value.note: not a field of this type");
    expect(schemaValueProblem(banner, { image: "/a.png", pins: [{ x: 1, y: 2, z: 3 }] })).toBe("value.pins[0].z: not a field of this type");
    expect(schemaValueProblem(banner, { image: "/a.png", pins: [], note: "y" }, { image: "/b.png", note: "x" })).toBeNull();
    expect(schemaValueProblem(banner, { image: "/a.png", pins: [{ x: 1, y: 2, z: 4 }] }, { pins: [{ x: 0, y: 0, z: 3 }] })).toBeNull();
    // An object whose schema lists no properties (a map, a depth-capped type) takes any key.
    expect(schemaValueProblem({ type: "object" }, { anything: 1 })).toBeNull();
  });
  test("a block (__resolveType) passes only when the same block is in the field's value", () => {
    const loader = { __resolveType: "site/loaders/x.ts", id: 1 };
    expect(schemaValueProblem({ type: "block-ref" }, loader)).toBe("value: a block reference (__resolveType) that the field does not have");
    expect(schemaValueProblem({ type: "block-ref" }, loader, loader)).toBeNull();
    expect(schemaValueProblem({ type: "block-ref" }, { ...loader, id: 2 }, loader)).toBe("value: a block reference (__resolveType) that the field does not have");
    expect(schemaValueProblem(banner, { image: "/a.png", pins: [], __resolveType: "Header" })).toBe("value: a block reference (__resolveType) that the field does not have");
    expect(schemaValueProblem(banner, { image: "/a.png", pins: [{ x: 1, y: 2, __resolveType: "site/loaders/x.ts" }] })).toBe("value.pins[0]: a block reference (__resolveType) that the field does not have");
    expect(schemaValueProblem(undefined, { a: [{ b: { __resolveType: "x" } }] })).toBe("value.a[0].b: a block reference (__resolveType) that the field does not have");
    // The field's own block, moved inside the value, stays.
    expect(schemaValueProblem(undefined, { b: [loader] }, { a: loader })).toBeNull();
  });
  test("types", () => {
    expect(schemaValueProblem({ type: "string" }, 1)).toBe("value: not a string");
    expect(schemaValueProblem({ type: "number" }, "1")).toBe("value: not a number");
    expect(schemaValueProblem({ type: "integer" }, 1.5)).toBe("value: not an integer");
    expect(schemaValueProblem({ type: "integer" }, 2)).toBeNull();
    expect(schemaValueProblem({ type: "boolean" }, "true")).toBe("value: not a boolean");
    expect(schemaValueProblem(pins, { 0: {} })).toBe("value: not a list");
    expect(schemaValueProblem(banner, [])).toBe("value: not an object");
  });
  test("required keys, array items and nested properties, with the path of the first problem", () => {
    expect(schemaValueProblem(banner, { pins: [] })).toBe("value.image: required");
    expect(schemaValueProblem(banner, { image: "/a.png", pins: [{ x: 1 }] })).toBe("value.pins[0].y: required");
    expect(schemaValueProblem(banner, { image: "/a.png", pins: [{ x: 1, y: 2 }, { x: "1", y: 2 }] })).toBe("value.pins[1].x: not a number");
  });
  test("enum", () => {
    expect(schemaValueProblem(pins, [{ x: 1, y: 1, size: "xl" }])).toBe("value[0].size: not one of the options");
    expect(schemaValueProblem({ type: "object", enum: [{ a: 1 }] }, { a: 1 })).toBeNull();
  });
  test("null passes (the dialect drops `| null`); no value does not", () => {
    expect(schemaValueProblem(banner, null)).toBeNull();
    expect(schemaValueProblem(banner, { image: "/a.png", pins: null })).toBeNull();
    expect(schemaValueProblem(banner, undefined)).toBe("value: no value");
    expect(schemaValueProblem(pins, [undefined])).toBe("value[0]: no value");
    expect(schemaValueProblem(banner, { image: "/a.png", pins: undefined })).toBeNull();
  });
  test("only JSON: no NaN, Infinity, dates, maps or class instances, also under a type it cannot check", () => {
    expect(schemaValueProblem({ type: "number" }, Number.NaN)).toBe("value: not a finite number");
    expect(schemaValueProblem({ type: "number" }, Infinity)).toBe("value: not a finite number");
    expect(schemaValueProblem({ type: "block-ref" }, { at: new Date(0) })).toBe("value.at: not JSON");
    expect(schemaValueProblem({ type: "object" }, new Map())).toBe("value: not JSON");
    expect(schemaValueProblem(undefined, [1, { a: 2n }])).toBe("value[1].a: not JSON");
  });
  test("an inline union: some branch fits, with its discriminators", () => {
    const union: SchemaProperty = {
      type: "inline-union",
      inlineUnionBranches: [
        { title: "Point", discriminators: { kind: "point" }, schema: { type: "object", required: ["x"], properties: { x: { type: "number" } } } },
        { title: "Text", discriminators: { kind: "text" }, schema: { type: "object", required: ["text"], properties: { text: { type: "string" } } } },
      ],
    };
    expect(schemaValueProblem(union, { kind: "text", text: "hi" })).toBeNull();
    expect(schemaValueProblem(union, { kind: "text", x: 1 })).toBe("value: fits no option of the union");
    expect(schemaValueProblem(union, "text")).toBe("value: not an object");
  });
  test("too deep a value is refused, not a stack overflow", () => {
    let deep: unknown = 1;
    for (let i = 0; i < 100_000; i++) deep = [deep];
    expect(schemaValueProblem(undefined, deep)).toContain("nested deeper than 64 levels");
  });
});
