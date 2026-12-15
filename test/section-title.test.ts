import { describe, expect, test } from "bun:test";
import { getSectionDisplayTitle } from "../web/studio/components/sections-editor/section-title";

const SHELF = "site/sections/ProductShelf.tsx";
const FAQ = "site/sections/FaqList.tsx";
const BARE = "site/sections/Bare.tsx";

// A v8 schema: each section's block definition carries its `@title`, then `allOf` its Props.
const meta = {
  blocksMajor: 8,
  manifest: { blocks: { sections: { [SHELF]: {}, [FAQ]: {}, [BARE]: {} } } },
  schema: {
    definitions: {
      [btoa(SHELF)]: { title: "Prateleira de produtos", allOf: [{ $ref: `#/definitions/${btoa(SHELF)}@Props` }] },
      [`${btoa(SHELF)}@Props`]: { title: "Vitrine", type: "object", properties: {} },
      [btoa(FAQ)]: { title: "Perguntas frequentes", allOf: [{ $ref: `#/definitions/${btoa(FAQ)}@Props` }] },
      [`${btoa(FAQ)}@Props`]: { title: "FAQ · {{title}}", type: "object", properties: {} },
      [btoa(BARE)]: { type: "object", properties: {} },
    },
  },
};

describe("getSectionDisplayTitle", () => {
  test("a plain block @title names the section instead of its file name", () => {
    expect(getSectionDisplayTitle({ __resolveType: SHELF }, meta as never)).toBe("Prateleira de produtos");
  });

  test("a Mustache template anywhere in the chain wins over a plain title", () => {
    expect(getSectionDisplayTitle({ __resolveType: FAQ, title: "Entrega" }, meta as never)).toBe("FAQ · Entrega");
  });

  test("no title falls back to the caller's resolve-type label", () => {
    expect(getSectionDisplayTitle({ __resolveType: BARE }, meta as never)).toBeUndefined();
  });
});
