// A person who may only read the site (editor:site.read, no editor:draft.write): they see a draft's pages and forms,
// nothing they do writes, and the editor says why.
import { createRoot, useDom } from "./dom";
import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import type { Root } from "react-dom/client";
import type { CmsClient } from "../web/editor/cms";
import { DraftBar } from "../web/editor/draft-bar";
import { ContentBrowser } from "../web/editor/content-browser";
import { SectionList } from "@/components/sections-editor/section-list";
import { TooltipProvider } from "@decocms/ui/components/tooltip.tsx";
import { FormPanel } from "../web/editor/form-panel";
import { EditorProvider, useEditor, type EditorState } from "../web/editor/store";

useDom();

const row = (name: string, createdBy: string, createdAt: string) => ({ name, slug: name, createdBy, via: "web", createdAt, previewUrl: null, etag: null, pointer: null });

function fakeClient(log: string[], none = false) {
  const rows = none ? [] : [row("bob-1", "bob", "2026-01-01T00:00:00Z"), row("carla-1", "carla", "2026-02-01T00:00:00Z")];
  return {
    listDrafts: async () => rows,
    getDraft: async (name: string) => (log.push(`get ${name}`), rows.find((r) => r.name === name)!),
    createDraft: async (name: string) => (log.push(`create ${name}`), row(name, "ana", "2026-03-01T00:00:00Z")),
    labelDraft: async () => ({ labels: [] }),
    prefetchBoot: () => {},
    hasPageVariants: () => false,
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

async function mount(canWrite: boolean, ui: () => React.ReactNode = () => null, none = false) {
  const log: string[] = [];
  const ref: { ed: EditorState | null } = { ed: null };
  const Grab = () => {
    ref.ed = useEditor();
    return <>{ui()}</>;
  };
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root!.render(
      <EditorProvider org="acme" site="shop" client={fakeClient(log, none)} person="ana@example.com" userId="ana" canWrite={canWrite}>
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
        <FormPanel block="home" reads={0}>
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
      <FormPanel block="home" reads={0}>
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

describe("view only: the section rows and a site with no draft", () => {
  const rows = (readOnly: boolean) => (
    <TooltipProvider>
      <SectionList
        listKey="p"
        rawSections={[{ __resolveType: "site/sections/Hero.tsx" }] as never}
        sections={[{ index: 0, resolveType: "site/sections/Hero.tsx", label: "Hero" }] as never}
        meta={null}
        decofile={{}}
        selectedIndex={null}
        onSelect={() => {}}
        onDelete={() => {}}
        onDuplicate={() => {}}
        onMakeReusable={() => {}}
        onToggleHidden={() => {}}
        onAddVariant={() => {}}
        onDetach={() => {}}
        onAddSection={() => {}}
        readOnly={readOnly}
      />
    </TooltipProvider>
  );

  test("a reader's section rows have no hide button and no actions menu; an editor's have both", async () => {
    await mount(false, () => rows(true));
    const labels = () => [...document.querySelectorAll("button")].map((b) => b.getAttribute("aria-label") ?? "");
    expect(document.body.textContent).toContain("Hero");
    expect(labels().some((l) => /hide section|section actions/i.test(l))).toBe(false);
    await act(async () => root?.unmount());
    document.body.innerHTML = "";
    await mount(true, () => rows(false));
    expect(labels().some((l) => /hide section/i.test(l))).toBe(true);
    expect(labels().some((l) => /section actions/i.test(l))).toBe(true);
  });

  test("a reader on a site with no draft sees why, not an endless skeleton, and no draft is created", async () => {
    const { log } = await mount(false, () => <ContentBrowser />, true);
    expect(document.body.textContent).toContain("No draft to view yet");
    expect(log.filter((l) => l.startsWith("create"))).toEqual([]);
  });
});
