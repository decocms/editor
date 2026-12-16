import { describe, expect, test } from "bun:test";
import {
  getArrayItemOptionSource,
  getArrayItemOptionValue,
} from "../web/studio/components/sections-editor/array-item-display";
import type { SchemaProperty } from "../web/studio/components/sections-editor/resolve-schema";

// A list of `@options` picker values shows each option's label and image in its row (studio#9010).
describe("getArrayItemOptionSource", () => {
  const picker: SchemaProperty = {
    type: "string",
    format: "dynamic-options",
    options: "site/loaders/options/products.ts",
  };

  test("a string item that is itself a picker", () => {
    expect(getArrayItemOptionSource(picker)).toEqual({
      loaderPath: "site/loaders/options/products.ts",
    });
  });

  test("the picker field named by titleBy", () => {
    expect(
      getArrayItemOptionSource({
        type: "object",
        titleBy: "product",
        properties: { product: picker, note: { type: "string" } },
      }),
    ).toEqual({
      loaderPath: "site/loaders/options/products.ts",
      key: "product",
    });
  });

  test("the only field of an object item", () => {
    expect(
      getArrayItemOptionSource({
        type: "object",
        properties: { product: picker },
      }),
    ).toEqual({
      loaderPath: "site/loaders/options/products.ts",
      key: "product",
    });
  });

  test("nothing when the label field is not a picker", () => {
    expect(
      getArrayItemOptionSource({
        type: "object",
        titleBy: "note",
        properties: { product: picker, note: { type: "string" } },
      }),
    ).toBeUndefined();
  });

  test("nothing for a mustache titleBy or several fields without titleBy", () => {
    expect(
      getArrayItemOptionSource({
        type: "object",
        titleBy: "{{product}} {{note}}",
        properties: { product: picker, note: { type: "string" } },
      }),
    ).toBeUndefined();
    expect(
      getArrayItemOptionSource({
        type: "object",
        properties: { product: picker, note: { type: "string" } },
      }),
    ).toBeUndefined();
  });

  test("nothing for a dynamic-options field without a loader", () => {
    expect(
      getArrayItemOptionSource({ type: "string", format: "dynamic-options" }),
    ).toBeUndefined();
    expect(getArrayItemOptionSource({ type: "string" })).toBeUndefined();
    expect(getArrayItemOptionSource(undefined)).toBeUndefined();
  });
});

describe("getArrayItemOptionValue", () => {
  const loaderPath = "site/loaders/options/products.ts";

  test("reads the item itself", () => {
    expect(getArrayItemOptionValue("123", { loaderPath })).toBe("123");
    expect(getArrayItemOptionValue(123, { loaderPath })).toBe("123");
  });

  test("reads the field of an object item", () => {
    expect(
      getArrayItemOptionValue(
        { product: "123" },
        { loaderPath, key: "product" },
      ),
    ).toBe("123");
  });

  test("nothing for empty or missing values", () => {
    expect(getArrayItemOptionValue("  ", { loaderPath })).toBeUndefined();
    expect(getArrayItemOptionValue(null, { loaderPath })).toBeUndefined();
    expect(
      getArrayItemOptionValue({}, { loaderPath, key: "product" }),
    ).toBeUndefined();
    expect(
      getArrayItemOptionValue("123", { loaderPath, key: "product" }),
    ).toBeUndefined();
    expect(
      getArrayItemOptionValue(["123"], { loaderPath, key: "product" }),
    ).toBeUndefined();
  });
});
