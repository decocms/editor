import { describe, expect, test } from "bun:test";
import { parseSections } from "../web/studio/components/sections-editor/parse-sections";
import { resolveBlockSchemaMetadata, resolveSchema } from "../web/studio/components/sections-editor/resolve-schema";
import { collectAnyOfRefsFromSchema, extractSectionCatalog, matchesSectionSearch } from "../web/studio/components/sections-editor/section-catalog";
import { sectionTypeTitle } from "../web/studio/components/sections-editor/section-schema";
import { getSectionDisplayTitle, sectionDisplayLabel } from "../web/studio/components/sections-editor/section-title";
import { labelFromResolveType } from "../web/studio/components/sections-editor/section-types";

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
    expect(sectionTypeTitle(SHELF, null)).toBe("Product Shelf");
  });

  test("parseSections names sections and multivariate rows by @title when given the schema", () => {
    const raw = [
      { __resolveType: SHELF },
      { __resolveType: "multivariate", variants: [{ value: { __resolveType: SHELF } }] },
    ];
    const parsed = parseSections(raw, {}, true, meta as never);
    expect(parsed[0]?.label).toBe("Prateleira de produtos");
    expect(parsed[1]?.variantOf).toBe("Prateleira de produtos");
    expect(parseSections(raw, {}, true)[0]?.label).toBe("Product Shelf");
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

// The v8 generator (`@decocms/blocks`, `deco generate`) writes a block's key as its title when it has no `@title`.
describe("a generated title (the block's own key) is not a name", () => {
  const HERO = "site/sections/HeroSlideshow.tsx";
  const names: Array<[key: string, label: string]> = [
    [HERO, "Hero Slideshow"],
    ["site/sections/Home/Banner/BannerGrid.tsx", "Banner Grid"],
    ["site/sections/VideoBanner.jsx", "Video Banner"],
    ["site/sections/TeamShowcase.ts", "Team Showcase"],
    ["deco-vtex/sections/Analytics.tsx", "Analytics"],
    ["@acme/kit/sections/NewsletterStrip.tsx", "Newsletter Strip"],
    ["HeroSlideshow", "Hero Slideshow"],
    ["promo-banner", "Promo Banner"],
  ];
  const ref = (key: string) => ({ $ref: `#/definitions/${btoa(key)}` });
  const generated = (key: string, title = key) => ({
    title,
    type: "object",
    allOf: [{ $ref: `#/definitions/${btoa(key)}@Props` }],
    required: ["__resolveType"],
    properties: { __resolveType: { type: "string", enum: [key], default: key } },
  });
  const site = (titles: Array<[key: string, title?: string]>) => ({
    blocksMajor: 8,
    manifest: {
      blocks: {
        sections: Object.fromEntries(titles.map(([key]) => [key, ref(key)])),
        pages: { page: ref("page") },
      },
    },
    schema: {
      definitions: {
        ...Object.fromEntries(
          titles.flatMap(([key, title]) => [
            [btoa(key), generated(key, title)],
            [`${btoa(key)}@Props`, { type: "object", properties: {} }],
          ]),
        ),
        [btoa("page")]: {
          title: "Page",
          type: "object",
          properties: {
            __resolveType: { type: "string", enum: ["page"], default: "page" },
            sections: { type: "array", items: { anyOf: titles.map(([key]) => ref(key)) } },
          },
        },
      },
    },
  });
  const v8 = site(names.map(([key]) => [key])) as never;

  test.each(names)("%s reads %s in the tree, the header, variants and the picker", (key, label) => {
    const raw = { __resolveType: key };
    const [row, variants, hidden] = parseSections(
      [
        raw,
        { __resolveType: "multivariate", variants: [{ value: raw }] },
        { __resolveType: "multivariate", variants: [{ value: raw, rule: { __resolveType: "never" } }] },
      ],
      {},
      true,
      v8,
    );
    expect(sectionDisplayLabel(row!, raw, v8)).toBe(label);
    expect(variants?.label).toBe(`Variants of ${label}`);
    expect(hidden?.label).toBe(label);
    const entry = extractSectionCatalog(v8, {}).find((e) => e.resolveType === key);
    expect(entry?.title).toBe(label);
    expect(resolveBlockSchemaMetadata(key, v8).title).toBeUndefined();
    // Only the label changes: the saved type is still the whole key.
    expect(row?.resolveType).toBe(key);
  });

  test("a section field's options drop the key too", () => {
    const refs = collectAnyOfRefsFromSchema(resolveSchema("page", v8)?.properties?.sections);
    expect(refs.map((r) => [r.resolveType, r.title])).toEqual(names);
  });

  test("an authored @title still wins everywhere", () => {
    const titled = site([[HERO, "Carrossel principal"]]) as never;
    const raw = { __resolveType: HERO };
    expect(sectionDisplayLabel(parseSections([raw], {}, true, titled)[0]!, raw, titled)).toBe("Carrossel principal");
    expect(extractSectionCatalog(titled, {})[0]?.title).toBe("Carrossel principal");
  });

  test("the picker tells two files with one name apart by their path", () => {
    const keys = ["site/sections/Home/Hero.tsx", "site/sections/Blog/Hero.tsx", HERO];
    const entries = extractSectionCatalog(site(keys.map((key) => [key])) as never, {});
    expect(Object.fromEntries(entries.map((e) => [e.resolveType, [e.title, e.description]]))).toEqual({
      [keys[0]!]: ["Hero", keys[0]],
      [keys[1]!]: ["Hero", keys[1]],
      [HERO]: ["Hero Slideshow", undefined],
    });
  });

  test("an authored @title and a saved block's name are never split into words", () => {
    const titled = site([[HERO, "HeroCarousel"]]) as never;
    const raw = [{ __resolveType: HERO }, { __resolveType: "MainHeader" }, { __resolveType: "Footer" }];
    const decofile = { MainHeader: { __resolveType: HERO }, Footer: { __resolveType: HERO, name: "SiteFooter" } };
    const parsed = parseSections(raw, decofile, true, titled);
    expect(parsed.map((p, i) => sectionDisplayLabel(p, raw[i], titled))).toEqual(["HeroCarousel", "MainHeader", "SiteFooter"]);
    const titles = Object.fromEntries(extractSectionCatalog(titled, decofile).map((e) => [e.resolveType, e.title]));
    expect(titles).toEqual({ [HERO]: "HeroCarousel", MainHeader: "MainHeader", Footer: "Footer" });
  });

  test.each(["HeroSlideshow", "hero slideshow", " Hero ", "heroslideshow.tsx", ""])("the picker finds it by %p", (search) => {
    const found = extractSectionCatalog(v8, {}).filter((e) => matchesSectionSearch(e, search));
    expect(found.map((e) => e.resolveType)).toContain(HERO);
  });
});

test.each([
  ["HeroSlideshow", "Hero Slideshow"],
  ["productShelf", "Product Shelf"],
  ["Hero", "Hero"],
  ["SEOCard", "SEO Card"],
  ["PDPInfo", "PDP Info"],
  ["ProductPDP", "Product PDP"],
  ["FAQ", "FAQ"],
  ["FAQs", "FAQs"],
  ["FAQsList", "FAQs List"],
  ["OAuthLogin", "OAuth Login"],
  ["Banner2", "Banner2"],
  ["Banner2Columns", "Banner2 Columns"],
  ["Grid3x2", "Grid3x2"],
  ["3DViewer", "3D Viewer"],
  ["promo-banner", "Promo Banner"],
  ["banner_carousel", "Banner Carousel"],
  ["Hero-BannerGrid", "Hero Banner Grid"],
])("labelFromResolveType: %s reads %s", (file, label) => {
  expect(labelFromResolveType(file)).toBe(label);
  expect(labelFromResolveType(`site/sections/Home/${file}.tsx`)).toBe(label);
});
