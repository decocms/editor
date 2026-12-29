// The `save` flow (web/editor/perf.ts) over the CMS's real save code: one event per autosave, a conflict that waits for
// the person is `needs_input`, and nothing is sent without a sink.
import { useDom, createRoot } from "../dom";
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { act } from "react";
import { EditorProvider, useEditor, type EditorState } from "../../web/editor/store";
import { setEditorFlowSink, type EditorFlowProps } from "../../web/editor/perf";
import { realCms } from "../real-cms";

useDom();
setDefaultTimeout(60_000);

type Obj = Record<string, unknown>;
const hero = (title: string) => ({ __resolveType: "site/sections/Hero.tsx", title });
const home = (sections: Obj[]) => ({ __resolveType: "website/pages/Page.tsx", name: "Home", path: "/", sections });
const tick = (ms = 20) => act(() => new Promise<void>((r) => setTimeout(r, ms)));

let end: (() => Promise<void>) | null = null;
let sent: EditorFlowProps[] = [];
afterEach(async () => {
  await end?.();
  end = null;
  setEditorFlowSink(null);
  localStorage.clear();
});

async function open(cms: Awaited<ReturnType<typeof realCms>>) {
  const ref: { ed: EditorState | null } = { ed: null };
  const Grab = () => ((ref.ed = useEditor()), null);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <EditorProvider org="acme" site="shop" client={cms.client("usr_ana")} person="ana@example.com">
        <Grab />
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
  return ed;
}
async function settled(ed: () => EditorState) {
  for (let i = 0; i < 200; i++) {
    await tick(10);
    if (!ed().unsaved || ed().conflicts.length) return;
  }
}
const edit = (ed: () => EditorState, title: string) => act(async () => ed().edit("home", home([hero(title)])));
const saves = () => sent.filter((e) => e.flow === "save");

describe("the save flow", () => {
  test("one autosave of a burst of edits is one ok event, with no content in it", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    const ed = await open(cms);
    sent = [];
    setEditorFlowSink((d) => sent.push(d));
    await edit(ed, "A");
    await edit(ed, "AB");
    await edit(ed, "ABC ana@example.com");
    await settled(ed);
    await tick(50);
    expect(saves()).toHaveLength(1);
    expect(saves()[0]).toMatchObject({ flow: "save", outcome: "ok", backend: "v8_hosted", blocks: 1, rounds: 1, editor: "v8" });
    expect(JSON.stringify(sent)).not.toContain("ana@example.com");
    expect(JSON.stringify(sent)).not.toContain("ABC");
  });

  test("the server's share of a one-round save comes from its Server-Timing; a conflict's flow has none", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    cms.hooks.timing = 'do;desc="7 ops 140ms run 180ms";dur=420, cms;dur=455, total;dur=470';
    const ed = await open(cms);
    sent = [];
    setEditorFlowSink((d) => sent.push(d));
    await edit(ed, "Timed");
    await settled(ed);
    await tick(50);
    expect(saves().at(-1)).toMatchObject({ flow: "save", outcome: "ok", rounds: 1, server_ms: 470, do_ms: 420, do_run_ms: 180 });
    await edit(ed, "Mine");
    await cms.saveAsOther("home", (b) => ({ ...b, sections: [hero("Theirs")] }));
    await settled(ed);
    await tick(50);
    expect(saves().at(-1)).toMatchObject({ flow: "save", outcome: "needs_input" });
    expect(saves().at(-1)!.server_ms).toBeUndefined();
  });

  test("someone else changed the block: needs_input", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    const ed = await open(cms);
    sent = [];
    setEditorFlowSink((d) => sent.push(d));
    await edit(ed, "Mine");
    await cms.saveAsOther("home", (b) => ({ ...b, sections: [hero("Theirs")] }));
    await settled(ed);
    await tick(50);
    expect(ed().conflicts.map((c) => c.name)).toEqual(["home"]);
    expect(saves().at(-1)).toMatchObject({ flow: "save", outcome: "needs_input" });
  });

  test("a save after this tab's publish goes in one round: the publish moved the guard, nothing is refused", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    cms.hooks.timing = 'do;desc="7 ops 140ms run 180ms";dur=420, cms;dur=455, total;dur=470';
    const ed = await open(cms);
    await edit(ed, "Published");
    await settled(ed);
    await tick(50);
    await act(async () => void (await ed().publish("")));
    await tick(50);
    sent = [];
    setEditorFlowSink((d) => sent.push(d));
    await edit(ed, "After");
    await settled(ed);
    await tick(50);
    expect(ed().conflicts).toEqual([]);
    expect(await cms.body("home")).toMatchObject({ sections: [{ title: "After" }] });
    const e = saves().at(-1)!;
    expect(e).toMatchObject({ flow: "save", outcome: "ok", rounds: 1, server_ms: 470 });
    expect(e.rebase_reason).toBeUndefined();
    expect(e.reconcile_read_ms).toBeUndefined();
  });

  test("a save after another tab published the draft is refused (the draft no longer holds the block), rebased and saved again", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    cms.hooks.timing = 'do;desc="7 ops 140ms run 180ms wait 3ms";dur=420, cms;dur=455, total;dur=470';
    const ed = await open(cms);
    await edit(ed, "Published");
    await settled(ed);
    await tick(50);
    // Not this tab's publish: it does not know the draft was emptied.
    await cms.client("usr_ana").publish("ana-1", "");
    sent = [];
    setEditorFlowSink((d) => sent.push(d));
    await edit(ed, "After");
    await settled(ed);
    await tick(50);
    expect(ed().conflicts).toEqual([]);
    expect(await cms.body("home")).toMatchObject({ sections: [{ title: "After" }] });
    const e = saves().at(-1)!;
    expect(e).toMatchObject({ flow: "save", outcome: "ok", rounds: 2, rebase_reason: "draft_emptied", server_timing: "present", last_server_ms: 470, last_do_ms: 420, last_do_run_ms: 180, last_do_ops: 7, last_do_r2_ms: 140, last_do_wait_ms: 3 });
    expect(e.first_round_ms).toBeNumber();
    expect(e.rebase_ms).toBeNumber();
    expect(e.reconcile_read_ms).toBeNumber();
    expect(e.first_round_ms as number).toBeLessThanOrEqual(e.duration_ms as number);
    expect(e.rebase_ms as number).toBeLessThanOrEqual(e.duration_ms as number);
    // The plain keys stay for flows of one round.
    expect(e.server_ms).toBeUndefined();
    expect(e.do_run_ms).toBeUndefined();
  });

  test("a rebased save whose last answer has no Server-Timing says so", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    const ed = await open(cms);
    await edit(ed, "Published");
    await settled(ed);
    await tick(50);
    await cms.client("usr_ana").publish("ana-1", "");
    sent = [];
    setEditorFlowSink((d) => sent.push(d));
    await edit(ed, "After");
    await settled(ed);
    await tick(50);
    const e = saves().at(-1)!;
    expect(e).toMatchObject({ outcome: "ok", rounds: 2, rebase_reason: "draft_emptied", server_timing: "absent" });
    expect(Object.keys(e).filter((k) => k.startsWith("last_"))).toEqual([]);
  });

  test("a save of one round with no conflict carries none of the conflict props", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    cms.hooks.timing = 'do;desc="7 ops 140ms run 180ms";dur=420, cms;dur=455, total;dur=470';
    const ed = await open(cms);
    sent = [];
    setEditorFlowSink((d) => sent.push(d));
    await edit(ed, "Timed");
    await settled(ed);
    await tick(50);
    const e = saves().at(-1)!;
    expect(e).toMatchObject({ outcome: "ok", rounds: 1, server_ms: 470, do_ms: 420, do_run_ms: 180, do_ops: 7, do_r2_ms: 140 });
    for (const k of ["rebase_reason", "first_round_ms", "rebase_ms", "reconcile_read_ms", "server_timing"]) expect(e[k]).toBeUndefined();
    expect(Object.keys(e).filter((k) => k.startsWith("last_"))).toEqual([]);
  });

  test("someone else's change: other_writer, and the refused round's time", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    const ed = await open(cms);
    sent = [];
    setEditorFlowSink((d) => sent.push(d));
    await edit(ed, "Mine");
    await cms.saveAsOther("home", (b) => ({ ...b, sections: [hero("Theirs")] }));
    await settled(ed);
    await tick(50);
    const e = saves().at(-1)!;
    expect(e).toMatchObject({ outcome: "needs_input", rounds: 1, rebase_reason: "other_writer", reconcile_read_ms: 0 });
    expect(e.first_round_ms).toBeNumber();
    expect(e.server_timing).toBeUndefined();
  });

  test("a save whose answer was lost, then a newer edit: own_lost_answer", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    const ed = await open(cms);
    // The first save lands, and its answer never comes back.
    let lose = true;
    cms.hooks.beforeAnswer = (calls) => {
      if (lose && calls.some((c) => c.method === "blocks.apply")) {
        lose = false;
        throw new TypeError("Failed to fetch");
      }
    };
    await edit(ed, "Landed");
    await settled(ed);
    await tick(50);
    expect(await cms.body("home")).toMatchObject({ sections: [{ title: "Landed" }] });
    sent = [];
    setEditorFlowSink((d) => sent.push(d));
    await edit(ed, "Newer");
    await settled(ed);
    await tick(50);
    expect(saves().at(-1)).toMatchObject({ rebase_reason: "own_lost_answer", rounds: 1 });
  });

  test("no sink: an autosave sends nothing", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    const ed = await open(cms);
    sent = [];
    await edit(ed, "Quiet");
    await settled(ed);
    expect(sent).toHaveLength(0);
  });
});

describe("the publish call (the `publish` flow's timing)", () => {
  test("answers with the save that waited, the call and its Server-Timing; the changes are read after, not waited for", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    const ed = await open(cms);
    await edit(ed, "Published");
    await settled(ed);
    await tick(50);
    cms.hooks.timing = 'do;desc="12 ops 360ms run 700ms";dur=760, cms;dur=800, total;dur=820';
    // The changes read after the publish hangs until released: the publish answers anyway.
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    cms.hooks.beforeAnswer = (calls) => (calls.some((c) => c.method === "changes.list") ? held : undefined);
    let r: Awaited<ReturnType<EditorState["publish"]>> | null = null;
    await act(async () => void (r = await ed().publish("")));
    expect(r).toMatchObject({ purgeFailed: false, timing: { server_ms: 820, do_ms: 760, do_run_ms: 700, do_ops: 12, do_r2_ms: 360 } });
    expect(r!.revision).toBeString();
    expect(r!.timing.settle_ms).toBeNumber();
    expect(r!.timing.publish_ms).toBeNumber();
    expect(Object.keys(ed().changes ?? {})).toEqual(["home"]);
    release();
    cms.hooks.beforeAnswer = undefined;
    for (let i = 0; i < 50 && Object.keys(ed().changes ?? {}).length; i++) await tick();
    expect(ed().changes).toEqual({});
    expect(((await cms.live("home")) as { sections: Obj[] }).sections.map((s) => s.title)).toEqual(["Published"]);
  });
  test("an edit saved while the read after the publish is out stays: the older read does not replace it", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    const ed = await open(cms);
    await edit(ed, "Published");
    await settled(ed);
    await tick(50);
    // Only the read after the publish hangs (index + changes, no write in it); the save's own answer goes through.
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    let holding = true;
    cms.hooks.beforeAnswer = (calls) =>
      holding && calls.some((c) => c.method === "changes.list") && !calls.some((c) => c.method === "blocks.apply") ? ((holding = false), held) : undefined;
    await act(async () => void (await ed().publish("")));
    await edit(ed, "After");
    await settled(ed);
    await tick(50);
    expect(Object.keys(ed().changes ?? {})).toEqual(["home"]);
    release();
    cms.hooks.beforeAnswer = undefined;
    await tick(200);
    expect(Object.keys(ed().changes ?? {})).toEqual(["home"]);
    expect(ed().blocks.home).toBeDefined();
    expect(((ed().blocks.home!.body as { sections: Obj[] }).sections).map((s) => s.title)).toEqual(["After"]);
    expect(ed().index!.entries.home!.version).toBe(ed().blocks.home!.version);
  });
});

describe("the first save after this tab's publish", () => {
  const footer = (text: string) => ({ __resolveType: "site/sections/Footer.tsx", text });
  /**
   * Publishes, and runs `during` while the publish is between its read of the draft and going live. `before`: while the
   * publish is sent but has not read the draft yet (what `during` saves goes live, and the publish can empty the draft).
   */
  async function publishWith(cms: Awaited<ReturnType<typeof realCms>>, ed: () => EditorState, during: () => Promise<void>, at: "before" | "during" = "during") {
    let reached = () => {};
    const atStep = new Promise<void>((r) => (reached = r));
    let go = () => {};
    const gate = new Promise<void>((r) => (go = r));
    const wait = async () => {
      reached();
      await gate;
    };
    if (at === "before") cms.hooks.beforePublish = wait;
    else cms.hooks.beforeLatestWrite = (attempt) => (attempt === 1 ? wait() : Promise.resolve());
    let done: Promise<unknown> = Promise.resolve();
    await act(async () => void (done = ed().publish("")));
    await atStep;
    await during();
    go();
    await act(async () => void (await done));
    cms.hooks.beforeLatestWrite = undefined;
    cms.hooks.beforePublish = undefined;
    await tick(50);
  }
  /** Holds this tab's refreshes (reads with `changes.list`, no write) until `release`; `onIndex` runs on a bare `cms.index`. */
  function hold(cms: Awaited<ReturnType<typeof realCms>>, onIndex?: () => void) {
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    let holding = true;
    const saves: Array<{ ifMatch?: Obj; ifLive?: Obj }> = [];
    cms.hooks.beforeAnswer = (calls) => {
      for (const c of calls) if (c.method === "blocks.apply") saves.push(c.params as { ifMatch?: Obj; ifLive?: Obj });
      if (calls.length === 1 && calls[0]!.method === "cms.index") onIndex?.();
      return holding && calls.some((c) => c.method === "changes.list") && !calls.some((c) => c.method === "blocks.apply") ? gate : undefined;
    };
    return {
      /** The guards of each save sent meanwhile (anyone's: empty it before the one to look at). */
      saves,
      release: () => {
        holding = false;
        release();
        cms.hooks.beforeAnswer = undefined;
      },
    };
  }
  async function editAndSave(ed: () => EditorState, title: string) {
    sent = [];
    setEditorFlowSink((d) => sent.push(d));
    await edit(ed, title);
    await settled(ed);
    await tick(50);
    return saves().at(-1)!;
  }

  test("a save of this tab that landed after the publish read the draft keeps its own guard", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    const ed = await open(cms);
    await edit(ed, "Published");
    await settled(ed);
    await tick(50);
    await publishWith(cms, ed, async () => {
      await edit(ed, "During");
      await settled(ed);
      await tick(50);
    });
    // The publish took the value it read; the save during it stays in the draft.
    expect(((await cms.live("home")) as { sections: Obj[] }).sections.map((s) => s.title)).toEqual(["Published"]);
    expect(await cms.body("home")).toMatchObject({ sections: [{ title: "During" }] });
    const e = await editAndSave(ed, "After");
    expect(e).toMatchObject({ outcome: "ok", rounds: 1 });
    expect(e.rebase_reason).toBeUndefined();
    expect(await cms.body("home")).toMatchObject({ sections: [{ title: "After" }] });
  });

  test("someone saves the block into the draft after the publish: still a conflict, asked", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    const ed = await open(cms);
    await edit(ed, "Published");
    await settled(ed);
    await tick(50);
    await act(async () => void (await ed().publish("")));
    await tick(50);
    await cms.saveAsOther("home", (b) => ({ ...b, sections: [hero("Theirs")] }));
    const e = await editAndSave(ed, "Mine");
    expect(ed().conflicts.map((c) => c.name)).toEqual(["home"]);
    expect(e).toMatchObject({ outcome: "needs_input", rebase_reason: "other_writer" });
    expect(await cms.body("home")).toMatchObject({ sections: [{ title: "Theirs" }] });
  });

  test("another draft publishes the block after this publish: still a conflict, asked", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    const ed = await open(cms);
    await edit(ed, "Published");
    await settled(ed);
    await tick(50);
    await act(async () => void (await ed().publish("")));
    await tick(50);
    await cms.publishAsOther("home", (b) => ({ ...b, sections: [hero("Theirs")] }));
    const e = await editAndSave(ed, "Mine");
    expect(ed().conflicts.map((c) => c.name)).toEqual(["home"]);
    expect(e).toMatchObject({ outcome: "needs_input", rebase_reason: "live_moved" });
    expect(((await cms.live("home")) as { sections: Obj[] }).sections.map((s) => s.title)).toEqual(["Theirs"]);
  });

  test("a publish that could not empty the whole draft: the blocks it emptied save in one round, the other keeps their change", async () => {
    const cms = await realCms({ home: home([hero("Hello")]), footer: footer("Old") });
    const ed = await open(cms);
    await act(() => ed().load(["footer"]));
    await tick();
    await act(async () => ed().edit("footer", footer("Mine")));
    await edit(ed, "Published");
    await settled(ed);
    await tick(50);
    // Someone saves the footer while the publish runs: its copy stays in the draft (draftEmptied: false).
    await publishWith(cms, ed, () => cms.saveAsOther("footer", () => footer("Theirs")));
    expect(await cms.body("footer")).toEqual(footer("Theirs"));
    const e = await editAndSave(ed, "After");
    expect(e).toMatchObject({ outcome: "ok", rounds: 1 });
    expect(e.rebase_reason).toBeUndefined();
    // The footer's guard was not moved: the read after the publish found their change, and the tab shows it now.
    await act(() => ed().load(["footer"]));
    await tick(50);
    expect(ed().blocks.footer?.body).toEqual(footer("Theirs"));
    expect(ed().conflicts).toEqual([]);
  });

  test("someone saves a block into the draft while the publish runs: the read after the publish leaves its guard, and this tab's edit is asked, not overwritten", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    const ed = await open(cms);
    await edit(ed, "Published");
    await settled(ed);
    await tick(50);
    // The publish cannot empty the draft (their copy stays): the guard is decided by the draft's index read after it
    // (`cms.index` alone), and that read answers before the edit. The refresh (with `changes.list`) is held until the
    // save went, so the form keeps the body this tab edits, as a person typing meanwhile would.
    let indexRead = () => {};
    const afterRead = new Promise<void>((r) => (indexRead = r));
    const refresh = hold(cms, indexRead);
    await publishWith(cms, ed, () => cms.saveAsOther("home", (b) => ({ ...b, sections: [hero("Theirs")] })));
    expect(cms.hooks.lastPublish?.draftEmptied).toBe(false);
    await afterRead;
    await tick(50);
    refresh.saves.length = 0;
    const e = await editAndSave(ed, "Mine");
    refresh.release();
    await tick(50);
    // The guard it left: the draft's version this tab saved (still in the draft), not moved to live's.
    expect(typeof refresh.saves[0]?.ifMatch?.home).toBe("string");
    expect(refresh.saves).toHaveLength(1);
    expect(refresh.saves[0]?.ifLive).toBeUndefined();
    expect(ed().conflicts.map((c) => c.name)).toEqual(["home"]);
    expect(e).toMatchObject({ outcome: "needs_input", rebase_reason: "other_writer" });
    expect(await cms.body("home")).toMatchObject({ sections: [{ title: "Theirs" }] });
  });

  test("someone saves the block between this tab's last save and the publish: theirs goes live, this tab's next save is asked, not overwritten", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    const ed = await open(cms);
    await edit(ed, "Published");
    await settled(ed);
    await tick(50);
    cms.hooks.beforePublish = () => cms.saveAsOther("home", (b) => ({ ...b, sections: [hero("Theirs")] }));
    // The refresh after the publish is held until the save went: the form keeps the body this tab edits.
    const refresh = hold(cms);
    await act(async () => void (await ed().publish("")));
    cms.hooks.beforePublish = undefined;
    await tick(50);
    // The publish read the draft after their save: their version went live and the whole draft was emptied, so this
    // tab's guard moved at once to "not in the draft, live is the version I saved".
    expect(cms.hooks.lastPublish?.draftEmptied).toBe(true);
    expect(((await cms.live("home")) as { sections: Obj[] }).sections.map((s) => s.title)).toEqual(["Theirs"]);
    // Live moved since that version: the save is refused and asked.
    refresh.saves.length = 0;
    const e = await editAndSave(ed, "Mine");
    refresh.release();
    await tick(50);
    expect(refresh.saves).toHaveLength(1);
    expect(refresh.saves[0]).toMatchObject({ ifMatch: { home: null } });
    expect(typeof refresh.saves[0]?.ifLive?.home).toBe("string");
    expect(ed().conflicts.map((c) => c.name)).toEqual(["home"]);
    expect(e).toMatchObject({ outcome: "needs_input", rebase_reason: "live_moved" });
    expect(((await cms.live("home")) as { sections: Obj[] }).sections.map((s) => s.title)).toEqual(["Theirs"]);
    // Nothing of this tab was written: the block reads as live's (theirs).
    expect(await cms.body("home")).toMatchObject({ sections: [{ title: "Theirs" }] });
  });

  test("a failed publish leaves the guards as they were", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    const ed = await open(cms);
    await edit(ed, "Saved");
    await settled(ed);
    await tick(50);
    cms.hooks.publishFails = 500;
    let failed: unknown = null;
    await act(async () => void (await ed().publish("").catch((err) => (failed = err))));
    expect(failed).not.toBeNull();
    await tick(50);
    // The draft still holds the block at the version this tab saved: the guard is that version.
    const e = await editAndSave(ed, "After");
    expect(e).toMatchObject({ outcome: "ok", rounds: 1 });
    expect(e.rebase_reason).toBeUndefined();
    expect(((await cms.live("home")) as { sections: Obj[] }).sections.map((s) => s.title)).toEqual(["Hello"]);
  });

  test("discarding a change saved after the publish goes back to what was published", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    const ed = await open(cms);
    await edit(ed, "Published");
    await settled(ed);
    await tick(50);
    await act(async () => void (await ed().publish("")));
    await tick(50);
    expect((await editAndSave(ed, "After")).rounds).toBe(1);
    for (let i = 0; i < 50 && !ed().changes?.home; i++) await tick();
    await act(() => ed().discardChanges(["home"]));
    await tick(50);
    expect(ed().changes).toEqual({});
    expect(await cms.body("home")).toMatchObject({ sections: [{ title: "Published" }] });
    await act(() => ed().load(["home"]));
    await tick(50);
    const e = await editAndSave(ed, "Again");
    expect(e).toMatchObject({ outcome: "ok", rounds: 1 });
    expect(e.rebase_reason).toBeUndefined();
  });

  test("the whole draft emptied, and a save of this tab answered during the publish: its guard is that answer's, not moved", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    const ed = await open(cms);
    await edit(ed, "Published");
    await settled(ed);
    await tick(50);
    // The save lands before the publish reads the draft and answers while the publish runs: the publish takes it and
    // empties the whole draft, but this tab's guard is now that save's version, not the one the publish left with.
    const refresh = hold(cms);
    await publishWith(
      cms,
      ed,
      async () => {
        await edit(ed, "During");
        await settled(ed);
        await tick(50);
      },
      "before",
    );
    expect(cms.hooks.lastPublish?.draftEmptied).toBe(true);
    expect(((await cms.live("home")) as { sections: Obj[] }).sections.map((s) => s.title)).toEqual(["During"]);
    refresh.saves.length = 0;
    await editAndSave(ed, "After");
    refresh.release();
    await tick(50);
    // Not moved to "live is the version before that save": live holds the save's version, not that one.
    expect(typeof refresh.saves[0]?.ifMatch?.home).toBe("string");
    expect(refresh.saves[0]?.ifLive).toBeUndefined();
    expect(ed().conflicts).toEqual([]);
    expect(await cms.body("home")).toMatchObject({ sections: [{ title: "After" }] });
  });

  test("a save of this tab still out when the publish answers: its guard is not moved", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    const ed = await open(cms);
    await edit(ed, "Published");
    await settled(ed);
    await tick(50);
    // The save lands before the publish reads the draft (the publish takes it, draftEmptied: true). Its answer waits
    // until the publish answered, then it is lost: the guard stays as the save left it, and no answer replaces it.
    let sentSave = () => {};
    const out = new Promise<void>((r) => (sentSave = r));
    let answer = () => {};
    const answerGate = new Promise<void>((r) => (answer = r));
    let lost = true;
    const saves: Array<{ ifMatch?: Obj; ifLive?: Obj }> = [];
    cms.hooks.beforeAnswer = async (calls) => {
      const apply = calls.find((c) => c.method === "blocks.apply");
      if (!apply) return;
      saves.push(apply.params as { ifMatch?: Obj; ifLive?: Obj });
      if (!lost) return;
      lost = false;
      sentSave();
      await answerGate;
      throw new TypeError("Failed to fetch");
    };
    await publishWith(
      cms,
      ed,
      async () => {
        await edit(ed, "During");
        await out;
      },
      "before",
    );
    expect(cms.hooks.lastPublish?.draftEmptied).toBe(true);
    answer();
    await tick(50);
    saves.length = 0;
    await act(() => ed().retrySave());
    await settled(ed);
    await tick(50);
    cms.hooks.beforeAnswer = undefined;
    // The save sent again keeps the guard it had (the draft's version), not "not in the draft, live is that version".
    expect(saves.length).toBeGreaterThan(0);
    expect(typeof saves[0]?.ifMatch?.home).toBe("string");
    expect(saves[0]?.ifLive).toBeUndefined();
    expect(ed().conflicts).toEqual([]);
    expect(await cms.body("home")).toMatchObject({ sections: [{ title: "During" }] });
  });

  test("someone saves the same body into the draft while the publish runs: the draft still holds it, so its guard stays the draft's", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    const ed = await open(cms);
    await edit(ed, "Published");
    await settled(ed);
    await tick(50);
    // Their save changes the block, then saves it back: the draft holds the version this tab saved (versions are hashes
    // of the body), and it is live too. Only `idx.draft` tells that the draft still holds it.
    let indexRead = () => {};
    const afterRead = new Promise<void>((r) => (indexRead = r));
    const refresh = hold(cms, indexRead);
    await publishWith(cms, ed, async () => {
      await cms.saveAsOther("home", (b) => ({ ...b, sections: [hero("Theirs")] }));
      await cms.saveAsOther("home", (b) => ({ ...b, sections: [hero("Published")] }));
    });
    expect(cms.hooks.lastPublish?.draftEmptied).toBe(false);
    await afterRead;
    await tick(50);
    refresh.saves.length = 0;
    const e = await editAndSave(ed, "Mine");
    refresh.release();
    await tick(50);
    expect(typeof refresh.saves[0]?.ifMatch?.home).toBe("string");
    expect(refresh.saves[0]?.ifLive).toBeUndefined();
    expect(e).toMatchObject({ outcome: "ok", rounds: 1 });
    expect(await cms.body("home")).toMatchObject({ sections: [{ title: "Mine" }] });
  });

  test("a publish that could not empty the whole draft took someone's newer body of a block: that block's guard is not moved to live", async () => {
    const cms = await realCms({ home: home([hero("Hello")]), footer: footer("Old") });
    const ed = await open(cms);
    await act(() => ed().load(["footer"]));
    await tick();
    await act(async () => ed().edit("footer", footer("Mine")));
    await edit(ed, "Published");
    await settled(ed);
    await tick(50);
    // Before the publish reads the draft, someone saves home: live gets their body, not the version this tab saved.
    // While it runs, someone saves the footer: draftEmptied is false, and the draft's index decides for home.
    cms.hooks.beforePublish = () => cms.saveAsOther("home", (b) => ({ ...b, sections: [hero("Theirs")] }));
    let indexRead = () => {};
    const afterRead = new Promise<void>((r) => (indexRead = r));
    const refresh = hold(cms, indexRead);
    await publishWith(cms, ed, () => cms.saveAsOther("footer", () => footer("Theirs")));
    cms.hooks.beforePublish = undefined;
    expect(cms.hooks.lastPublish?.draftEmptied).toBe(false);
    expect(((await cms.live("home")) as { sections: Obj[] }).sections.map((s) => s.title)).toEqual(["Theirs"]);
    await afterRead;
    await tick(50);
    refresh.saves.length = 0;
    const e = await editAndSave(ed, "Mine");
    refresh.release();
    await tick(50);
    // Live does not hold the version this tab saved: no `ifLive` with it.
    expect(typeof refresh.saves[0]?.ifMatch?.home).toBe("string");
    expect(refresh.saves[0]?.ifLive).toBeUndefined();
    expect(ed().conflicts.map((c) => c.name)).toEqual(["home"]);
    expect(e).toMatchObject({ outcome: "needs_input" });
    expect(e.rebase_reason).not.toBe("live_moved");
  });

  test("a publish answer without draftEmptied counts as false: the draft's index decides", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    const ed = await open(cms);
    await edit(ed, "Published");
    await settled(ed);
    await tick(50);
    let indexRead = () => {};
    const afterRead = new Promise<void>((r) => (indexRead = r));
    const refresh = hold(cms, indexRead);
    cms.hooks.noDraftEmptied = true;
    await publishWith(cms, ed, () => cms.saveAsOther("home", (b) => ({ ...b, sections: [hero("Theirs")] })));
    expect(cms.hooks.lastPublish?.draftEmptied).toBe(false);
    await afterRead;
    await tick(50);
    refresh.saves.length = 0;
    const e = await editAndSave(ed, "Mine");
    refresh.release();
    await tick(50);
    // Their copy is in the draft: the guard stays the draft's version this tab saved, not moved at once.
    expect(typeof refresh.saves[0]?.ifMatch?.home).toBe("string");
    expect(refresh.saves[0]?.ifLive).toBeUndefined();
    expect(ed().conflicts.map((c) => c.name)).toEqual(["home"]);
    expect(e).toMatchObject({ outcome: "needs_input", rebase_reason: "other_writer" });
    expect(await cms.body("home")).toMatchObject({ sections: [{ title: "Theirs" }] });
  });
});
