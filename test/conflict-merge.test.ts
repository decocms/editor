// Merging two people's changes to one block (web/editor/conflict.ts).
import { describe, expect, test } from "bun:test";
import { followItem, mergeBlock } from "../web/editor/conflict";

const hero = (title: string, extra: object = {}) => ({ __resolveType: "site/sections/Hero.tsx", title, ...extra });
const shelf = (title: string) => ({ __resolveType: "site/sections/Shelf.tsx", title, size: 4 });
const page = (sections: object[], extra: object = {}) => ({ __resolveType: "page", name: "Home", path: "/", sections, ...extra });

describe("mergeBlock", () => {
  test("different fields: both kept, no question", () => {
    const base = page([hero("A", { sub: "s" })]);
    const m = mergeBlock(base, page([hero("Mine", { sub: "s" })]), page([hero("A", { sub: "Theirs" })]));
    expect(m.clashes).toEqual([]);
    expect(m.resolve()).toEqual(page([hero("Mine", { sub: "Theirs" })]));
    expect(m.taken.length).toBe(1);
  });

  test("the same field: a clash, mine by default, theirs when chosen", () => {
    const base = page([hero("A")]);
    const m = mergeBlock(base, page([hero("Mine")]), page([hero("Theirs")]));
    expect(m.clashes.length).toBe(1);
    expect(m.clashes[0]!.mine).toBe("Mine");
    expect(m.clashes[0]!.theirs).toBe("Theirs");
    expect(m.resolve()).toEqual(page([hero("Mine")]));
    expect(m.resolve({ [m.clashes[0]!.id]: "theirs" })).toEqual(page([hero("Theirs")]));
  });

  test("they added a section before the one I edit: my edit stays on my section", () => {
    const base = page([hero("A"), shelf("S")]);
    const mine = page([hero("A"), shelf("Mine")]);
    const theirs = page([shelf("New"), hero("A"), shelf("S")]);
    const m = mergeBlock(base, mine, theirs);
    expect(m.clashes).toEqual([]);
    expect(m.resolve()).toEqual(page([shelf("New"), hero("A"), shelf("Mine")]));
  });

  test("they moved sections, I edited one: the new order with my edit", () => {
    const b = (title: string) => hero(title, { image: "b.png", cta: "Buy" });
    const base = page([hero("A"), shelf("S"), b("B")]);
    const mine = page([hero("A"), shelf("S"), b("Mine")]);
    const theirs = page([b("B"), hero("A"), shelf("S")]);
    const m = mergeBlock(base, mine, theirs);
    expect(m.clashes).toEqual([]);
    expect(m.resolve()).toEqual(page([b("Mine"), hero("A"), shelf("S")]));
  });

  test("they removed the section I edit: a question", () => {
    const base = page([hero("A"), shelf("S")]);
    const m = mergeBlock(base, page([hero("A"), shelf("Mine")]), page([hero("A")]));
    expect(m.clashes.length).toBe(1);
    expect(m.resolve()).toEqual(page([hero("A"), shelf("Mine")]));
    expect(m.resolve({ [m.clashes[0]!.id]: "theirs" })).toEqual(page([hero("A")]));
  });

  test("both added a section at the end: both can be kept", () => {
    const base = page([hero("A")]);
    const m = mergeBlock(base, page([hero("A"), shelf("Mine")]), page([hero("A"), shelf("Theirs")]));
    expect(m.clashes.length).toBe(1);
    expect(m.clashes[0]!.canKeepBoth).toBe(true);
    expect(m.resolve()).toEqual(page([hero("A"), shelf("Theirs"), shelf("Mine")]));
  });

  test("both moved sections differently: the whole list is one question", () => {
    const base = page([hero("A"), shelf("S"), hero("B")]);
    const m = mergeBlock(base, page([hero("B"), hero("A"), shelf("S")]), page([shelf("S"), hero("A"), hero("B")]));
    expect(m.clashes.length).toBe(1);
    expect(m.clashes[0]!.path).toEqual(["sections"]);
  });

  test("one side deleted the block", () => {
    const m = mergeBlock(page([]), page([hero("x")]), undefined);
    expect(m.clashes.length).toBe(1);
    expect(m.resolve({ [m.clashes[0]!.id]: "theirs" })).toBeUndefined();
  });

  test("without the start, every difference is a question", () => {
    const m = mergeBlock(undefined, page([hero("A", { sub: "1" })]), page([hero("A", { sub: "2" })]));
    expect(m.clashes.length).toBe(1);
    expect(m.clashes[0]!.path.at(-1)).toBe("sub");
  });

  test("a different section type at a place: the whole section", () => {
    const base = page([hero("A")]);
    const m = mergeBlock(base, page([hero("Mine")]), page([shelf("A")]));
    expect(m.clashes.length).toBe(1);
  });
});

test("followItem", () => {
  expect(followItem([1, 2, 3], [0, 1, 2, 3], 1)).toBe(2);
  expect(followItem([1, 2, 3], [1, 3], 1)).toBeNull();
});
