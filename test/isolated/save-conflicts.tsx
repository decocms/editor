// Two people save the same page: the editor's saves are conditional on the version each edit started from, against the
// CMS's real save code. Someone else's change is never lost or merged: a change of the same block by someone else is a
// question about the whole block (keep mine, or keep theirs).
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
      <EditorProvider org="acme" site="shop" client={cms.client(who)} person="ana@example.com" userId="ana">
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
  for (let run = 0; run < 5; run++)
    test(`their change is not written over, run ${run + 1}`, async () => {
      const cms = await realCms({ home: home([hero("Hello"), shelf("Best")]) });
      const { ed } = await open(cms);
      await edit(ed, (b) => ({ ...b, sections: [hero("Hello"), shelf(`Mine ${run}`)] }));
      await cms.saveAsOther("home", (b) => ({ ...b, sections: [hero("Theirs"), ...sections(b).slice(1)] }));
      // The index is read again while the edit waits (the reload button, a publish dialog; before: the 30 s timer).
      await act(() => ed().refresh());
      await settled(ed);
      expect(sections(await cms.body("home"))).toEqual([hero("Theirs"), shelf("Best")]);
      expect(ed().conflicts.map((c) => c.name)).toEqual(["home"]);
    });
});

describe("the same block, other fields: a question, never a merge", () => {
  test("keeping mine saves my whole block, conditionally", async () => {
    const cms = await realCms({ home: home([hero("Hello"), shelf("Best")]) });
    const { ed } = await open(cms);
    await edit(ed, (b) => ({ ...b, sections: [hero("Mine"), shelf("Best")] }));
    await cms.saveAsOther("home", (b) => ({ ...b, sections: [hero("Hello"), shelf("Theirs")] }));
    await settled(ed);
    const c = ed().conflicts[0]!;
    expect(c.differences.map((d) => [d.mine, d.theirs])).toEqual([["Mine", "Hello"], ["Best", "Theirs"]]);
    // Paused: nothing is saved while the question is open.
    expect(sections(await cms.body("home"))).toEqual([hero("Hello"), shelf("Theirs")]);
    await act(() => ed().resolveConflict("home", "mine"));
    await settled(ed);
    expect(sections(await cms.body("home"))).toEqual([hero("Mine"), shelf("Best")]);
    expect(ed().unsaved).toBe(false);
  });

  test("keeping theirs saves nothing and shows theirs", async () => {
    const cms = await realCms({ home: home([hero("Hello"), shelf("Best")]) });
    const { ed } = await open(cms);
    await edit(ed, (b) => ({ ...b, sections: [hero("Mine"), shelf("Best")] }));
    await cms.saveAsOther("home", (b) => ({ ...b, sections: [shelf("New"), ...sections(b)] }));
    await settled(ed);
    await act(() => ed().resolveConflict("home", "theirs"));
    await settled(ed);
    expect(sections(ed().blocks.home!.body)).toEqual([shelf("New"), hero("Hello"), shelf("Best")]);
    expect(sections(await cms.body("home"))).toEqual([shelf("New"), hero("Hello"), shelf("Best")]);
    expect(ed().unsaved).toBe(false);
  });

  test("they save again while the question is open: a second question, nothing written over", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    const { ed } = await open(cms);
    await edit(ed, (b) => ({ ...b, sections: [hero("Mine")] }));
    await cms.saveAsOther("home", (b) => ({ ...b, sections: [hero("Theirs")] }));
    await settled(ed);
    await cms.saveAsOther("home", (b) => ({ ...b, sections: [hero("Theirs 2")] }));
    await act(() => ed().resolveConflict("home", "mine"));
    await settled(ed);
    expect(sections(await cms.body("home"))).toEqual([hero("Theirs 2")]);
    expect(ed().conflicts.length).toBe(1);
    expect(ed().conflicts[0]!.again).toBe(true);
    expect(sections(ed().conflicts[0]!.theirs)).toEqual([hero("Theirs 2")]);
    await act(() => ed().resolveConflict("home", "mine"));
    await settled(ed);
    expect(sections(await cms.body("home"))).toEqual([hero("Mine")]);
  });

  test("an edit made while the question is open is the version kept", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    const { ed } = await open(cms);
    await edit(ed, (b) => ({ ...b, sections: [hero("Mine")] }));
    await cms.saveAsOther("home", (b) => ({ ...b, sections: [hero("Theirs")] }));
    await settled(ed);
    await edit(ed, (b) => ({ ...b, sections: [hero("Mine, later")] }));
    await tick(500);
    // Autosave waits for the answer.
    expect(sections(await cms.body("home"))).toEqual([hero("Theirs")]);
    await act(() => ed().resolveConflict("home", "mine"));
    await settled(ed);
    expect(sections(await cms.body("home"))).toEqual([hero("Mine, later")]);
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
    await act(() => ed().resolveConflict("home", "mine"));
    await settled(ed);
    expect(sections(await cms.body("home"))).toEqual([hero("Mine")]);
  });

  test("they deleted the page I edit: keeping it deleted saves nothing", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    const { ed } = await open(cms);
    await edit(ed, (b) => ({ ...b, sections: [hero("Mine")] }));
    await cms.deleteAsOther("home");
    await settled(ed);
    expect(ed().conflicts.length).toBe(1);
    await act(() => ed().resolveConflict("home", "theirs"));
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
    // Their change is not written over: the whole block is asked.
    expect(sections(await cms.body("home"))).toEqual([hero("Hello", "Theirs")]);
    expect(ed().conflicts.length).toBe(1);
    await act(() => ed().resolveConflict("home", "mine"));
    await settled(ed);
    expect(sections(await cms.body("home"))).toEqual([hero("Mine")]);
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
    // My first save landed; their change on top of it stays, and the retry asks instead of writing over it.
    expect(sections(await cms.body("home"))).toEqual([hero("Mine", "Theirs")]);
    expect(ed().conflicts.length).toBe(1);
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

  test("a block both changed: one step, nothing chosen, the whole block of one side; then review and save", async () => {
    const cms = await realCms({ home: home([hero("Hello"), shelf("Best")]) });
    const { ed } = await open(cms);
    await edit(ed, (b) => ({ ...b, sections: [hero("Mine", "My sub"), shelf("Best")] }));
    await cms.saveAsOther("home", (b) => ({ ...b, sections: [hero("Theirs", "Their sub"), shelf("Best")] }));
    await settled(ed);
    await tick();
    const dialog = document.querySelector("[data-testid=conflict-dialog]")!;
    expect(dialog.textContent).toContain("changed “Home” while you were editing");
    expect(dialog.textContent).toContain("Block 1 of 1");
    expect(dialog.textContent).toContain("Hero › Title");
    expect(dialog.textContent).toContain("Hero › Sub");
    expect(dialog.textContent).toContain("the whole block");
    expect(document.querySelector("[data-testid=conflict-mine]")!.textContent).toContain("My sub");
    expect(document.querySelector("[data-testid=conflict-theirs]")!.textContent).toContain("Their sub");
    // Nothing is chosen for the person: no "keep mine" by default.
    expect([...document.querySelectorAll("[role=radio]")].map((r) => r.getAttribute("aria-checked"))).toEqual(["false", "false"]);
    expect(document.querySelector<HTMLButtonElement>("[data-testid=conflict-primary]")!.disabled).toBe(true);
    await press(radio("Use"));
    await press([...document.querySelectorAll<HTMLElement>("[role=radio]")][1]!);
    await press(document.querySelector("[data-testid=conflict-primary]")!);
    expect(document.querySelector("[data-testid=conflict-review]")).not.toBeNull();
    await press(document.querySelector("[data-testid=conflict-primary]")!);
    await settled(ed);
    await tick();
    expect(document.querySelector("[data-testid=conflict-dialog]")).toBeNull();
    expect(sections(await cms.body("home"))).toEqual([hero("Theirs", "Their sub"), shelf("Best")]);
    expect(sections(ed().blocks.home!.body)).toEqual([hero("Theirs", "Their sub"), shelf("Best")]);
  });

  test("block by block: the block only they changed comes with their version; mine stays for the one I chose", async () => {
    const cms = await realCms({ home: home([hero("Hello"), shelf("Best")]) });
    const { ed } = await open(cms);
    await edit(ed, (b) => ({ ...b, sections: [hero("Mine", "My sub"), shelf("Best")] }));
    await cms.saveAsOther("home", (b) => ({ ...b, sections: [hero("Theirs", "Their sub"), shelf("Their shelf")] }));
    await settled(ed);
    await tick();
    await press(radio("Use mine"));
    await press(document.querySelector("[data-testid=conflict-primary]")!);
    const review = document.querySelector("[data-testid=conflict-review]")!;
    expect(review.textContent).toContain("You both changed it");
    expect(review.textContent).toContain("Only");
    await press(document.querySelector("[data-testid=conflict-primary]")!);
    await settled(ed);
    await tick();
    expect(document.querySelector("[data-testid=conflict-dialog]")).toBeNull();
    expect(sections(await cms.body("home"))).toEqual([hero("Mine", "My sub"), shelf("Their shelf")]);
  });
});
