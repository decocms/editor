// The draft preview's `preview_render` flow (web/editor/perf.ts `previewRenderTracker`) and the stuck HTML swap
// (web/editor/content.tsx `reloadAfterStuckSwap`, StudioChannelHost `abandonSwap`): each swap asked for is closed once,
// a replaced one as `abandoned`, and a swap the bar gave up on reloads the frame instead of leaving the old content.
import { afterEach, describe, expect, test } from "bun:test";
import { previewRenderTracker, setEditorFlowSink, type EditorFlowProps } from "../web/editor/perf";
import { reloadAfterStuckSwap } from "../web/editor/content";
import { StudioChannelHost } from "../web/studio/components/sandbox/preview/studio-channel-host";
import { studioModuleUrl } from "../web/studio/studio-modules/messages";

let sent: EditorFlowProps[] = [];
const capture = () => {
  sent = [];
  setEditorFlowSink((d) => sent.push(d));
};
afterEach(() => setEditorFlowSink(null));
const props = () => ({ surface: "draft", backend: "v8_hosted", viewport: "desktop" });
const outcomes = () => sent.map((e) => [e.flow, e.outcome]);

describe("preview_render: every swap asked for is closed once", () => {
  test("a swap that ends is ok", () => {
    capture();
    const r = previewRenderTracker(props);
    r.asked();
    expect(r.pending).toBe(true);
    expect(r.ended("ok")).toBe(true);
    expect(outcomes()).toEqual([["preview_render", "ok"]]);
    expect(sent[0]).toMatchObject({ surface: "draft", backend: "v8_hosted", viewport: "desktop" });
  });

  test("burst of saves: a swap replaced by a newer one is abandoned, not dropped", () => {
    capture();
    const r = previewRenderTracker(props);
    r.asked();
    r.asked();
    r.asked();
    r.ended("ok");
    expect(outcomes()).toEqual([
      ["preview_render", "abandoned"],
      ["preview_render", "abandoned"],
      ["preview_render", "ok"],
    ]);
  });

  test("a late end after the timeout sends nothing more", () => {
    capture();
    const r = previewRenderTracker(props);
    r.asked();
    expect(r.ended("timeout")).toBe(true);
    expect(r.ended("ok")).toBe(false);
    expect(outcomes()).toEqual([["preview_render", "timeout"]]);
    expect(r.pending).toBe(false);
  });

  test("the preview going away abandons a running swap; nothing when none runs", () => {
    capture();
    const r = previewRenderTracker(props);
    expect(r.ended("abandoned")).toBe(false);
    r.asked();
    r.ended("abandoned");
    expect(outcomes()).toEqual([["preview_render", "abandoned"]]);
  });
});

describe("a swap the bar gave up on reloads the frame", () => {
  const src = "https://site.test/?__draft=b";
  test("a swap still running and nothing loading: reload", () =>
    expect(reloadAfterStuckSwap({ swapPending: true, src, incomingUrl: null })).toBe(true));
  test("a frame with the address asked for already loading behind: keep it", () =>
    expect(reloadAfterStuckSwap({ swapPending: true, src, incomingUrl: src })).toBe(false));
  test("a frame with an older address loading behind: reload with the new one", () =>
    expect(reloadAfterStuckSwap({ swapPending: true, src, incomingUrl: "https://site.test/?__draft=a" })).toBe(true));
  test("no swap running (a slow load, a slow save): nothing to reload", () =>
    expect(reloadAfterStuckSwap({ swapPending: false, src, incomingUrl: null })).toBe(false));
  test("no preview address: nothing to reload", () =>
    expect(reloadAfterStuckSwap({ swapPending: true, src: null, incomingUrl: null })).toBe(false));
});

describe("StudioChannelHost: a swap the preview gave up on", () => {
  const STUDIO = "https://editor.test";
  const SITE = "https://site.test";
  const setup = () => {
    const posted: unknown[] = [];
    const frameA = { postMessage: (m: unknown) => void posted.push(m) };
    const frameB = { postMessage: (m: unknown) => void posted.push(m) };
    let frame: unknown = frameA;
    const seen: string[] = [];
    const host = new StudioChannelHost({
      studioOrigin: STUDIO,
      build: "",
      frame: () => frame as never,
      onSwapEnd: () => void seen.push("end"),
      onSwapFailed: () => void seen.push("failed"),
    });
    const from = (source: unknown, data: unknown) => host.handle({ origin: SITE, source: source as never, data });
    from(frameA, { type: "deco:ready" });
    from(frameA, { type: "deco:loaded", url: studioModuleUrl(STUDIO, "html-swap", "") });
    return { host, from, seen, frameA, frameB, setFrame: (f: unknown) => (frame = f) };
  };

  test("a started swap whose end never comes stays pending: only the bar's timeout closes it", () => {
    const h = setup();
    expect(h.host.refresh(`${SITE}/?__draft=b`)).toBe(true);
    h.from(h.frameA, { type: "html-swap:start", id: 1 });
    // No start timeout once started: nothing ends it on the host's side.
    expect(h.seen).toEqual([]);
  });

  test("abandoned: its late end, error, or the reload's deco:ready end nothing", () => {
    const h = setup();
    h.host.refresh(`${SITE}/?__draft=b`);
    h.from(h.frameA, { type: "html-swap:start", id: 1 });
    h.host.abandonSwap();
    h.from(h.frameA, { type: "html-swap:end", id: 1 });
    h.from(h.frameA, { type: "html-swap:error", id: 1, message: "x" });
    h.setFrame(h.frameB);
    h.from(h.frameB, { type: "deco:ready" });
    expect(h.seen).toEqual([]);
  });

  test("not abandoned: the reload's deco:ready ends it (as before)", () => {
    const h = setup();
    h.host.refresh(`${SITE}/?__draft=b`);
    h.from(h.frameA, { type: "html-swap:start", id: 1 });
    h.setFrame(h.frameB);
    // The old document's end is not heard once a frame loads behind it.
    h.from(h.frameA, { type: "html-swap:end", id: 1 });
    expect(h.seen).toEqual([]);
    h.from(h.frameB, { type: "deco:ready" });
    expect(h.seen).toEqual(["end"]);
  });
});
