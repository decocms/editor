// A key typed in a long form draws again only the fields on its way, and no edit is lost or made on an old value.
import "../dom";
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { act } from "react";
import { useDecofile } from "../../web/editor/decofile";
import { currentInSight, PagePicker, type PickerPage } from "../../web/editor/page-picker";
import { EditorProvider, useEditor, type EditorState } from "../../web/editor/store";
import { buttonNamed, byId, click, createRoot, FakeCms, longMeta, mountContent, tick, type } from "../editor-harness";

// Each test draws the whole Content view: on a busy machine the first one passes the default 5 s.
setDefaultTimeout(30_000);

const LONG = {
  __resolveType: "site/sections/Long.tsx",
  about: "<p>Text</p>",
  advanced: { color: "red", size: "M" },
  items: [{ label: "First", href: "/1" }, { label: "Second", href: "/2" }],
};
const page = (section: object) => ({ __resolveType: "page", name: "Home", path: "/", sections: [section] });

let end: () => Promise<void>;
afterEach(async () => {
  await end();
  // An edit that a test left unsaved comes back in the next one.
  localStorage.clear();
});

async function open(fields = 60) {
  const cms = new FakeCms({ home: page(LONG) }, longMeta(fields));
  const view = await mountContent(cms);
  end = view.unmount;
  await click([...document.querySelectorAll("[data-slot=scroll-area-viewport] *")].findLast((e) => e.textContent!.trim() === "Long")!);
  return { cms, view, section: () => (cms.blocks.home as { sections: Record<string, unknown>[] }).sections[0]! };
}
const inputs = () => [...document.querySelectorAll<HTMLInputElement>("[data-blocks-editor] input")];
/** The inputs that React drew again during `run`: it puts new props on their elements. */
async function drawn(run: () => Promise<void>) {
  const props = (el: Element) => (el as unknown as Record<string, unknown>)[Object.keys(el).find((k) => k.startsWith("__reactProps$"))!];
  const all = inputs().map((el) => [el, props(el)] as const);
  await run();
  return all.filter(([el, was]) => props(el) !== was).map(([el]) => el.id);
}

describe("typing in a form of 60 fields", () => {
  test("draws again only the field", async () => {
    await open();
    expect(inputs().length).toBe(60);
    expect(await drawn(() => type(byId("field3"), "a"))).toEqual(["field3"]);
    expect(await drawn(() => type(byId("field3"), "ab"))).toEqual(["field3"]);
  });

  test("in a group, only the field of the group", async () => {
    await open();
    await click(buttonNamed("Advanced"));
    expect(await drawn(() => type(byId("advanced.color"), "blue"))).toEqual(["advanced.color"]);
  });

  test("its save draws no field again", async () => {
    const { cms } = await open();
    await type(byId("field3"), "a");
    expect(await drawn(() => tick(400))).toEqual([]);
    expect(cms.saves.length).toBe(1);
  });
});

describe("no edit is lost", () => {
  test("edits of fields that were not drawn again after the others", async () => {
    const { section } = await open(8);
    await click(buttonNamed("Advanced"));
    await type(byId("field1"), "one");
    await type(byId("advanced.color"), "blue");
    await type(byId("field8"), "eight");
    await type(byId("advanced.size"), "L");
    await type(byId("field1"), "one more");
    await tick(400);
    expect(section()).toEqual({ ...LONG, field1: "one more", field8: "eight", advanced: { color: "blue", size: "L" } });
  });

  test("a list item, then a field beside the list", async () => {
    const { section } = await open(8);
    await type(byId("field1"), "before");
    await click([...document.querySelectorAll("[data-blocks-editor] span, [data-blocks-editor] button")].findLast((e) => e.textContent!.trim() === "Second")!);
    await type(byId("items.1.label"), "Renamed");
    await type(byId("items.1.href"), "/new");
    await click(buttonNamed("Back"));
    await type(byId("field2"), "after");
    await tick(400);
    expect(section()).toEqual({ ...LONG, field1: "before", field2: "after", items: [LONG.items[0]!, { label: "Renamed", href: "/new" }] });
  });

  test("an edit on top of another person's change", async () => {
    const { cms, view, section } = await open(8);
    await type(byId("field1"), "mine");
    await tick(400);
    cms.saveAsOther("home", page({ ...LONG, field1: "mine", field2: "theirs" }));
    await act(() => view.ed().refresh());
    await tick();
    await type(byId("field3"), "mine too");
    await tick(400);
    expect(section()).toEqual({ ...LONG, field1: "mine", field2: "theirs", field3: "mine too" });
  });
});

describe("the focus when someone else's change comes in", () => {
  /** Another person saves field2; the draft is read again and the form starts again from their version. */
  async function merge(cms: FakeCms, view: Awaited<ReturnType<typeof mountContent>>, mine: Record<string, unknown> = {}) {
    await tick(600);
    cms.saveAsOther("home", page({ ...LONG, ...mine, field2: "theirs" }));
    await act(() => view.ed().refresh());
    await tick(100);
    expect(byId("field2")?.value).toBe("theirs");
  }

  test("a text field keeps the focus and the caret", async () => {
    const { cms, view } = await open(8);
    const el = byId("field3")!;
    await type(el, "hello");
    el.focus();
    el.setSelectionRange(2, 2);
    await tick(600);
    await merge(cms, view, { field3: "hello" });
    expect(byId("field3")?.value).toBe("hello");
    expect(document.activeElement?.id).toBe("field3");
    expect((document.activeElement as HTMLInputElement).selectionStart).toBe(2);
  });

  test("a rich text keeps the focus and the caret", async () => {
    const { cms, view } = await open(8);
    const rich = () => document.getElementById("about")!;
    expect(rich().isContentEditable).toBe(true);
    rich().focus();
    const r = document.createRange();
    r.setStart(rich().querySelector("p")!.firstChild!, 2);
    r.collapse(true);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(r);
    await merge(cms, view);
    await tick(50);
    expect(document.activeElement).toBe(rich());
    const sel = getSelection()!;
    expect(rich().contains(sel.anchorNode)).toBe(true);
    expect(sel.anchorOffset).toBe(2);
  });
});

describe("useDecofile", () => {
  test("keeps its identity on an edit of the open block, which it still reads; any other change makes a new one", async () => {
    const cms = new FakeCms({ home: page(LONG), shared: { ...LONG, field1: "a" }, idle: LONG }, longMeta(1));
    let ed!: EditorState;
    let decofile: Record<string, unknown> = {};
    const names = ["home", "shared", "idle"];
    const Probe = () => {
      ed = useEditor();
      decofile = useDecofile(names, "home", true);
      return null;
    };
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    end = async () => void (await act(async () => root.unmount()));
    const client = cms.client();
    await act(async () => root.render(<EditorProvider org="a" site="s" client={client} person="ana@example.com" userId="ana" children={<Probe />} />));
    for (let i = 0; i < 5; i++) await tick();
    await act(() => ed.load(["home", "shared"]));

    const first = decofile;
    await act(async () => ed.edit("home", page({ ...LONG, field1: "edited" })));
    expect(decofile).toBe(first);
    expect({ ...decofile }.home).toEqual(page({ ...LONG, field1: "edited" }));
    await tick(400);
    expect(decofile).toBe(first);

    await act(async () => ed.edit("shared", { ...LONG, field1: "b" }));
    expect(decofile).not.toBe(first);
    expect(decofile.shared).toEqual({ ...LONG, field1: "b" });

    const second = decofile;
    await act(() => ed.load(["idle"]));
    expect(decofile).not.toBe(second);
    expect(decofile.idle).toEqual(LONG);
  });
});

describe("the page picker of a site with 1,500 pages", () => {
  const pages: PickerPage[] = Array.from({ length: 1500 }, (_, i) => ({ name: `p${i}`, path: `/page-${i}`, label: `Page ${i}`, changed: false }));
  const rows = () => [...document.querySelectorAll("[cmdk-item]")].map((r) => r.getAttribute("data-value"));

  test("draws 100 rows, more on scroll, and finds any page", async () => {
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    end = async () => void (await act(async () => root.unmount()));
    const picked: string[] = [];
    await act(async () => root.render(<PagePicker pages={pages} current="p1400" label="Page 1400" path="/" onPick={(n) => picked.push(n)} onAdd={() => {}} />));
    await tick();
    await click(buttonNamed("Page"));
    expect(rows().length).toBe(100);
    // The open page is highlighted at the top, though it is far down the list.
    expect(rows()[0]).toBe("p1400");
    await act(async () => void document.querySelector("[cmdk-list]")!.dispatchEvent(new Event("scroll")));
    expect(rows().length).toBe(200);
    await type(document.querySelector("[cmdk-input]"), "page 1234");
    await tick();
    expect(rows()).toEqual(["p1234"]);
    await click(document.querySelector("[cmdk-item]"));
    expect(picked).toEqual(["p1234"]);
  });

  test("the order stays when the open page is in the first rows", () => {
    const groups = { changed: [], rest: pages };
    expect(currentInSight(groups, "p20")).toBe(groups);
    expect(currentInSight(groups, null)).toBe(groups);
  });
});
