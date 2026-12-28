// What changed in a page elsewhere, section by section, and which version a tab would read now (web/editor/stale.ts).
import { expect, test } from "bun:test";
import { editingInForm, liveMoved, ownUpdates, pageChanges, usedBlocks, versionNow, type StaleBlock } from "../web/editor/stale";

const s = (type: string, title = type) => ({ __resolveType: `site/sections/${type}.tsx`, title, size: 1, tone: "a" });
const page = (sections: unknown, more: object = {}) => ({ __resolveType: "page", name: "Home", path: "/", sections, ...more });
const kinds = (from: unknown, to: unknown, variant = 0) => pageChanges(from, to, variant).sections.map((c) => `${c.kind} ${(c.item as { title: string }).title}`);

test("added, removed, moved and changed sections", () => {
  expect(kinds(page([s("Hero"), s("Intro"), s("Sol"), s("Rio"), s("News")]), page([s("Hero"), s("Rio"), s("Sol"), s("Rail"), s("News", "Letter")]))).toEqual(["added Rail", "removed Intro", "moved Rio", "changed Letter"]);
});
test("one section dragged over many is one move", () => {
  expect(kinds(page(["A", "B", "C", "D"].map((t) => s(t))), page(["D", "A", "B", "C"].map((t) => s(t))))).toEqual(["moved D"]);
});
test("a section added at the top moves no other", () => {
  expect(kinds(page([s("A"), s("B")]), page([s("New"), s("A"), s("B")]))).toEqual(["added New"]);
});
test("the page's own fields, with and without the sections", () => {
  expect(pageChanges(page([s("A")]), page([s("A")], { path: "/new" }))).toEqual({ sections: [], fields: true });
  expect(pageChanges(page([s("A")]), page([s("A")]))).toEqual({ sections: [], fields: false });
  expect(pageChanges({ title: "a" }, { title: "b" })).toEqual({ sections: [], fields: true });
});
test("a page with variants: the variant on screen; a change in another one is another field", () => {
  const mv = (a: unknown[], b: unknown[]) => page({ __resolveType: "website/flags/multivariate.ts", variants: [{ value: a }, { value: b }] });
  expect(kinds(mv([s("A")], [s("B")]), mv([s("A")], [s("B"), s("C")]), 1)).toEqual(["added C"]);
  expect(pageChanges(mv([s("A")], [s("B")]), mv([s("A")], [s("B"), s("C")]), 0)).toEqual({ sections: [], fields: true });
});

test("the draft's copy wins over live's, and a deleted block has no version", () => {
  const index = { entries: { a: { version: "live" }, b: { version: "live" } }, draft: { a: { operation: "set" as const, version: "mine", editor: null }, b: { operation: "delete" as const, version: "t", editor: null } } };
  expect([versionNow(index, "a"), versionNow(index, "b"), versionNow(index, "none")]).toEqual(["mine", null, null]);
});
test("live moved under the draft's copy, unless live is now that copy", () => {
  const c = (version: string, baseVersion: string | null) => ({ kind: "set" as const, version, baseVersion });
  expect([liveMoved(c("d", "l2"), "l1"), liveMoved(c("d", "l1"), "l1"), liveMoved(c("d", "d"), "l1"), liveMoved(undefined, "l1")]).toEqual([true, false, false, false]);
});
test("the saved blocks a page uses: in its sections, variants and fields, and nested in other saved blocks", () => {
  const ref = (name: string) => ({ __resolveType: name });
  const index = {
    entries: {
      home: { version: "1" },
      Header: { version: "1", meta: { refs: ["Menu"] } }, // not loaded: the index says what it uses
      Menu: { version: "1", meta: { refs: ["Header"] } }, // a cycle ends
      Sale: { version: "1" },
      Shelf: { version: "1" },
      Other: { version: "1", meta: { refs: ["Menu"] } },
    },
  };
  const variants = { __resolveType: "website/flags/multivariate.ts", variants: [{ value: [ref("Header"), s("Hero")] }, { rule: ref("Sale"), value: [] }] };
  const blocks = { home: { body: page(variants, { seo: { products: ref("Shelf") } }) } };
  expect(usedBlocks("home", index, blocks).sort()).toEqual(["Header", "Menu", "Sale", "Shelf"]);
  // The loaded body wins over the index: a section that this tab just added or removed counts.
  expect(usedBlocks("Other", index, { Other: { body: page([ref("Shelf")]) } })).toEqual(["Shelf"]);
});

test("updated by itself: only a save of this same person in the draft, over a block without an edit here", () => {
  const b = (over: Partial<StaleBlock>): StaleBlock => ({ kind: "copy", version: "v2", by: "usr_ana", at: 1, how: "saved", openedAt: null, you: true, ...over });
  const stale = {
    mine: b({}),
    typing: b({}),
    theirs: b({ by: "usr_bia", you: false }),
    published: b({ how: "published" }),
    deleted: b({ version: null }),
    live: b({ kind: "live" }),
    unknown: b({ by: null, how: null, you: false }),
  };
  expect(ownUpdates(stale, (k) => k === "typing")).toEqual(["mine"]);
  expect(ownUpdates({}, () => false)).toEqual([]);
});

test("a field with the focus in a block's form counts as an edit of that block, while the page has the focus", () => {
  const field = (block: string | null) => ({ closest: (sel: string) => (sel === "[data-form-block]" && block ? { getAttribute: () => block } : null) });
  const doc = (focus: boolean, block: string | null) => ({ hasFocus: () => focus, activeElement: field(block) }) as unknown as Document;
  expect(editingInForm("home", doc(true, "home"))).toBe(true);
  expect(editingInForm("home", doc(true, "Header"))).toBe(false); // another block's form
  expect(editingInForm("home", doc(true, null))).toBe(false); // not in a form
  expect(editingInForm("home", doc(false, "home"))).toBe(false); // the person is in another frame (the chat) or tab
  expect(editingInForm("home", undefined)).toBe(false);
});
