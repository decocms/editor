// `section_open` from the preview (web/editor/content.tsx onPick, perf.ts previewPickOpens): the page sends a pick for
// every click in a section, also each click in the section whose form already shows (its text edited in place). Only a
// pick that opens a form is timed: the others painted nothing new and made the preview's opens look ten times faster
// than the list's in RUM.
import { useDom } from "./dom";
import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { TooltipProvider } from "@decocms/ui/components/tooltip.tsx";
import { ContentView } from "../web/editor/content";
import { previewPickOpens, setEditorFlowSink, type EditorFlowProps } from "../web/editor/perf";
import { EditorProvider } from "../web/editor/store";
import { createRoot, FakeCms, longMeta, tick } from "./editor-harness";

useDom();

const SITE = "https://shop.example.com";
const long = (title: string) => ({ __resolveType: "site/sections/Long.tsx", field1: title });
const HOME = { __resolveType: "page", name: "Home", path: "/", sections: [long("one"), long("two"), long("three")] };

let close: (() => Promise<void>) | null = null;
afterEach(async () => {
  await close?.();
  close = null;
  setEditorFlowSink(null);
  document.body.innerHTML = "";
  history.replaceState(null, "", "/");
});

const frames = () => (globalThis as unknown as { requestAnimationFrame: (f: () => void) => void }).requestAnimationFrame;
const paint = async () => {
  for (let i = 0; i < 4; i++) {
    await new Promise<void>((r) => frames()(() => r()));
    await tick();
  }
};

async function mount() {
  const cms = new FakeCms({ home: structuredClone(HOME) } as never, longMeta(3));
  cms.previewUrl = `${SITE}/?__draft=p`;
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root.render(
      <TooltipProvider>
        <EditorProvider org="acme" site="shop" client={cms.client()} person="ana@example.com" userId="ana" previewFromSettings>
          <ContentView mode="editor" />
        </EditorProvider>
      </TooltipProvider>,
    ),
  );
  for (let i = 0; i < 8; i++) await tick();
  close = async () => act(async () => root.unmount());
  const frame = document.querySelector("iframe");
  if (!frame) throw new Error("no preview frame");
  // happy-dom loads no page in a frame: the page's window is a stand-in that takes the editor's messages.
  const page = { postMessage: () => {} };
  Object.defineProperty(frame, "contentWindow", { value: page, configurable: true });
  const say = async (data: unknown) => {
    await act(async () => void window.dispatchEvent(new MessageEvent("message", { data, origin: SITE, source: page as never })));
    await tick();
  };
  await say({ type: "deco:ready" });
  let seq = 0;
  return { pick: (sectionIndex: number) => say({ type: "wireframe:select", sectionIndex, manifestKey: "site/sections/Long.tsx", clickSeq: ++seq }) };
}

describe("a pick in the preview", () => {
  test("is an open only when that section's form does not already show", () => {
    expect(previewPickOpens(1, null)).toBe(true);
    expect(previewPickOpens(1, 0)).toBe(true);
    expect(previewPickOpens(1, 1)).toBe(false);
  });

  test("clicks in the open section send no section_open; another section does", async () => {
    const sent: EditorFlowProps[] = [];
    setEditorFlowSink((e) => void sent.push(e));
    const { pick } = await mount();
    const opens = async () => {
      await paint();
      return sent.filter((e) => e.flow === "section_open").map((e) => e.source);
    };
    await pick(0);
    expect(await opens()).toEqual(["preview"]);
    expect([...document.querySelectorAll("input")].map((i) => i.value)).toContain("one");
    // The person edits the open section's text in the page: three more clicks in it.
    await pick(0);
    await pick(0);
    await pick(0);
    expect(await opens()).toEqual(["preview"]);
    await pick(2);
    expect(await opens()).toEqual(["preview", "preview"]);
    expect([...document.querySelectorAll("input")].map((i) => i.value)).toContain("three");
  });
});
