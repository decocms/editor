// A person who may only read the site (editor:site.read, no editor:draft.write): they see a draft's pages and forms,
// nothing they do writes, and the editor says why.
import { createRoot, useDom } from "./dom";
import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import type { Root } from "react-dom/client";
import type { CmsClient } from "../web/editor/cms";
import { DraftBar } from "../web/editor/draft-bar";
import { FormPanel } from "../web/editor/form-panel";
import { EditorProvider, useEditor, type EditorState } from "../web/editor/store";

useDom();

const row = (name: string, createdBy: string, createdAt: string) => ({ name, slug: name, createdBy, via: "web", createdAt, previewUrl: null, etag: null, pointer: null });

function fakeClient(log: string[]) {
  const rows = [row("bob-1", "bob", "2026-01-01T00:00:00Z"), row("carla-1", "carla", "2026-02-01T00:00:00Z")];
  return {
    listDrafts: async () => rows,
    getDraft: async (name: string) => (log.push(`get ${name}`), rows.find((r) => r.name === name)!),
    createDraft: async (name: string) => (log.push(`create ${name}`), row(name, "ana", "2026-03-01T00:00:00Z")),
    labelDraft: async () => ({ labels: [] }),
    prefetchBoot: () => {},
    boot: async () => ({ schema: null, index: { notModified: false, revision: "r", resolvedRef: null, entries: {}, draft: {} }, changes: { revision: "r", changes: {} } }),
    indexAndChanges: async () => [{ notModified: false, revision: "r", resolvedRef: null, entries: {}, draft: {} }, { revision: "r", changes: {} }],
    blocks: async () => ({ blocks: {}, versions: {} }),
    save: async () => {
      log.push("save");
      throw new Error("no");
    },
  } as unknown as CmsClient;
}

const tick = (ms = 20) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
let root: Root | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  localStorage.clear();
});

async function mount(canWrite: boolean, ui: () => React.ReactNode = () => null) {
  const log: string[] = [];
  const ref: { ed: EditorState | null } = { ed: null };
  const Grab = () => {
    ref.ed = useEditor();
    return <>{ui()}</>;
  };
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root!.render(
      <EditorProvider org="acme" site="shop" client={fakeClient(log)} person="ana@example.com" canWrite={canWrite}>
        <Grab />
      </EditorProvider>,
    ),
  );
  await tick();
  return { log, ed: () => ref.ed! };
}

describe("view only (no editor:draft.write)", () => {
  test("opens the newest draft of anyone, never creates one, and an edit writes nothing", async () => {
    const { log, ed } = await mount(false);
    expect(ed().draft?.name).toBe("carla-1");
    await act(async () => ed().ensureDraft());
    await act(async () => ed().edit("pages-home", { __resolveType: "page", name: "x" }));
    await tick(1700);
    expect(log.filter((l) => l.startsWith("create") || l === "save")).toEqual([]);
    expect(ed().unsaved).toBe(false);
  });

  test("the top bar says View only instead of Review changes; the form's fields are disabled with the reason above them", async () => {
    await mount(false, () => (
      <>
        <DraftBar />
        <FormPanel reads={0}>
          <input id="title" />
        </FormPanel>
      </>
    ));
    expect(document.querySelector("[data-testid=view-only]")?.textContent).toContain("View only");
    expect(document.body.textContent).not.toContain("Review changes");
    expect(document.querySelector("fieldset")?.disabled).toBe(true);
    expect(document.body.textContent).toContain("editor:draft.write");
  });
});

describe("an editor (editor:draft.write)", () => {
  test("does not open someone else's draft by default, and the form is enabled", async () => {
    const { ed } = await mount(true, () => (
      <FormPanel reads={0}>
        <input id="title" />
      </FormPanel>
    ));
    expect(ed().draft).toBeNull();
    expect(document.querySelector("fieldset")?.disabled).toBe(false);
    expect(document.querySelector("[data-testid=view-only]")).toBeNull();
    await act(async () => ed().ensureDraft());
    expect(ed().draft?.name).toMatch(/^ana-/);
  });
});
