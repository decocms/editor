// Where two versions of one block differ, for the conflict dialog (web/editor/conflict.ts). Nothing is merged.
import { describe, expect, test } from "bun:test";
import { differences, followItem } from "../web/editor/conflict";

const hero = (title: string, extra: object = {}) => ({ __resolveType: "site/sections/Hero.tsx", title, ...extra });
const shelf = (title: string) => ({ __resolveType: "site/sections/Shelf.tsx", title, size: 4 });
const page = (sections: object[], extra: object = {}) => ({ __resolveType: "page", name: "Home", path: "/", sections, ...extra });

describe("differences", () => {
  test("the values that differ, by field and by section", () => {
    const d = differences(page([hero("Mine"), shelf("Best")]), page([hero("Hello"), shelf("Theirs")]));
    expect(d.map((x) => [x.path.map((p) => (typeof p === "string" ? p : p.index)), x.mine, x.theirs])).toEqual([
      [["sections", 0, "title"], "Mine", "Hello"],
      [["sections", 1, "title"], "Best", "Theirs"],
    ]);
  });

  test("a list of another length, or another section type, is one difference", () => {
    expect(differences(page([hero("A")]), page([shelf("New"), hero("A")])).map((x) => x.path)).toEqual([["sections"]]);
    expect(differences(page([hero("A")]), page([shelf("A")])).map((x) => x.path.length)).toEqual([2]);
  });

  test("a deleted block, and equal blocks", () => {
    expect(differences(page([]), undefined)).toEqual([{ path: [], mine: page([]), theirs: undefined }]);
    expect(differences(page([hero("A")]), page([hero("A")]))).toEqual([]);
  });
});

test("followItem", () => {
  expect(followItem([1, 2, 3], [0, 1, 2, 3], 1)).toBe(2);
  expect(followItem([1, 2, 3], [1, 3], 1)).toBeNull();
});
