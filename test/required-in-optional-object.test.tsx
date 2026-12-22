// The required marker inside an optional object: an absent or blank group is not used, so nothing in it is missing. One
// value in it, or a required group, asks for its required fields. The rows and the open form follow the same rule.
import { createRoot, useDom } from "./dom";
import { afterEach, describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import type { Root } from "react-dom/client";
import { FormHostProvider } from "../web/editor/form-host";
import { demandsRequiredChildren, isBlankValue } from "../web/studio/components/sections-editor/fields/required-field-context";
import type { SchemaProperty } from "../web/studio/components/sections-editor/resolve-schema";
import { SchemaForm } from "../web/studio/components/sections-editor/schema-form";
import { hasMissingRequiredField } from "../web/studio/components/sections-editor/section-required-status";

useDom();

const text: SchemaProperty = { type: "string" };
const banner: SchemaProperty = {
  type: "object",
  title: "Banner",
  required: ["image"],
  properties: {
    image: { ...text, title: "Image" },
    alt: { ...text, title: "Alt" },
    wide: { type: "boolean", title: "Wide" },
    size: { type: "object", title: "Size", required: ["width"], properties: { width: { type: "number", title: "Width" } } },
  },
};
/** A menu entry: `label` is required, `banner` is not. */
const optional: SchemaProperty = { type: "object", required: ["label"], properties: { label: { ...text, title: "Label" }, banner } };
const required: SchemaProperty = { ...optional, required: ["label", "banner"] };

/** [case, the `banner` value, whether an optional one asks for its image]. */
const CASES: Array<[string, unknown, boolean]> = [
  ["absent", undefined, false],
  ["null", null, false],
  ["no keys", {}, false],
  ["every text empty", { image: "", alt: " " }, false],
  ["nested, all empty", { image: "", size: { width: null } }, false],
  ["one real value", { image: "", alt: "Summer sale" }, true],
  ["false is a value", { image: "", wide: false }, true],
  ["0 is a value, at any depth", { image: "", size: { width: 0 } }, true],
];

describe("the rule", () => {
  test("blank: nothing that a person filled in", () => {
    for (const v of [undefined, null, "", " \n", [], {}, { a: "" }, { a: { b: [], c: null } }]) expect(isBlankValue(v)).toBe(true);
    for (const v of [0, false, "x", [""], { a: 0 }, { a: { b: false } }, { __resolveType: "Shared banner" }]) expect(isBlankValue(v)).toBe(false);
  });
  test("a required object always asks", () => {
    expect(demandsRequiredChildren(true, undefined)).toBe(true);
    expect(demandsRequiredChildren(false, undefined)).toBe(false);
  });
});

describe("the rows of a list and the sections list", () => {
  for (const [name, value, asks] of CASES) {
    test(`optional object, ${name}`, () => expect(hasMissingRequiredField(optional, { label: "Shoes", banner: value })).toBe(asks));
    test(`required object, ${name}`, () => expect(hasMissingRequiredField(required, { label: "Shoes", banner: value })).toBe(true));
  }
  test("a filled object does not warn", () => {
    const value = { label: "Shoes", banner: { image: "/a.png", size: { width: 0 } } };
    expect(hasMissingRequiredField(optional, value)).toBe(false);
    expect(hasMissingRequiredField(required, value)).toBe(false);
  });
  test("the required fields next to a blank object still warn, and so does an item with no values", () => {
    expect(hasMissingRequiredField(optional, { label: "", banner: { image: "" } })).toBe(true);
    expect(hasMissingRequiredField({ type: "object", properties: { items: { type: "array", items: optional } } }, { items: [{}] })).toBe(true);
  });
});

describe("the open form", () => {
  let root: Root | null = null;
  afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    document.body.innerHTML = "";
  });

  /** The paths of the fields that show the marker, with the Banner and Size groups open. */
  async function marked(schema: SchemaProperty, value: Record<string, unknown>): Promise<string[]> {
    const host = { assetBase: null, loaded: () => true, load: async () => {}, readOnly: false };
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () =>
      root!.render(
        <QueryClientProvider client={new QueryClient()}>
          <FormHostProvider value={host}>
            <SchemaForm schema={schema} value={value} onChange={() => {}} persistDefaults={false} basePath="" />
          </FormHostProvider>
        </QueryClientProvider>,
      ),
    );
    for (let closed; (closed = document.querySelector<HTMLElement>("button[aria-expanded=false][aria-controls$='-fields']")); ) await act(async () => closed!.click());
    expect(document.querySelector("[data-field-path='banner.size.width']")).not.toBeNull();
    const markers = [...document.querySelectorAll("[role=img][aria-label='Missing a required field']")];
    return [...new Set(markers.map((m) => m.closest("[data-field-path]")!.getAttribute("data-field-path")!))];
  }

  for (const [name, value, asks] of CASES) {
    test(`optional object, ${name}`, async () => {
      expect((await marked(optional, { label: "Shoes", banner: value })).includes("banner.image")).toBe(asks);
    });
  }
  test("an absent required object asks for itself and its fields, not for the optional object inside it", async () => {
    expect(await marked(required, { label: "Shoes" })).toEqual(["banner", "banner.image"]);
  });
  test("a required object inside a blank optional one asks for nothing", async () => {
    const schema: SchemaProperty = { ...optional, properties: { ...optional.properties, banner: { ...banner, required: ["image", "size"] } } };
    expect(await marked(schema, { label: "Shoes" })).toEqual([]);
    await act(async () => root?.unmount());
    document.body.innerHTML = "";
    expect(await marked(schema, { label: "Shoes", banner: { alt: "Summer sale" } })).toEqual(["banner.image", "banner.size", "banner.size.width"]);
  });
});
