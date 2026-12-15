import { describe, expect, test } from "bun:test";
import { parseSections } from "../web/studio/components/sections-editor/parse-sections";
import { sectionTypeTitle } from "../web/studio/components/sections-editor/section-schema";
import { getSectionDisplayTitle, sectionDisplayLabel } from "../web/studio/components/sections-editor/section-title";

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

describe("one section name for tree, header and breadcrumb", () => {

  test("sectionTypeTitle: plain @title, skipping templates, else the file name", () => {
    expect(sectionTypeTitle(SHELF, meta as never)).toBe("Prateleira de produtos");
    expect(sectionTypeTitle(FAQ, meta as never)).toBe("Perguntas frequentes");
    expect(sectionTypeTitle(BARE, meta as never)).toBe("Bare");
    expect(sectionTypeTitle(SHELF, null)).toBe("ProductShelf");
  });

  test("parseSections names sections and multivariate rows by @title when given the schema", () => {
    const raw = [
      { __resolveType: SHELF },
      { __resolveType: "multivariate", variants: [{ value: { __resolveType: SHELF } }] },
    ];
    const parsed = parseSections(raw, {}, true, meta as never);
    expect(parsed[0]?.label).toBe("Prateleira de produtos");
    expect(parsed[1]?.variantOf).toBe("Prateleira de produtos");
    expect(parseSections(raw, {}, true)[0]?.label).toBe("ProductShelf");
  });

  test("sectionDisplayLabel renders templates and keeps saved/multivariate labels", () => {
    const raw = { __resolveType: FAQ, title: "Entrega" };
    expect(sectionDisplayLabel({ index: 0, resolveType: FAQ, label: "FaqList" }, raw, meta as never)).toBe("FAQ · Entrega");
    expect(
      sectionDisplayLabel({ index: 0, resolveType: FAQ, label: "Rodapé global", isSavedBlock: true }, raw, meta as never),
    ).toBe("Rodapé global");
    expect(
      sectionDisplayLabel({ index: 0, resolveType: FAQ, label: "X · 2 variants", isMultivariate: true }, raw, meta as never),
    ).toBe("X · 2 variants");
  });
});
