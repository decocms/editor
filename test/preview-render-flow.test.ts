// The draft preview's `preview_render` flow (web/editor/perf.ts `previewRenderTracker`) and the stuck HTML swap
// (web/editor/content.tsx `reloadAfterStuckSwap`, StudioChannelHost `abandonSwap`): each swap asked for is closed once,
// a replaced one as `abandoned`, and a swap the bar gave up on reloads the frame instead of leaving the old content.
import { afterEach, describe, expect, jest, test } from "bun:test";
import { previewRenderTracker, setEditorFlowSink, type EditorFlowProps } from "../web/editor/perf";
import { fromSaveNow, previewAddressStep, reloadAfterStuckSwap, SAVE_TRIGGER_MS, swapTrigger } from "../web/editor/content";
import { rumEvent } from "../src/rum-schema";
import { StudioChannelHost, SWAP_START_TIMEOUT_MS, type SwapFailure } from "../web/studio/components/sandbox/preview/studio-channel-host";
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

describe("StudioChannelHost: a frame loading behind the shown one gets no swap", () => {
  const STUDIO = "https://editor.test";
  const SITE = "https://site.test";
  const setup = () => {
    const posted: { to: string; message: unknown }[] = [];
    const frameA = { postMessage: (m: unknown) => void posted.push({ to: "A", message: m }) };
    const frameB = { postMessage: (m: unknown) => void posted.push({ to: "B", message: m }) };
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
    const swaps = () => posted.filter((p) => (p.message as { type?: string }).type === "html-swap:refresh");
    from(frameA, { type: "deco:ready" });
    from(frameA, { type: "deco:loaded", url: studioModuleUrl(STUDIO, "html-swap", "") });
    return { host, from, seen, swaps, frameA, frameB, setFrame: (f: unknown) => (frame = f) };
  };

  // A failed swap reloads the frame behind the page on screen (content.tsx onSwapFailed): until that document says
  // deco:ready, nothing in it hears the swap, so the next save's swap waited 2 s, failed and reloaded again.
  test("before the new frame's deco:ready: refused, so the preview loads the new address instead", () => {
    const h = setup();
    h.setFrame(h.frameB);
    expect(h.host.refresh(`${SITE}/?__draft=c`)).toBe(false);
    expect(h.swaps()).toEqual([]);
    expect(h.host.has("html-swap")).toBe(false);
  });

  test("once the new frame loaded its HTML swap: the swap goes to it", () => {
    const h = setup();
    h.setFrame(h.frameB);
    h.from(h.frameB, { type: "deco:ready" });
    expect(h.host.refresh(`${SITE}/?__draft=c`)).toBe(false);
    h.from(h.frameB, { type: "deco:loaded", url: studioModuleUrl(STUDIO, "html-swap", "") });
    expect(h.host.refresh(`${SITE}/?__draft=c`)).toBe(true);
    expect(h.swaps().map((s) => s.to)).toEqual(["B"]);
  });

  test("the incoming frame's load gave up (back to the shown one): its modules answer again", () => {
    const h = setup();
    h.setFrame(h.frameB);
    expect(h.host.refresh(`${SITE}/?__draft=c`)).toBe(false);
    h.setFrame(h.frameA);
    expect(h.host.refresh(`${SITE}/?__draft=c`)).toBe(true);
    expect(h.swaps().map((s) => s.to)).toEqual(["A"]);
  });

  test("the wireframe waits for the new frame too", () => {
    const h = setup();
    h.from(h.frameA, { type: "deco:loaded", url: studioModuleUrl(STUDIO, "wireframe", "") });
    h.setFrame(h.frameB);
    expect(h.host.wireframe({ type: "wireframe:deactivate" })).toBe(false);
    expect(h.host.has("wireframe")).toBe(false);
  });
});

// A swap that is not a save's failed far more often on one site (montecarlo-tanstack: 21% vs 0.3%), always at the
// 2 s start timeout. Each row now says what asked for the swap, how long after the frame's deco:ready, why it failed,
// and whether the page's `start` came late (a busy page) or never (a document gone).
describe("preview_render: why a swap was asked and why it failed", () => {
  const ptr = (loc: string, v: string) => `https://site.test/?__draft=${encodeURIComponent(`site.test/${loc}@${v}`)}`;

  test("trigger: a new version after a save, without one, a variant, anything else", () => {
    expect(swapTrigger(ptr("", "1"), ptr("", "2"), true)).toBe("save");
    expect(swapTrigger(ptr("", "1"), ptr("", "2"), false)).toBe("pointer");
    expect(swapTrigger(ptr("", "1"), ptr("?__variant=home%40sections%3D1", "1"), false)).toBe("variant");
    expect(swapTrigger(ptr("", "1"), ptr("", "1"), false)).toBe("other");
    expect(swapTrigger("https://site.test/", ptr("", "1"), true)).toBe("other");
  });

  test("a pointer during a save or up to SAVE_TRIGGER_MS after it is the save's", () => {
    expect(fromSaveNow({ kind: "saving" })).toBe(true);
    expect(fromSaveNow({ kind: "saved", at: 10_000 }, 10_000 + SAVE_TRIGGER_MS)).toBe(true);
    expect(fromSaveNow({ kind: "saved", at: 10_000 }, 10_001 + SAVE_TRIGGER_MS)).toBe(false);
    expect(fromSaveNow({ kind: "idle" })).toBe(false);
    expect(fromSaveNow({ kind: "error", message: "x" })).toBe(false);
  });

  test("the ask's props and the end's go in the row", () => {
    capture();
    const r = previewRenderTracker(props);
    r.asked({ trigger: "variant", since_ready_ms: 700 });
    r.ended("error", { error_kind: "page", frame_loading: false });
    expect(sent[0]).toMatchObject({ outcome: "error", trigger: "variant", since_ready_ms: 700, error_kind: "page", frame_loading: false });
    expect(sent[0]).not.toHaveProperty("late_start_ms");
  });

  test("no_start: waits for a late start, then says how late it was", () => {
    capture();
    const r = previewRenderTracker(props, { lateStartWaitMs: 60_000 });
    r.asked({ trigger: "pointer", since_ready_ms: 100 });
    expect(r.ended("error", { error_kind: "no_start", frame_loading: false })).toBe(true);
    expect(r.pending).toBe(false);
    expect(sent).toEqual([]);
    r.lateStart(3_456.4);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ outcome: "error", error_kind: "no_start", trigger: "pointer", late_start_ms: 3_456 });
    r.lateStart(5_000);
    expect(sent).toHaveLength(1);
  });

  test("no_start without a late start: sent with late_start_ms null after the wait, or when the preview goes away", () => {
    jest.useFakeTimers();
    try {
      capture();
      const r = previewRenderTracker(props, { lateStartWaitMs: 5_000 });
      r.asked({ trigger: "variant" });
      r.ended("error", { error_kind: "no_start" });
      jest.advanceTimersByTime(4_999);
      expect(sent).toEqual([]);
      jest.advanceTimersByTime(2);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ outcome: "error", late_start_ms: null });
      r.asked();
      r.ended("error", { error_kind: "no_start" });
      r.dispose();
      expect(outcomes()).toEqual([["preview_render", "error"], ["preview_render", "error"]]);
    } finally {
      jest.useRealTimers();
    }
  });

  test("the new props pass the RUM schema", () => {
    const ev = rumEvent({
      flow: "preview_render",
      outcome: "error",
      duration_ms: 2001,
      props: { trigger: "variant", since_ready_ms: 812, frame_loading: true, late_start_ms: null, error_kind: "no_start", junk: "x" },
    });
    expect(ev?.props).toEqual({ trigger: "variant", since_ready_ms: 812, frame_loading: true, late_start_ms: null, error_kind: "no_start" });
    expect(rumEvent({ flow: "preview_render", outcome: "ok", duration_ms: 1, props: { trigger: "typing" } })?.props).toEqual({});
  });
});

describe("StudioChannelHost: why a swap failed, and a late start", () => {
  const STUDIO = "https://editor.test";
  const SITE = "https://site.test";
  const setup = () => {
    const frameA = { postMessage: () => {} };
    const frameB = { postMessage: () => {} };
    let frame: unknown = frameA;
    const failed: SwapFailure[] = [];
    const late: number[] = [];
    const host = new StudioChannelHost({
      studioOrigin: STUDIO,
      build: "",
      frame: () => frame as never,
      onSwapFailed: (reason) => void failed.push(reason),
      onLateStart: (ms) => void late.push(ms),
    });
    const from = (source: unknown, data: unknown) => host.handle({ origin: SITE, source: source as never, data });
    expect(host.readyAt).toBeNull();
    from(frameA, { type: "deco:ready" });
    from(frameA, { type: "deco:loaded", url: studioModuleUrl(STUDIO, "html-swap", "") });
    return { host, from, failed, late, frameA, frameB, setFrame: (f: unknown) => (frame = f) };
  };

  test("readyAt: when the frame's document said deco:ready", () => {
    const before = performance.now();
    const h = setup();
    expect(h.host.readyAt).toBeGreaterThanOrEqual(before);
    h.host.dispose();
    expect(h.host.readyAt).toBeNull();
  });

  test("the page's error and the module's load error are told apart", () => {
    const h = setup();
    h.host.refresh(`${SITE}/?__draft=b`);
    h.from(h.frameA, { type: "html-swap:error", id: 1, message: "x" });
    h.from(h.frameA, { type: "deco:loaded", url: studioModuleUrl(STUDIO, "html-swap", "") });
    h.host.refresh(`${SITE}/?__draft=c`);
    h.from(h.frameA, { type: "deco:load-error", url: studioModuleUrl(STUDIO, "html-swap", "") });
    expect(h.failed).toEqual(["page", "module"]);
  });

  test("no start in time: no_start; its late start, even with a frame loading behind, is measured once", () => {
    jest.useFakeTimers();
    try {
      const h = setup();
      h.host.refresh(`${SITE}/?__draft=b`);
      jest.advanceTimersByTime(SWAP_START_TIMEOUT_MS + 1);
      expect(h.failed).toEqual(["no_start"]);
      // The preview reloads behind the page (onSwapFailed): the old document's start still counts.
      h.setFrame(h.frameB);
      expect(h.from(h.frameB, { type: "html-swap:start", id: 1 })).toBe(true);
      expect(h.late).toEqual([]);
      h.from(h.frameA, { type: "html-swap:start", id: 2 });
      expect(h.late).toEqual([]);
      expect(h.from(h.frameA, { type: "html-swap:start", id: 1 })).toBe(true);
      expect(h.late).toHaveLength(1);
      h.from(h.frameA, { type: "html-swap:start", id: 1 });
      expect(h.late).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });

  test("a swap that started in time is no late start", () => {
    jest.useFakeTimers();
    try {
      const h = setup();
      h.host.refresh(`${SITE}/?__draft=b`);
      h.from(h.frameA, { type: "html-swap:start", id: 1 });
      jest.advanceTimersByTime(SWAP_START_TIMEOUT_MS + 1);
      h.from(h.frameA, { type: "html-swap:start", id: 1 });
      expect(h.failed).toEqual([]);
      expect(h.late).toEqual([]);
    } finally {
      jest.useRealTimers();
    }
  });
});

// A variant picked and then picked back: the second address is the frame's own src, which the frame no longer shows
// (the first pick was swapped in). Before, nothing happened and the preview kept showing the other variant.
describe("the preview's next step when its address changes", () => {
  const A = "https://site.test/?__draft=a%3Fv%3D0%40t1";
  const B = "https://site.test/?__draft=a%3Fv%3D1%40t1";
  const OTHER = "https://site.test/other?__draft=a%40t1";
  test("the address the frame was last asked for: nothing", () => {
    expect(previewAddressStep(A, A, A)).toBeNull();
    expect(previewAddressStep(A, null, A)).toBeNull();
  });
  test("a variant picked: a swap, else a load", () => expect(previewAddressStep(A, B, A)).toEqual({ swap: true, otherwise: "load" }));
  test("picked back after a swap: a swap again, else a reload of the frame's own src", () =>
    expect(previewAddressStep(B, A, A)).toEqual({ swap: true, otherwise: "reload" }));
  test("another page: a load", () => expect(previewAddressStep(A, OTHER, A)).toEqual({ swap: false, otherwise: "load" }));
  test("the first address: a load", () => expect(previewAddressStep(null, A, null)).toEqual({ swap: false, otherwise: "load" }));
});
