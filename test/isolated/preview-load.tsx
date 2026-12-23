// The `preview_load` flow over the preview's two frames (web/editor/content.tsx `usePreviewLoadFlow`): when the preview's
// address changes before its first frame loaded, the frame loading behind it ends the flow; it is not a timeout.
import { createRoot, useDom } from "../dom";
import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import { usePreviewLoadFlow } from "../../web/editor/content";
import { setEditorFlowSink, type EditorFlowProps } from "../../web/editor/perf";

useDom();

const OPTS = { timeoutMs: 60, graceMs: 30, finalWaitMs: 40 };
const props = () => ({ surface: "draft" });
const wait = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
let sent: EditorFlowProps[] = [];
afterEach(() => setEditorFlowSink(null));

/** Two stand-in windows: the frame on screen, and the one loading behind it after the address changed. */
const shownWin = {} as Window;
const incomingWin = {} as Window;
const handle: { loaded: ((ok: boolean) => void) | null; final: ((at?: number) => void) | null } = { loaded: null, final: null };
function Preview({ shown }: { shown: boolean }) {
  const flow = usePreviewLoadFlow(shown, () => [shownWin, incomingWin], props, OPTS);
  handle.loaded = flow.loaded;
  handle.final = flow.final;
  return null;
}
const ready = (source: Window) =>
  act(async () => void window.dispatchEvent(new MessageEvent("message", { data: { type: "deco:ready" }, source: source as never })));

async function mount() {
  sent = [];
  setEditorFlowSink((d) => sent.push(d));
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () => root.render(<Preview shown />));
  return async () => {
    await act(async () => root.unmount());
    host.remove();
  };
}

test("the address changed before the first load: the frame behind it loads, and the flow is ok, not a timeout", async () => {
  const unmount = await mount();
  await wait(20);
  // The first frame never loads; the second (the new address) says deco:ready and loads.
  await ready(incomingWin);
  await act(async () => {
    handle.final!();
    handle.loaded!(true);
  });
  await wait(OPTS.timeoutMs + 20);
  expect(sent.map((e) => [e.flow, e.outcome])).toEqual([["preview_load", "ok"]]);
  expect(sent[0]!.duration_ms as number).toBeLessThan(OPTS.timeoutMs);
  await unmount();
  expect(sent).toHaveLength(1);
});

test("a page that never loads in any frame is still a timeout", async () => {
  const unmount = await mount();
  await wait(OPTS.timeoutMs + 20);
  expect(sent.map((e) => e.outcome)).toEqual(["timeout"]);
  await unmount();
});

test("deco:ready from a window that is not one of the preview's frames does not count", async () => {
  const unmount = await mount();
  await ready(window);
  await act(async () => handle.loaded!(true));
  await wait(OPTS.graceMs + 20);
  expect(sent[0]).toMatchObject({ outcome: "error", error_kind: "no_channel" });
  await unmount();
});
