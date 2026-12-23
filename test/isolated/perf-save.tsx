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

  test("no sink: an autosave sends nothing", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    const ed = await open(cms);
    sent = [];
    await edit(ed, "Quiet");
    await settled(ed);
    expect(sent).toHaveLength(0);
  });
});
