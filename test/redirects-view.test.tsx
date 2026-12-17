// The Redirects section over a fake CMS: an edit is saved into the draft as the whole block with a conditional save,
// a reader and Production see no controls, a site without the block can create it, a block over the CMS's limit is
// not saved, and Content no longer lists the rules as entries.
import { useDom } from "./dom";
import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import type { Root } from "react-dom/client";
import { TooltipProvider } from "@decocms/ui/components/tooltip.tsx";
import { Toaster } from "sonner";
import { ContentBrowser } from "../web/editor/content-browser";
import { RedirectsView } from "../web/editor/redirects";
import { EditorProvider, useEditor, type EditorState } from "../web/editor/store";
import { buttonNamed, click, createRoot, FakeCms, tick } from "./editor-harness";

useDom();

type Obj = Record<string, unknown>;
const block = (rules: Obj[]) => ({ __resolveType: "redirects", redirects: rules });
const page = { __resolveType: "page", name: "Home", path: "/", sections: [] };
const META = { blocksMajor: 8, manifest: { blocks: { pages: { page: { $ref: "#/definitions/page" } } } }, schema: { definitions: { page: { type: "object", properties: {} } } } };

let root: Root | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  localStorage.clear();
});

async function mount(cms: FakeCms, { canWrite = true, view = "redirects" }: { canWrite?: boolean; view?: "redirects" | "content" } = {}) {
  const ref: { ed: EditorState | null } = { ed: null };
  const Grab = () => ((ref.ed = useEditor()), null);
  const base = cms.client() as unknown as Obj;
  // Creating a block is a guarded apply.
  const client = {
    ...base,
    apply: async (d: string, p: { set: Record<string, Obj>; ifMatch: Record<string, string | null> }) => {
      const r = (await (base.save as (d: string, p: unknown) => Promise<{ versions: Record<string, string> }>)(d, p)) as { versions: Record<string, string> };
      return { revision: "r", versions: r.versions };
    },
  };
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root!.render(
      <TooltipProvider>
        <Toaster />
        <EditorProvider org="acme" site="shop" client={client as never} person="ana@example.com" canWrite={canWrite}>
          <Grab />
          {view === "redirects" ? <RedirectsView /> : <ContentBrowser />}
        </EditorProvider>
      </TooltipProvider>,
    ),
  );
  for (let i = 0; i < 8; i++) await tick();
  return () => ref.ed!;
}

const input = (label: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
async function typeAndBlur(el: HTMLInputElement | null, text: string) {
  if (!el) throw new Error("no input");
  await act(async () => {
    el.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => void el.blur());
  for (let i = 0; i < 50; i++) await tick();
}

describe("Redirects", () => {
  test("an inline edit saves the whole block into the draft, guarded by the version it started from", async () => {
    const cms = new FakeCms({ "pages-home": page, Redirects: block([{ from: "/a", to: "/b", permanent: true }, { from: "/c", to: "/d", permanent: true }]) }, META);
    const before = cms.versions.Redirects;
    await mount(cms);
    expect(document.body.textContent).toContain("2 rules");
    expect(document.body.textContent).toContain("First rule wins");
    await typeAndBlur(input("To, rule 1"), "/b2");
    expect(cms.saves.at(-1)).toEqual({ Redirects: block([{ from: "/a", to: "/b2", permanent: true }, { from: "/c", to: "/d", permanent: true }]) });
    expect(cms.versions.Redirects).not.toBe(before);
    // Order: rule 2 up, the first rule wins.
    await click(buttonNamed("Move rule 2 up"));
    for (let i = 0; i < 50; i++) await tick();
    expect((cms.blocks.Redirects!.redirects as Obj[]).map((r) => r.from)).toEqual(["/c", "/a"]);
  });

  test("delete, then undo puts the rule back in its place", async () => {
    const cms = new FakeCms({ Redirects: block([{ from: "/a", to: "/b", permanent: true }, { from: "/c", to: "/d", permanent: true }]) }, META);
    await mount(cms);
    await click(buttonNamed("Delete rule 1"));
    for (let i = 0; i < 50; i++) await tick();
    expect((cms.blocks.Redirects!.redirects as Obj[]).map((r) => r.from)).toEqual(["/c"]);
    const undo = [...document.querySelectorAll("button")].find((b) => b.textContent === "Undo");
    await click(undo ?? null);
    for (let i = 0; i < 50; i++) await tick();
    expect((cms.blocks.Redirects!.redirects as Obj[]).map((r) => r.from)).toEqual(["/a", "/c"]);
  });

  test("warnings show on the rows: duplicate, loop, exact query", async () => {
    const cms = new FakeCms({ Redirects: block([{ from: "/home", to: "/", permanent: true }, { from: "/home", to: "/x", permanent: true }, { from: "/l", to: "/l" }, { from: "/s?q=1", to: "/s" }]) }, META);
    await mount(cms);
    const text = document.body.textContent!;
    expect(text).toContain("Duplicate: rule 1 wins");
    expect(text).toContain("Loop: points to itself");
    expect(text).toContain("exact query");
    expect(text).toContain("Warnings (2)");
  });

  test("a reader sees the rules without any control, and nothing is saved", async () => {
    const cms = new FakeCms({ Redirects: block([{ from: "/a", to: "/b", permanent: true }]) }, META);
    await mount(cms, { canWrite: false });
    expect(document.body.textContent).toContain("/a");
    expect(document.body.textContent).toContain("You can only read this site");
    expect(input("To, rule 1")).toBeNull();
    expect(buttonNamed("New rule")).toBeNull();
    expect(buttonNamed("Delete rule 1")).toBeNull();
    expect(buttonNamed("Export CSV")).not.toBeNull();
    expect(cms.saves).toEqual([]);
  });

  test("Production is read only", async () => {
    const cms = new FakeCms({ Redirects: block([{ from: "/a", to: "/b", permanent: true }]) }, META);
    await mount(cms);
    await click(buttonNamed("Production"));
    expect(document.body.textContent).toContain("You're viewing what is live");
    expect(input("To, rule 1")).toBeNull();
    expect(buttonNamed("New rule")).toBeNull();
  });

  test("without a Redirects block, it offers to create one in the draft", async () => {
    const cms = new FakeCms({ "pages-home": page }, META);
    await mount(cms);
    expect(document.body.textContent).toContain("This draft has no Redirects block");
    await click(buttonNamed("Create Redirects"));
    for (let i = 0; i < 20; i++) await tick();
    expect(cms.saves.at(-1)).toEqual({ Redirects: { __resolveType: "redirects", redirects: [] } });
  });

  test("a block over the CMS's size limit is shown but not saved", async () => {
    const many = Array.from({ length: 200 }, (_, i) => ({ from: `/old/${i}`, to: `/new/${"y".repeat(6000)}/${i}`, permanent: true }));
    const cms = new FakeCms({ Redirects: block(many) }, META);
    await mount(cms);
    expect(document.body.textContent).toContain("above the CMS limit");
    expect(buttonNamed("New rule")).toBeNull();
    expect(input("To, rule 1")).toBeNull();
    expect(cms.saves).toEqual([]);
  });
});

describe("Content", () => {
  test("the redirects block is not listed as entries (Redirects#0)", async () => {
    const cms = new FakeCms({ "pages-home": page, Redirects: block([{ from: "/a", to: "/b", permanent: true }]) }, META);
    const ed = await mount(cms, { view: "content" });
    // Loaded or not: before, a loaded body listed `Redirects#0`, and the index stub made the type vanish.
    await act(async () => ed().load(["Redirects"]));
    await tick();
    expect(ed().blocks.Redirects).toBeDefined();
    expect(document.body.textContent).not.toContain("Redirects");
    expect(document.body.textContent).toContain("Pages");
  });
});
