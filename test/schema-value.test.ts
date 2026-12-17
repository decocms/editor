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
  test("a value that fits has no problem; extra keys are kept", () => {
    expect(schemaValueProblem(banner, { image: "/a.png", pins: [{ x: 1, y: 2.5, product: "p", size: "m" }], note: "x" })).toBeNull();
    expect(schemaValueProblem(pins, [])).toBeNull();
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
    expect(schemaValueProblem({ type: "block-ref" }, { __resolveType: "site/loaders/x.ts" })).toBeNull();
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
