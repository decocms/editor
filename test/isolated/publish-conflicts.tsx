// Two drafts change the same page and both publish: the second publish must not overwrite the first one's change
// unseen, and is never merged: the same block is a question about the whole block. Different blocks publish freely.
// Against the CMS's real save and publish code.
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

const publish = (ed: () => EditorState) => failure(() => ed().publish(""));

const footer = (text: string) => ({ __resolveType: "site/sections/Footer.tsx", text });

describe("another draft published the page since this draft changed it", () => {
  test("other values of the same block: still a question, nothing merged; keeping mine publishes mine whole", async () => {
    const cms = await realCms({ home: home([hero("Hello"), shelf("Best")]) });
    const { ed } = await open(cms);
    await edit(ed, (b) => ({ ...b, sections: [hero("Mine"), shelf("Best")] }));
    await settled(ed);
    await cms.publishAsOther("home", (b) => ({ ...b, sections: [hero("Hello"), shelf("Theirs")] }));
    expect(((await publish(ed)) as { code?: string } | null)?.code).toBe("publish_conflict");
    expect(sections(await cms.live("home"))).toEqual([hero("Hello"), shelf("Theirs")]);
    const c = ed().conflicts[0]!;
    expect(c.publish).toBe(true);
    expect(c.differences.map((d) => [d.mine, d.theirs])).toEqual([["Mine", "Hello"], ["Best", "Theirs"]]);
    await act(() => ed().resolveConflict("home", "mine"));
    await settled(ed);
    expect(await publish(ed)).toBeNull();
    expect(sections(await cms.live("home"))).toEqual([hero("Mine"), shelf("Best")]);
  });

  test("the same value: the publish stops and asks; the dialog says live changed", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    const { ed } = await open(cms);
    await edit(ed, (b) => ({ ...b, sections: [hero("Mine")] }));
    await settled(ed);
    await cms.publishAsOther("home", (b) => ({ ...b, sections: [hero("Theirs")] }));
    await publish(ed);
    await tick();
    expect(document.querySelector('[data-testid="conflict-dialog"]')?.textContent).toContain("changed on the live site");
    await act(() => ed().resolveConflict("home", "mine"));
    await settled(ed);
    expect(await publish(ed)).toBeNull();
    expect(sections(await cms.live("home"))).toEqual([hero("Mine")]);
  });

  test("taking live lets go of the draft's copy", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    const { ed } = await open(cms);
    await edit(ed, (b) => ({ ...b, sections: [hero("Mine")] }));
    await settled(ed);
    await cms.publishAsOther("home", (b) => ({ ...b, sections: [hero("Theirs")] }));
    await publish(ed);
    await act(() => ed().resolveConflict("home", "theirs"));
    await settled(ed);
    expect(ed().changes).toEqual({});
    expect(await publish(ed)).toBeNull();
    expect(sections(await cms.live("home"))).toEqual([hero("Theirs")]);
  });

  test("a save built on the live copy that another publish replaced: asked, not merged", async () => {
    const cms = await realCms({ home: home([hero("Hello"), shelf("Best")]) });
    const { ed } = await open(cms);
    await cms.publishAsOther("home", (b) => ({ ...b, sections: [hero("Hello"), shelf("Theirs")] }));
    await edit(ed, (b) => ({ ...b, sections: [hero("Mine"), shelf("Best")] }));
    await settled(ed);
    expect(ed().conflicts.map((c) => c.live !== undefined)).toEqual([true]);
    expect(await cms.body("home")).toEqual(await cms.live("home"));
    await act(() => ed().resolveConflict("home", "mine"));
    await settled(ed);
    expect(await publish(ed)).toBeNull();
    expect(sections(await cms.live("home"))).toEqual([hero("Mine"), shelf("Best")]);
  });
});

describe("different blocks", () => {
  test("two drafts change different blocks: both publish, no question, both changes live", async () => {
    const cms = await realCms({ home: home([hero("Hello")]), footer: footer("Old") });
    const { ed } = await open(cms);
    await edit(ed, (b) => ({ ...b, sections: [hero("Mine")] }));
    await settled(ed);
    await cms.publishAsOther("footer", (b) => ({ ...b, text: "Theirs" }));
    expect(await publish(ed)).toBeNull();
    expect(ed().conflicts).toEqual([]);
    expect(sections(await cms.live("home"))).toEqual([hero("Mine")]);
    expect(await cms.live("footer")).toEqual(footer("Theirs"));
  });
});
