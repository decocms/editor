// A place of the editor in its address (web/editor/place.ts): written, read back, found again; and values from anyone.
import { describe, expect, test } from "bun:test";
import { findSection, parsePlace, placeQuery, placeUrl, sectionRef, sectionType, sitePath, type Place } from "../web/editor/place";

const sec = (type: string, title: string) => ({ __resolveType: `site/sections/${type}.tsx`, title });

const found = (f: ReturnType<typeof findSection>) => (typeof f === "string" ? f : f.sure && f.index);

describe("the query of a place", () => {
  test("each place reads back as it was written", () => {
    for (const place of [
      {},
      { block: "pages-Home-1", section: { index: 2, type: "hero-banner", mark: "1abc" }, field: "slides.2.cta.label", variant: 1, path: "/shoes/p", mobile: true, draft: "ana-aaaaaaaa" },
      { block: "Footer principal" },
      { block: "Coleção *verão* & 50%", section: { index: 0 } },
      { path: "/busca", draft: "pr-13" },
    ] as Place[])
      expect(parsePlace(`?${placeQuery(place)}`)).toEqual(place);
  });
  test("one order, and nothing for what is usual", () => {
    expect(placeQuery({ draft: "ana-aaaaaaaa", mobile: true, variant: 0, block: "a*b" })).toBe("block=a%2Ab&view=mobile&draft=ana-aaaaaaaa");
    expect(placeUrl("https://editor.example.com", "acme", "shop", "editor", {})).toBe("https://editor.example.com/acme/shop/editor");
  });
  test("the older links still open", () => {
    expect(parsePlace("?block=pages-Home-1&section=2&field=slides.2.label")).toEqual({ block: "pages-Home-1", section: { index: 2 }, field: "slides.2.label" });
  });
  test("what is not understood is left out, and never throws", () => {
    for (const q of [
      "?section=1&field=a&variant=2",
      "?block=",
      "?block=%20",
      `?block=${"x".repeat(256)}`,
      "?block=a%00b",
      "?draft=../x&view=tv",
      "?draft=a%2F..%2Fb",
      "?draft=https://evil.example/sites/a/index.json@tok",
      `?draft=${"a".repeat(300)}`,
      "?path=//evil.example/x",
      "?path=/\\evil.example",
      "?path=https://evil.example",
      "?path=javascript:alert(1)",
      "?path=/\t/evil.example",
      "?path=/a/..//evil.example",
      `?path=/${"a".repeat(3000)}`,
      "?%",
      "?__proto__=1",
    ])
      expect(parsePlace(q)).toEqual({});
    for (const s of ["-1", "1.5", "99999", "1-", "x", "1-<b>", "1-a.b.c", "1e3"]) expect(parsePlace(`?block=a&section=${encodeURIComponent(s)}`)).toEqual({ block: "a" });
    for (const v of ["0", "-1", "1.5", "1000", "x"]) expect(parsePlace(`?block=a&variant=${v}`)).toEqual({ block: "a" });
  });
  test("a path has no query and no hash: they can hold a person's data", () => {
    expect(sitePath("/shoes/p?email=a@example.com#x")).toBe("/shoes/p");
    expect(sitePath("//evil.example")).toBeUndefined();
    expect(sitePath("shoes")).toBeUndefined();
  });
  test("too long: first without the field, then without the path", () => {
    const long = { block: "ç".repeat(150), field: "é".repeat(200), path: "/a", draft: "ana-aaaaaaaa" };
    expect(parsePlace(placeQuery(long))).toEqual({ block: long.block, path: "/a", draft: "ana-aaaaaaaa" });
    const longer = { ...long, path: `/${"ã".repeat(160)}` };
    expect(parsePlace(placeQuery(longer)).path === undefined || placeQuery(longer).length <= 1500).toBe(true);
    expect(placeQuery({ ...longer, block: "ç".repeat(200) }).length).toBeLessThan(1500);
  });
});

describe("a section that is found again", () => {
  const page = [sec("Hero", "a"), sec("Shelf", "b"), sec("Shelf", "c"), { __resolveType: "Header" }];
  test("its type is a short word, also in a lazy wrapper; a saved block is its key", () => {
    expect(page.map(sectionType)).toEqual(["hero", "shelf", "shelf", "header"]);
    expect(sectionType({ __resolveType: "website/sections/Rendering/Lazy.tsx", section: sec("HeroBanner", "x") })).toBe("hero-banner");
    for (const odd of [null, 3, "x", {}, { __resolveType: 4 }, { __resolveType: "///" }]) expect(typeof sectionType(odd)).toBe("string");
  });
  test("where it was, after a move, and two of one type that changed places", () => {
    const at = page.map((_, i) => sectionRef(page, i)!);
    expect(at.map((r) => found(findSection(r, page)))).toEqual([0, 1, 2, 3]);
    const swapped = [page[0], page[2], page[1], page[3]];
    expect(at.map((r) => found(findSection(r, swapped)))).toEqual([0, 2, 1, 3]);
    expect(findSection(at[3]!, [page[3], ...page.slice(0, 3)])).toEqual({ index: 0, sure: true });
  });
  test("edited since: its place if the type is there, else the only one of its type; not sure when it can be another", () => {
    const ref = sectionRef(page, 1)!;
    expect(findSection(ref, [page[0], sec("Shelf", "new"), page[2]])).toEqual({ index: 1, sure: false });
    expect(findSection(ref, [page[0], sec("Shelf", "new")])).toEqual({ index: 1, sure: true });
    expect(findSection(ref, [sec("Shelf", "new"), page[0]])).toEqual({ index: 0, sure: false });
    expect(findSection(ref, [page[1], page[1], page[1]])).toEqual({ index: 1, sure: true });
    expect(findSection(ref, [page[1], page[0], page[1]])).toBe("moved");
    expect(findSection(ref, [sec("Shelf", "new"), page[0], sec("Shelf", "other")])).toBe("moved");
    expect(findSection(ref, [page[0]])).toBe("gone");
    expect(findSection(ref, [])).toBe("gone");
  });
  test("an older link has the place only", () => {
    expect(findSection({ index: 1 }, page)).toEqual({ index: 1, sure: true });
    expect(findSection({ index: 9 }, page)).toBe("gone");
    expect(sectionRef(page, 9)).toBeUndefined();
  });
  test("the address has nothing of the content", () => {
    const q = placeQuery({ block: "home", section: sectionRef([sec("Hero", "secret-title")], 0) });
    expect(q).toMatch(/^block=home&section=0-hero\.[a-z0-9]{1,7}$/);
  });
});
