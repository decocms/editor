import { describe, expect, test } from "bun:test";
import { parseSections } from "../web/studio/components/sections-editor/parse-sections";
import type { RawSection } from "../web/studio/components/sections-editor/section-types";
import {
  clampIndex,
  forcedVariantsOf,
  pageMultivariate,
  pageSectionsAt,
  pageVariantKey,
  sectionListLabel,
  sectionMultivariate,
  sectionVariantKey,
  sectionVariantPath,
  selectedPageVariant,
  variantEntries,
  variantLive,
  withForcedVariants,
  withPageSectionsAt,
  withSectionMultivariate,
} from "../web/editor/variants";

const hero = { __resolveType: "site/sections/Hero.tsx", title: "Hi" };
const shelf = { __resolveType: "site/sections/Shelf.tsx", title: "Best" };
const lazy = (value: unknown) => ({ __resolveType: "lazy", value });
const pageMv = {
  __resolveType: "multivariate",
  variants: [
    { rule: { __resolveType: "device", mobile: true }, value: lazy([hero]) },
    { rule: { __resolveType: "always" }, value: lazy([hero, shelf]) },
  ],
};
const sectionMv = {
  __resolveType: "multivariate",
  variants: [
    { rule: { __resolveType: "never" }, value: lazy({ ...shelf, title: "B" }) },
    { rule: { __resolveType: "always" }, value: lazy(shelf) },
  ],
};

describe("page variants", () => {
  test("a plain list is not a variants block", () => {
    expect(pageMultivariate([hero])).toBeNull();
    expect(pageMultivariate(pageMv)).toBe(pageMv as never);
  });
  test("reads the list of the picked variant, kept in range", () => {
    expect(pageSectionsAt([hero], 3)).toEqual([hero] as RawSection[]);
    expect(pageSectionsAt(pageMv, 1)).toEqual([hero, shelf] as RawSection[]);
    expect(pageSectionsAt(pageMv, 9)).toEqual([hero, shelf] as RawSection[]);
    expect(pageSectionsAt({ __resolveType: "other" }, 0)).toBeNull();
  });
  test("writes into the picked variant only, in its lazy block", () => {
    const next = withPageSectionsAt(pageMv, 0, [shelf] as RawSection[]) as typeof pageMv;
    expect(next.variants[0]!.value).toEqual(lazy([shelf]));
    expect(next.variants[1]).toBe(pageMv.variants[1]!);
    expect(withPageSectionsAt([hero], 0, [shelf] as RawSection[])).toEqual([shelf]);
  });
  test("the picked variant: none is the first, past the end is the last", () => {
    expect(selectedPageVariant({}, "p", pageMv)).toBe(0);
    expect(selectedPageVariant({ [pageVariantKey("p")]: 5 }, "p", pageMv)).toBe(1);
    expect(selectedPageVariant({ [pageVariantKey("p")]: 1 }, "p", [hero])).toBe(0);
  });
});

describe("section variants", () => {
  const raw = [hero, sectionMv] as RawSection[];
  const parsed = parseSections(raw, {}, true);
  test("finds a section's variants block and names its row", () => {
    expect(sectionMultivariate(raw[0]!, parsed[0])).toBeNull();
    expect(sectionMultivariate(raw[1]!, parsed[1])?.variants.length).toBe(2);
    expect(sectionListLabel(parsed[1]!, raw[1]!)).toEndWith("· 2 variants");
    expect(sectionListLabel(parsed[0]!, raw[0]!)).toBe(parsed[0]!.label);
  });
  test("a Lazy render wrapper keeps its place around the block", () => {
    const wrapped = { __resolveType: "website/sections/Rendering/Lazy.tsx", section: sectionMv } as RawSection;
    const p = parseSections([wrapped], {}, true)[0]!;
    expect(sectionMultivariate(wrapped, p)).toBe(sectionMv as never);
    expect(withSectionMultivariate(wrapped, p, shelf)).toEqual({ ...wrapped, section: shelf } as RawSection);
    expect(sectionVariantPath([wrapped], 0, 0, wrapped)).toBe("sections.0.section");
  });
  test("a never rule is not live", () => {
    expect(variantLive(sectionMv.variants[0])).toBe(false);
    expect(variantLive(sectionMv.variants[1])).toBe(true);
  });
  test("entries carry a label per variant", () => {
    const e = variantEntries(sectionMv as never, {}, null);
    expect(e).toHaveLength(2);
    expect(e[0]!.live).toBe(false);
    expect(e.every((x) => x.label.length > 0)).toBe(true);
  });
  test("a renamed variant keeps its name, says what its rule does, and is not live when that rule is never", () => {
    const meta = { major: 1, blocksMajor: 8, manifest: { blocks: { matchers: { never: {}, always: {} } } }, schema: { definitions: {}, root: {} } };
    const mv = { __resolveType: "multivariate", variants: [{ rule: { __resolveType: "Natal" }, value: hero }, { rule: { __resolveType: "never" }, value: hero }] };
    const e = variantEntries(mv as never, { Natal: { __resolveType: "never", name: "Natal" } }, meta as never);
    expect(e[0]).toEqual({ label: "Natal", rule: "Never", live: false });
    expect(e[1]).toEqual({ label: "Never", rule: "", live: false });
  });
});

describe("preview pin", () => {
  test("the path walks a page variant's lazy block", () => {
    expect(sectionVariantPath([hero, sectionMv], 0, 1, sectionMv as RawSection)).toBe("sections.1");
    expect(sectionVariantPath(pageMv, 1, 1, shelf as RawSection)).toBe("sections.variants.1.value.value.1");
  });
  test("forces the page variant, the open section's and the picked ones", () => {
    const page = { __resolveType: "multivariate", variants: [{ rule: { __resolveType: "always" }, value: lazy([hero, sectionMv]) }] };
    const raw = pageSectionsAt(page, 0)!;
    const parsed = parseSections(raw, {}, true);
    expect(forcedVariantsOf("Home", page, 0, raw, parsed, { [sectionVariantKey("Home", 0, 1)]: 1 }, null)).toEqual([
      { block: "Home", path: "sections", index: 0 },
      { block: "Home", path: "sections.variants.0.value.value.1", index: 1 },
    ]);
    // A plain section open forces nothing; a plain list forces no page variant.
    expect(forcedVariantsOf("Home", [hero], 0, [hero] as RawSection[], parseSections([hero] as RawSection[], {}, true), {}, 0)).toEqual([]);
  });
  test("adds __variant parameters inside the draft pointer, encoded", () => {
    const url = "http://x.test/a?__draft=" + encodeURIComponent("x.test/k@v1");
    const out = withForcedVariants(url, [{ block: "Home Page", path: "sections.1", index: 2 }])!;
    expect(new URL(out).searchParams.get("__draft")).toBe("x.test/k?__variant=Home%20Page%40sections.1%3D2@v1");
    const two = withForcedVariants("http://x.test/?__draft=" + encodeURIComponent("x.test/k?a=1@v1"), [{ block: "P", path: "", index: 0 }])!;
    expect(new URL(two).searchParams.get("__draft")).toBe("x.test/k?a=1&__variant=P%40%3D0@v1");
  });
  test("leaves other links alone", () => {
    expect(withForcedVariants(null, [{ block: "P", path: "", index: 0 }])).toBeNull();
    expect(withForcedVariants("http://x.test/", [{ block: "P", path: "", index: 0 }])).toBe("http://x.test/");
    expect(withForcedVariants("http://x.test/?__draft=a/b@1", [])).toBe("http://x.test/?__draft=a/b@1");
  });
  test("clampIndex", () => {
    expect(clampIndex(-1, 3)).toBe(0);
    expect(clampIndex(7, 3)).toBe(2);
    expect(clampIndex(1, 0)).toBe(0);
  });
});
