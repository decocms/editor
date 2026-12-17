// A conflict block by block (web/editor/block-merge.ts): each object with `__resolveType` is one choice of its own
// content; one-sided changes come chosen; both-sided ones are asked.
import { describe, expect, test } from "bun:test";
import { mergeBlocks, type Side } from "../web/editor/block-merge";

const loader = (collection: string) => ({ __resolveType: "vtex/loaders/intelligentSearch/productList.ts", props: { collection, count: 12 } });
const shelf = (title: string, col = "137") => ({ __resolveType: "site/sections/Product/ProductShelf.tsx", title, products: loader(col) });
const lazy = (section: object) => ({ __resolveType: "website/sections/Rendering/Lazy.tsx", section });
const hero = (title: string) => ({ __resolveType: "site/sections/Hero.tsx", title });
const banner = (title: string) => ({ __resolveType: "site/sections/Images/Banner.tsx", title });
const news = (title = "Receba ofertas") => ({ __resolveType: "site/sections/Newsletter/Newsletter.tsx", title });
const page = (sections: object[], extra: object = {}) => ({ name: "Home", path: "/", sections, ...extra });

const choose = (m: ReturnType<typeof mergeBlocks>, side: Side) => Object.fromEntries(m.asked.map((p) => [p.id, side]));
const titles = (v: unknown) => (v as { sections: { title?: string; __resolveType: string }[] }).sections.map((s) => s.title ?? s.__resolveType);

describe("mergeBlocks", () => {
  test("nested blocks: a section and the loader inside it are separate choices", () => {
    const base = page([lazy(shelf("Mais vendidos"))]);
    const mine = page([lazy(shelf("Mais vendidos de Natal"))]);
    const theirs = page([lazy(shelf("Mais vendidos", "219"))]);
    const m = mergeBlocks(base, mine, theirs);
    expect(m.asked).toEqual([]);
    expect(m.parts.map((p) => [p.type, p.by, p.preset])).toEqual([
      ["site/sections/Product/ProductShelf.tsx", "mine", "mine"],
      ["vtex/loaders/intelligentSearch/productList.ts", "theirs", "theirs"],
    ]);
    expect(m.compose({})).toEqual(page([lazy(shelf("Mais vendidos de Natal", "219"))]));
  });

  test("a wrapper is the same item when only the block inside it changed, also with items added and deleted around it", () => {
    const base = page([hero("A"), lazy(shelf("Mais vendidos")), news()]);
    const mine = page([hero("A"), lazy(shelf("Mais vendidos de Natal")), news()]);
    const theirs = page([hero("A"), banner("Natal"), lazy(shelf("Mais vendidos", "219"))]);
    const m = mergeBlocks(base, mine, theirs);
    expect(m.asked).toEqual([]);
    expect(m.compose({})).toEqual(page([hero("A"), banner("Natal"), lazy(shelf("Mais vendidos de Natal", "219"))]));
  });

  test("the same block changed on both sides is asked, with nothing chosen; each answer takes the whole block", () => {
    const base = page([hero("A"), shelf("S")]);
    const mine = page([hero("Mine"), shelf("S")]);
    const theirs = page([hero("Theirs"), shelf("S2")]);
    const m = mergeBlocks(base, mine, theirs);
    expect(m.asked.map((p) => [p.type, p.change, p.preset])).toEqual([["site/sections/Hero.tsx", "edit", undefined]]);
    expect(titles(m.compose(choose(m, "mine")))).toEqual(["Mine", "S2"]);
    expect(titles(m.compose(choose(m, "theirs")))).toEqual(["Theirs", "S2"]);
  });

  test("a section matched by its fields: both changed its own content is one edit question; its loader is apart", () => {
    const base = page([shelf("S")]);
    const m = mergeBlocks(base, page([shelf("Mine")]), page([shelf("Theirs", "219")]));
    expect(m.asked.map((p) => [p.type, p.change])).toEqual([["site/sections/Product/ProductShelf.tsx", "edit"]]);
    expect(m.compose(choose(m, "mine"))).toEqual(page([shelf("Mine", "219")]));
  });

  test("fields outside blocks belong to the block above them (the page, at the root)", () => {
    const base = page([hero("A")]);
    const m = mergeBlocks(base, page([hero("A")], { path: "/mine" }), page([hero("B")], { path: "/theirs" }));
    expect(m.asked.map((p) => [p.id, p.change])).toEqual([["/", "edit"]]);
    expect(m.compose(choose(m, "theirs"))).toEqual(page([hero("B")], { path: "/theirs" }));
    // The hero (only theirs changed it) stays theirs when the page's own fields are mine.
    expect(m.compose(choose(m, "mine"))).toEqual(page([hero("B")], { path: "/mine" }));
  });

  test("list: an item added on one side comes chosen; its place is after its neighbor", () => {
    const base = page([hero("A"), shelf("S"), news()]);
    const mine = page([hero("A2"), shelf("S"), news()]);
    const theirs = page([hero("A"), banner("Natal"), shelf("S"), news()]);
    const m = mergeBlocks(base, mine, theirs);
    expect(m.asked).toEqual([]);
    expect(m.parts.find((p) => p.change === "add")).toMatchObject({ by: "theirs", preset: "theirs" });
    expect(titles(m.compose({}))).toEqual(["A2", "Natal", "S", "Receba ofertas"]);
    // Not adding it is a choice too.
    const add = m.parts.find((p) => p.change === "add")!;
    expect(titles(m.compose({ [add.id]: "mine" }))).toEqual(["A2", "S", "Receba ofertas"]);
  });

  test("list: an item deleted on one side and not changed on the other comes chosen deleted", () => {
    const base = page([hero("A"), news()]);
    const m = mergeBlocks(base, page([hero("Mine"), news()]), page([hero("A")]));
    expect(m.asked).toEqual([]);
    expect(m.parts.find((p) => p.change === "delete")).toMatchObject({ by: "theirs", preset: "theirs" });
    expect(titles(m.compose({}))).toEqual(["Mine"]);
  });

  test("delete against edit is asked; keeping it puts it back in its place", () => {
    const base = page([hero("A"), news(), shelf("S")]);
    const mine = page([hero("A"), news("Novidades"), shelf("S")]);
    const theirs = page([hero("A"), shelf("S2")]);
    const m = mergeBlocks(base, mine, theirs);
    expect(m.asked.map((p) => [p.change, p.type])).toEqual([["delete", "site/sections/Newsletter/Newsletter.tsx"]]);
    expect(titles(m.compose(choose(m, "mine")))).toEqual(["A", "Novidades", "S2"]);
    expect(titles(m.compose(choose(m, "theirs")))).toEqual(["A", "S2"]);
  });

  test("list order: one side's move is taken; moves on both sides are one question", () => {
    const base = page([hero("A"), shelf("S"), news()]);
    const one = mergeBlocks(base, page([shelf("S"), hero("A"), news()]), page([hero("A"), shelf("S"), news("N2")]));
    expect(one.asked).toEqual([]);
    expect(titles(one.compose({}))).toEqual(["S", "A", "N2"]);

    const both = mergeBlocks(base, page([shelf("S"), hero("A"), news()]), page([news(), hero("A"), shelf("S")]));
    expect(both.asked.map((p) => p.change)).toEqual(["order"]);
    expect(titles(both.compose(choose(both, "mine")))).toEqual(["S", "A", "Receba ofertas"]);
    expect(titles(both.compose(choose(both, "theirs")))).toEqual(["Receba ofertas", "A", "S"]);
  });

  test("the same item added on both sides is one item", () => {
    const base = page([hero("A")]);
    const m = mergeBlocks(base, page([hero("A"), banner("B")], { name: "x" }), page([hero("A"), banner("B")], { name: "y" }));
    expect(titles(m.compose(choose(m, "mine")))).toEqual(["A", "B"]);
  });

  test("a weak match (paired only by its place, with other candidates) is asked as a whole item", () => {
    const wide = (t: string, a: number) => ({ __resolveType: "site/sections/Hero.tsx", title: t, a, b: a, c: a });
    const base = page([wide("A", 1), wide("B", 1)]);
    const m = mergeBlocks(base, page([wide("M1", 2), wide("M2", 2)]), page([wide("T1", 3), wide("T2", 3)]));
    expect(m.asked).toHaveLength(2);
    expect(m.asked.every((p) => p.weak && p.change === "replace")).toBe(true);
    // The only item between matched neighbors is the same item: an ordinary edit.
    const one = mergeBlocks(page([wide("A", 1)]), page([wide("M", 2)]), page([wide("T", 3)]));
    expect(one.asked.map((p) => [p.change, p.weak])).toEqual([["edit", undefined]]);
  });

  test("the whole file deleted on one side and changed on the other", () => {
    const base = page([hero("A")]);
    const m = mergeBlocks(base, page([hero("B")]), undefined);
    expect(m.asked.map((p) => p.change)).toEqual(["delete"]);
    expect(m.compose(choose(m, "theirs"))).toBeUndefined();
    expect(m.compose(choose(m, "mine"))).toEqual(page([hero("B")]));
  });

  test("without the start, every difference is asked", () => {
    const m = mergeBlocks(undefined, page([hero("M"), shelf("S")]), page([hero("T"), shelf("S")]));
    expect(m.asked.length).toBeGreaterThan(0);
    expect(m.asked.every((p) => p.preset === undefined)).toBe(true);
    expect(titles(m.compose(choose(m, "theirs")))).toEqual(["T", "S"]);
  });

  test("ids are stable across runs, so answers apply", () => {
    const base = page([hero("A")]);
    const [a, b] = [mergeBlocks(base, page([hero("M")]), page([hero("T")])), mergeBlocks(base, page([hero("M")]), page([hero("T")]))];
    expect(a.parts.map((p) => p.id)).toEqual(b.parts.map((p) => p.id));
  });
});
