// A failed save says "Not saved" until the save state moves on, also when a save fails just after another one. Sonner starts
// to remove a dismissed toast in the second frame after the dismissal, and ends 0.2 s later.
import { createRoot, useDom } from "./dom";
import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import type { Root } from "react-dom/client";
import { buttonNamed, click, FakeCms, longMeta, tick } from "./editor-harness";
import { useSaveErrorToast } from "../web/editor/draft-bar";
import { OneToaster } from "../web/editor/toaster";
import { EditorProvider, useEditor, type EditorState } from "../web/editor/store";

useDom();

const PAGE = { __resolveType: "page", name: "Home", path: "/", sections: [] };
/** What the "Not saved" toasts on the screen say (another file's toasts can be there too). */
const notSaved = () => [...document.querySelectorAll("[data-sonner-toast]")].map((t) => t.textContent ?? "").filter((t) => t.startsWith("Not saved"));
/** In small steps: React shows a step's changes when the step ends. */
const wait = async (ms: number) => {
  for (const end = performance.now() + ms; performance.now() < end; ) await tick(5);
};

let root: Root;
const realFrame = globalThis.requestAnimationFrame;
afterEach(async () => {
  globalThis.requestAnimationFrame = realFrame;
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

/** The editor with the home page's draft open. `save` answers the saves, while it is set. */
async function editor() {
  const cms = new FakeCms({ "pages-home": PAGE }, longMeta(1));
  const client = cms.client();
  const really = client.save;
  const server: { save: (() => Promise<never>) | null } = { save: null };
  client.save = ((...a: Parameters<typeof really>) => server.save?.() ?? really(...a)) as typeof really;
  const ref: { ed: EditorState | null } = { ed: null };
  const Frame = () => ((ref.ed = useEditor()), useSaveErrorToast(true), null);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root.render(
      <EditorProvider org="acme" site="shop" client={client} person="ana@example.com">
        <Frame />
        <OneToaster />
      </EditorProvider>,
    ),
  );
  for (let i = 0; i < 5; i++) await tick();
  let n = 1;
  return { server, edit: () => act(async () => ref.ed!.edit("pages-home", { ...PAGE, name: `Home ${++n}` })) };
}

test("a save that fails between two frames shows its toast", async () => {
  let frames: FrameRequestCallback[] = [];
  globalThis.requestAnimationFrame = (run) => frames.push(run);
  /** One frame: what asked for it before it, and not what asks for the next one meanwhile. */
  const frame = () =>
    act(async () => {
      const now = frames;
      frames = [];
      for (const run of now) run(0);
      await new Promise((r) => setTimeout(r, 5));
    });
  const { server, edit } = await editor();
  while (frames.length) await frame();
  let fail!: (e: Error) => void;
  server.save = () => new Promise((_, no) => (fail = no));
  await edit();
  await tick(400);
  await frame();
  await act(async () => fail(new Error("the server is down")));
  await tick();
  while (frames.length) await frame();
  await tick(300);
  expect(notSaved()).toEqual(["Not savedthe server is downRetry"]);
});

test.each([5, 100])("a save that fails again %i ms later shows its own error, after Retry and after an edit, and a save that works takes it away", async (ms) => {
  const { server, edit } = await editor();
  let n = 0;
  server.save = () => new Promise((_, no) => setTimeout(() => no(new Error(`failure ${++n}`)), ms));
  await edit();
  await wait(400 + ms + 300);
  expect(notSaved()).toEqual(["Not savedfailure 1Retry"]);
  await click(buttonNamed("Retry"));
  await wait(ms + 400);
  expect(notSaved()).toEqual(["Not savedfailure 2Retry"]);
  await edit();
  await wait(400 + ms + 400);
  expect(notSaved()).toEqual(["Not savedfailure 3Retry"]);
  server.save = null;
  await click(buttonNamed("Retry"));
  await wait(400);
  expect(notSaved()).toEqual([]);
});
