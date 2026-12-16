// Two people save the same page: the editor's saves are conditional on the version each edit started from, against the
// CMS's real save code. Someone else's change is never lost: it is merged in, or the person chooses.
import { useDom, createRoot } from "../dom";
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { act } from "react";
import { ConflictDialog } from "../../web/editor/conflict-dialog";
import { EditorProvider, useEditor, type EditorState } from "../../web/editor/store";
import { realCms } from "../real-cms";

useDom();
setDefaultTimeout(60_000);

type Obj = Record<string, unknown>;
const hero = (title: string, sub = "Sub") => ({ __resolveType: "site/sections/Hero.tsx", title, sub, image: "a.png" });
const shelf = (title: string) => ({ __resolveType: "site/sections/Shelf.tsx", title, size: 4 });
const home = (sections: Obj[]) => ({ __resolveType: "website/pages/Page.tsx", name: "Home", path: "/", sections });
const tick = (ms = 20) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
const sections = (b: unknown) => (b as { sections: Obj[] }).sections;

let end: (() => Promise<void>) | null = null;
afterEach(async () => {
  await end?.();
  end = null;
  localStorage.clear();
});

async function open(cms: Awaited<ReturnType<typeof realCms>>, who = "usr_ana") {
  const ref: { ed: EditorState | null } = { ed: null };
  const Grab = () => ((ref.ed = useEditor()), null);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <EditorProvider org="acme" site="shop" client={cms.client(who)} person="ana@example.com">
        <Grab />
        <ConflictDialog />
      </EditorProvider>,
    ),
  );
  for (let i = 0; i < 50 && !ref.ed?.index; i++) await tick();
  const ed = () => ref.ed!;
  await act(() => ed().load(["home"]));
  await tick();
  end = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  return { ed, root };
}
/** Waits until the saves of this tab are done. */
async function settled(ed: () => EditorState) {
  for (let i = 0; i < 200; i++) {
    await tick(10);
    if (!ed().unsaved || ed().conflicts.length) return;
  }
}
/** The error `run` throws, inside act. */
async function failure(run: () => Promise<unknown>) {
  let err: unknown = null;
  await act(async () => {
    try {
      await run();
    } catch (e) {
      err = e;
    }
  });
  return err;
}
const edit = (ed: () => EditorState, f: (b: Obj) => Obj) => act(async () => ed().edit("home", f(structuredClone(ed().blocks.home!.body) as Obj)));

describe("someone else saved the page while this tab had an edit waiting", () => {
  // The bug of the 30 s read: it moved the guard of a waiting edit to their version, and the save wrote over theirs.
  for (let run = 0; run < 10; run++)
    test(`their change is kept, run ${run + 1}`, async () => {
      const cms = await realCms({ home: home([hero("Hello"), shelf("Best")]) });
      const { ed } = await open(cms);
      await edit(ed, (b) => ({ ...b, sections: [hero("Hello"), shelf(`Mine ${run}`)] }));
      await cms.saveAsOther("home", (b) => ({ ...b, sections: [hero("Theirs"), ...sections(b).slice(1)] }));
      // The index is read again while the edit waits (the reload button, a publish dialog; before: the 30 s timer).
      await act(() => ed().refresh());
      await settled(ed);
      expect(sections(await cms.body("home"))).toEqual([hero("Theirs"), shelf(`Mine ${run}`)]);
      expect(sections(ed().blocks.home!.body)).toEqual([hero("Theirs"), shelf(`Mine ${run}`)]);
      expect(ed().conflicts).toEqual([]);
    });
});

describe("the same field", () => {
  test("asks; keeping mine saves mine, conditionally", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    const { ed } = await open(cms);
    await edit(ed, (b) => ({ ...b, sections: [hero("Mine")] }));
    await cms.saveAsOther("home", (b) => ({ ...b, sections: [hero("Theirs")] }));
    await settled(ed);
    expect(ed().conflicts.length).toBe(1);
    const c = ed().conflicts[0]!;
    expect(c.merge.clashes.map((x) => [x.mine, x.theirs])).toEqual([["Mine", "Theirs"]]);
    expect(c.editor?.userId).toBe("usr_bia");
    // Paused: nothing is saved while the question is open.
    expect(sections(await cms.body("home"))).toEqual([hero("Theirs")]);
    await act(() => ed().resolveConflict("home", { [c.merge.clashes[0]!.id]: "mine" }));
    await settled(ed);
    expect(sections(await cms.body("home"))).toEqual([hero("Mine")]);
    expect(ed().unsaved).toBe(false);
  });

  test("keeping theirs saves nothing and shows theirs", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    const { ed } = await open(cms);
    await edit(ed, (b) => ({ ...b, sections: [hero("Mine")] }));
    await cms.saveAsOther("home", (b) => ({ ...b, sections: [hero("Theirs")] }));
    await settled(ed);
    const c = ed().conflicts[0]!;
    await act(() => ed().resolveConflict("home", { [c.merge.clashes[0]!.id]: "theirs" }));
    await settled(ed);
    expect(sections(ed().blocks.home!.body)).toEqual([hero("Theirs")]);
    expect(sections(await cms.body("home"))).toEqual([hero("Theirs")]);
    expect(ed().unsaved).toBe(false);
  });

  test("they save again while the question is open: a second question, nothing written over", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    const { ed } = await open(cms);
    await edit(ed, (b) => ({ ...b, sections: [hero("Mine")] }));
    await cms.saveAsOther("home", (b) => ({ ...b, sections: [hero("Theirs")] }));
    await settled(ed);
    await cms.saveAsOther("home", (b) => ({ ...b, sections: [hero("Theirs 2")] }));
    const c = ed().conflicts[0]!;
    await act(() => ed().resolveConflict("home", { [c.merge.clashes[0]!.id]: "mine" }));
    await settled(ed);
    expect(sections(await cms.body("home"))).toEqual([hero("Theirs 2")]);
    expect(ed().conflicts.length).toBe(1);
    expect(ed().conflicts[0]!.again).toBe(true);
    expect(ed().conflicts[0]!.merge.clashes[0]!.theirs).toBe("Theirs 2");
    const d = ed().conflicts[0]!;
    await act(() => ed().resolveConflict("home", { [d.merge.clashes[0]!.id]: "mine" }));
    await settled(ed);
    expect(sections(await cms.body("home"))).toEqual([hero("Mine")]);
  });
});

describe("sections added or moved by them", () => {
  test("my edit lands on my section, their new section stays", async () => {
    const cms = await realCms({ home: home([hero("Hello"), shelf("Best")]) });
    const { ed } = await open(cms);
    await edit(ed, (b) => ({ ...b, sections: [hero("Hello"), shelf("Mine")] }));
    await cms.saveAsOther("home", (b) => ({ ...b, sections: [shelf("New"), ...sections(b)] }));
    await settled(ed);
    expect(ed().conflicts).toEqual([]);
    expect(sections(await cms.body("home"))).toEqual([shelf("New"), hero("Hello"), shelf("Mine")]);
    expect(ed().blocks.home!.rev).toBe(1);
  });
});

describe("delete and edit", () => {
  test("they deleted the page I edit: asked; keeping mine brings it back", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    const { ed } = await open(cms);
    await edit(ed, (b) => ({ ...b, sections: [hero("Mine")] }));
    await cms.deleteAsOther("home");
    await settled(ed);
    const c = ed().conflicts[0]!;
    expect(c.theirs).toBeUndefined();
    await act(() => ed().resolveConflict("home", { [c.merge.clashes[0]!.id]: "mine" }));
    await settled(ed);
    expect(sections(await cms.body("home"))).toEqual([hero("Mine")]);
  });

  test("they deleted the page I edit: keeping it deleted saves nothing", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    const { ed } = await open(cms);
    await edit(ed, (b) => ({ ...b, sections: [hero("Mine")] }));
    await cms.deleteAsOther("home");
    await settled(ed);
    const c = ed().conflicts[0]!;
    await act(() => ed().resolveConflict("home", { [c.merge.clashes[0]!.id]: "theirs" }));
    await settled(ed);
    expect(await cms.body("home")).toBeUndefined();
    expect(ed().unsaved).toBe(false);
  });

  test("I delete a page they changed: refused, then deleted on a second call", async () => {
    const cms = await realCms({ home: home([hero("Hello")]), other: home([]) });
    const { ed } = await open(cms);
    await cms.saveAsOther("home", (b) => ({ ...b, sections: [hero("Theirs")] }));
    expect(await failure(() => ed().remove("home"))).toMatchObject({ code: -32002 });
    expect(sections(await cms.body("home"))).toEqual([hero("Theirs")]);
    await act(() => ed().remove("home"));
    expect(await cms.body("home")).toBeUndefined();
  });
});

describe("no edit lost", () => {
  test("offline: the save fails, the edit waits, and goes when the network is back", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    const { ed } = await open(cms);
    cms.hooks.offline = true;
    await edit(ed, (b) => ({ ...b, sections: [hero("Mine")] }));
    await tick(500);
    expect(ed().save.kind).toBe("error");
    expect(ed().unsaved).toBe(true);
    await cms.saveAsOther("home", (b) => ({ ...b, sections: [hero("Hello", "Theirs")] }));
    cms.hooks.offline = false;
    await act(async () => void dispatchEvent(new Event("online")));
    await settled(ed);
    expect(sections(await cms.body("home"))).toEqual([hero("Mine", "Theirs")]);
  });

  test("the answer of a save is lost: the edit is not saved twice over someone else", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    const { ed } = await open(cms);
    let lose = true;
    cms.hooks.beforeAnswer = (calls) => {
      if (lose && calls[0]?.method === "blocks.apply") {
        lose = false;
        throw new TypeError("Failed to fetch");
      }
    };
    await edit(ed, (b) => ({ ...b, sections: [hero("Mine")] }));
    await tick(500);
    await cms.saveAsOther("home", (b) => ({ ...b, sections: [hero(sections(b)[0]!.title as string, "Theirs")] }));
    await act(() => ed().retrySave());
    await settled(ed);
    expect(sections(await cms.body("home"))).toEqual([hero("Mine", "Theirs")]);
  });

  test("a closed tab's edit comes back and is saved with its guard", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    const first = await open(cms);
    cms.hooks.offline = true;
    await edit(first.ed, (b) => ({ ...b, sections: [hero("Mine")] }));
    await tick(400);
    await act(async () => void dispatchEvent(new Event("pagehide")));
    // The save tried on the way out fails too (still offline).
    await tick(200);
    await end!();
    end = null;
    cms.hooks.offline = false;
    await cms.saveAsOther("home", (b) => ({ ...b, sections: [hero("Theirs")] }));
    const second = await open(cms);
    await settled(second.ed);
    expect(second.ed().conflicts.length).toBe(1);
    expect(sections(await cms.body("home"))).toEqual([hero("Theirs")]);
  });

  test("publish stops while an edit is not saved", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    const { ed } = await open(cms);
    await edit(ed, (b) => ({ ...b, sections: [hero("Mine")] }));
    await cms.saveAsOther("home", (b) => ({ ...b, sections: [hero("Theirs")] }));
    expect(String(await failure(() => ed().publish("x")))).toMatch(/Choose/);
  });
});

test("nothing reads the draft on a timer", async () => {
  const cms = await realCms({ home: home([hero("Hello")]) });
  let reads = 0;
  cms.hooks.beforeAnswer = (calls) => void (reads += calls.filter((c) => c.method === "cms.index").length);
  await open(cms);
  const before = reads;
  const real = globalThis.setInterval;
  let intervals = 0;
  globalThis.setInterval = ((...a: Parameters<typeof setInterval>) => (intervals++, real(...a))) as typeof setInterval;
  await tick(1500);
  globalThis.setInterval = real;
  expect(reads).toBe(before);
  expect(intervals).toBe(0);
});

describe("the dialog", () => {
  const radio = (name: string) => [...document.querySelectorAll<HTMLElement>("[role=radio]")].find((r) => r.textContent!.includes(name))!;
  const press = (el: Element) => act(async () => void el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })));

  test("one step per field, both versions side by side, the choice saved", async () => {
    const cms = await realCms({ home: home([hero("Hello"), shelf("Best")]) });
    const { ed } = await open(cms);
    await edit(ed, (b) => ({ ...b, sections: [hero("Mine", "My sub"), shelf("Best")] }));
    await cms.saveAsOther("home", (b) => ({ ...b, sections: [hero("Theirs", "Their sub"), shelf("Best")] }));
    await settled(ed);
    await tick();
    const dialog = document.querySelector("[data-testid=conflict-dialog]")!;
    expect(dialog).toBeTruthy();
    expect(dialog.textContent).toContain("changed Hero › Title");
    expect(dialog.textContent).toContain("1 of 2");
    expect(document.querySelector("[data-testid=conflict-mine]")!.textContent).toBe("Mine");
    expect(document.querySelector("[data-testid=conflict-theirs]")!.textContent).toBe("Theirs");
    expect(radio("You").getAttribute("aria-checked")).toBe("true");
    await press(radio("Theirs"));
    await press(document.querySelector("[data-testid=conflict-primary]")!);
    expect(dialog.textContent).toContain("Hero › Sub");
    expect(dialog.textContent).toContain("Hero › Title: theirs · Hero › Sub: yours");
    await press(document.querySelector("[data-testid=conflict-primary]")!);
    await settled(ed);
    await tick();
    expect(document.querySelector("[data-testid=conflict-dialog]")).toBeNull();
    expect(sections(await cms.body("home"))).toEqual([hero("Theirs", "My sub"), shelf("Best")]);
  });
});
