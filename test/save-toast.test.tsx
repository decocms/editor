// A failed save says "Not saved" until the save state moves on. Sonner ends a dismissal in the second frame after it, so a
// dismissal of no toast could take the toast of a save that failed between the two frames.
import { createRoot, useDom } from "./dom";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import type { Root } from "react-dom/client";
import { FakeCms, longMeta, tick } from "./editor-harness";
import { DraftBar } from "../web/editor/draft-bar";
import { OneToaster } from "../web/editor/toaster";
import { EditorProvider, useEditor, type EditorState } from "../web/editor/store";

useDom();

const PAGE = { __resolveType: "page", name: "Home", path: "/", sections: [] };
let frames: FrameRequestCallback[] = [];
/** One frame: what asked for it before it, and not what asks for the next one meanwhile. */
const frame = () =>
  act(async () => {
    const now = frames;
    frames = [];
    for (const run of now) run(0);
    await new Promise((r) => setTimeout(r, 5));
  });

let root: Root;
const realFrame = globalThis.requestAnimationFrame;
beforeEach(() => {
  frames = [];
  globalThis.requestAnimationFrame = (run) => frames.push(run);
});
afterEach(async () => {
  globalThis.requestAnimationFrame = realFrame;
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

test("the toast of a failed save shows, also when the save fails between two frames, and goes when a retry saves", async () => {
  const cms = new FakeCms({ "pages-home": PAGE }, longMeta(1));
  const client = cms.client();
  const save = client.save;
  let fail: ((e: Error) => void) | null = null;
  client.save = (() => new Promise((_, no) => (fail = no))) as typeof save;
  const ref: { ed: EditorState | null } = { ed: null };
  const Grab = () => ((ref.ed = useEditor()), null);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root.render(
      <EditorProvider org="acme" site="shop" client={client} person="ana@example.com">
        <Grab />
        <DraftBar />
        <OneToaster />
      </EditorProvider>,
    ),
  );
  for (let i = 0; i < 5; i++) await tick();
  while (frames.length) await frame();

  await act(async () => ref.ed!.edit("pages-home", { ...PAGE, name: "Home 2" }));
  await tick(400);
  expect(fail).not.toBeNull();
  await frame();
  await act(async () => fail!(new Error("the server is down")));
  await tick();
  while (frames.length) await frame();
  await tick(300);
  expect(document.body.textContent).toContain("Not saved");
  expect(document.body.textContent).toContain("the server is down");

  client.save = save;
  await act(async () => ref.ed!.retrySave());
  while (frames.length) await frame();
  await tick(300);
  expect(document.body.textContent).not.toContain("Not saved");
});
