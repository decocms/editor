// The place of the open form (its open groups, scroll position and list item) stays when someone else changes the page,
// and when the person comes back from a list item.
import "../dom";
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { act } from "react";
import { buttonNamed, byId, click, FakeCms, longMeta, mountContent, tick, type } from "../editor-harness";

// Each test draws the whole Content view: on a busy machine the first one passes the default 5 s.
setDefaultTimeout(30_000);

const LONG = {
  __resolveType: "site/sections/Long.tsx",
  field1: "one",
  field2: "two",
  about: "<p>Old text</p>",
  advanced: { color: "red", size: "M" },
  items: [{ label: "First", href: "/1" }, { label: "Second", href: "/2" }],
};
const page = (section: object) => ({ __resolveType: "page", name: "Home", path: "/", sections: [section] });

let view: Awaited<ReturnType<typeof mountContent>>;
let cms: FakeCms;
afterEach(async () => {
  await view.unmount();
  // An edit left in a question (a conflict) stays in this browser for the next mount: each test starts clean.
  localStorage.clear();
});

async function openSection(blocks: Record<string, Record<string, unknown>> = { home: page(LONG) }) {
  cms = new FakeCms(blocks, longMeta(6));
  view = await mountContent(cms);
  const row = [...document.querySelectorAll("[data-slot=scroll-area-viewport] *")].findLast((e) => /^(Long|Shared)$/.test(e.textContent!.trim()))!;
  await click(row);
  expect(byId("field1")).not.toBeNull();
}
const viewport = () => byId("field1")?.closest<HTMLElement>("[data-slot=scroll-area-viewport]") ?? document.querySelector<HTMLElement>("[data-slot=scroll-area-viewport]")!;
const scrollTo = (top: number) =>
  act(async () => {
    viewport().scrollTop = top;
    viewport().dispatchEvent(new Event("scroll"));
  });
const advanced = () => buttonNamed("Advanced")!;
const isOpen = () => advanced().getAttribute("aria-expanded") === "true";
/** The store's poll, now. */
const poll = async () => {
  await act(() => view.ed().refresh());
  await tick();
  await tick();
};

describe("someone else changes the open page", () => {
  test("the group stays open, in the same scroll area at the same position, with the new values", async () => {
    await openSection();
    await click(advanced());
    await scrollTo(240);
    const before = viewport();
    cms.saveAsOther("home", page({ ...LONG, field2: "theirs" }));
    await poll();
    expect(byId("field2")!.value).toBe("theirs");
    expect(isOpen()).toBe(true);
    expect(viewport()).toBe(before);
    expect(viewport().scrollTop).toBe(240);
  });

  test("a rich text shows their text, so the next edit does not bring the old one back", async () => {
    await openSection();
    cms.saveAsOther("home", page({ ...LONG, about: "<p>Their text</p>" }));
    await poll();
    expect(document.querySelector(".tiptap")!.textContent).toBe("Their text");
  });

  test("an edit made after it is saved on top of their change", async () => {
    await openSection();
    cms.saveAsOther("home", page({ ...LONG, field2: "theirs" }));
    await poll();
    await type(byId("field1"), "mine");
    await tick(400);
    expect(cms.blocks.home).toEqual(page({ ...LONG, field1: "mine", field2: "theirs" }));
  });

  test("an edit that waits to be saved is not replaced", async () => {
    await openSection();
    await type(byId("field1"), "mine");
    cms.saveAsOther("home", page({ ...LONG, field2: "theirs" }));
    await poll();
    expect(byId("field1")!.value).toBe("mine");
  });

  test("while the page is read again the form shows, but takes no edits", async () => {
    await openSection();
    cms.saveAsOther("home", page({ ...LONG, field2: "theirs" }));
    let end = { ok: () => {}, fail: () => {} };
    const hold = () => (cms.gate = new Promise((ok, fail) => (end = { ok, fail: () => fail(new Error("offline")) })));
    hold();
    await poll();
    expect(byId("field2")!.value).toBe("two");
    expect(byId("field1")!.closest("[inert]")).not.toBeNull();
    await type(byId("field1"), "on the old page");
    end.ok();
    await tick();
    expect([byId("field1")!.value, byId("field2")!.value]).toEqual(["one", "theirs"]);
    expect(byId("field1")!.closest("[inert]")).toBeNull();
    await tick(400);
    expect(cms.saves).toEqual([]);
    // A failed read shows the loading state, not an old form that nobody can edit.
    cms.saveAsOther("home", page(LONG));
    hold();
    await poll();
    end.fail();
    await tick();
    expect(byId("field1")).toBeNull();
  });

  test("a global section keeps its place too", async () => {
    await openSection({ home: page({ __resolveType: "shared" }), shared: { ...LONG, name: "shared" } });
    await click(advanced());
    await scrollTo(120);
    const before = viewport();
    cms.saveAsOther("shared", { ...LONG, name: "shared", field2: "theirs" });
    await poll();
    expect(byId("field2")!.value).toBe("theirs");
    expect(isOpen()).toBe(true);
    expect(viewport()).toBe(before);
    expect(viewport().scrollTop).toBe(120);
  });
});

describe("a list item", () => {
  const openItem = (label: string) => click([...document.querySelectorAll("[data-slot=scroll-area-viewport] span, [data-slot=scroll-area-viewport] button")].findLast((e) => e.textContent!.trim() === label)!);

  test("opens at its top, and back returns to where the form was, with its group open", async () => {
    await openSection();
    await click(advanced());
    await scrollTo(300);
    await openItem("Second");
    expect(byId("field1")).toBeNull();
    expect(viewport().scrollTop).toBe(0);
    await scrollTo(50);
    await click(buttonNamed("Back"));
    expect(byId("field1")).not.toBeNull();
    expect(viewport().scrollTop).toBe(300);
    expect(isOpen()).toBe(true);
  });

  test("back still returns there after the item's name changed, which changes the trail", async () => {
    await openSection();
    await scrollTo(300);
    await openItem("Second");
    await scrollTo(30);
    await type(document.querySelector<HTMLInputElement>("[id^='items'][id$='label']"), "Renamed");
    expect(view.ed().blocks.home!.body).toMatchObject({ sections: [{ items: [{}, { label: "Renamed" }] }] });
    expect(viewport().scrollTop).toBe(30);
    await click(buttonNamed("Back"));
    expect(viewport().scrollTop).toBe(300);
  });

  test("stays open when someone else changes the page", async () => {
    await openSection();
    await scrollTo(300);
    await openItem("Second");
    cms.saveAsOther("home", page({ ...LONG, field2: "theirs" }));
    await poll();
    expect(document.querySelector<HTMLInputElement>("[id^='items'][id$='label']")!.value).toBe("Second");
    await click(buttonNamed("Back"));
    expect(byId("field2")!.value).toBe("theirs");
    expect(viewport().scrollTop).toBe(300);
  });
});
