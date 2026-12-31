// The draft preview's `preview_render` flow (web/editor/perf.ts `previewRenderTracker`) and the stuck HTML swap
// (web/editor/content.tsx `reloadAfterStuckSwap`, StudioChannelHost `abandonSwap`): each swap asked for is closed once,
// a replaced one as `abandoned`, and a swap the bar gave up on reloads the frame instead of leaving the old content.
import { afterEach, describe, expect, jest, test } from "bun:test";
import { previewRenderPageProps, previewRenderTracker, setEditorFlowSink, swapEndProps, swapStageProps, type EditorFlowProps } from "../web/editor/perf";
import { fromSaveNow, isOwnPublishPointer, onlyDraftVersionMoved, OWN_PUBLISH_TRIGGER_MS, previewAddressStep, reloadAfterStuckSwap, SAVE_TRIGGER_MS, swapTrigger } from "../web/editor/content";
import { rumEvent } from "../src/rum-schema";
import { StudioChannelHost, SWAP_START_TIMEOUT_MS, swapErrorReason, swapTimingOf, type SwapEndInfo, type SwapFailure } from "../web/studio/components/sandbox/preview/studio-channel-host";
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

describe("preview_render: which page it rendered, read at the ask", () => {
  test("every outcome carries the page asked, not the one open when it ended", () => {
    jest.useFakeTimers();
    try {
      capture();
      const r = previewRenderTracker(props, { lateStartWaitMs: 100 });
      const home = previewRenderPageProps("pages-Home-1", "/", 12);
      const plp = previewRenderPageProps("pages-PLP-2", "/medicamentos?page=3", 40);
      const pdp = previewRenderPageProps("pages-PDP-3", "/dipirona-1234567/p", 600);
      // ok
      r.asked({ ...home, trigger: "save" });
      r.ended("ok");
      // abandoned (replaced by a newer ask), then timeout
      r.asked({ ...plp, trigger: "save" });
      r.asked({ ...pdp, trigger: "variant" });
      r.ended("timeout");
      // error (no_start, sent after its wait)
      r.asked({ ...home, trigger: "pointer" });
      r.ended("error", { error_kind: "no_start" });
      jest.advanceTimersByTime(100);
      // abandoned: the preview went away
      r.asked({ ...plp, trigger: "save" });
      r.dispose();
      expect(sent.map((e) => [e.outcome, e.page_block, e.page_path, e.sections])).toEqual([
        ["ok", "pages-Home-1", "/", 12],
        ["abandoned", "pages-PLP-2", "/medicamentos", 40],
        ["timeout", "pages-PDP-3", "/:id/p", 500],
        ["error", "pages-Home-1", "/", 12],
        ["abandoned", "pages-PLP-2", "/medicamentos", 40],
      ]);
      for (const e of sent) {
        const ev = rumEvent({ flow: e.flow, outcome: e.outcome, duration_ms: 1, props: e });
        expect(ev?.props).toMatchObject({ page_block: e.page_block, page_path: e.page_path, sections: e.sections });
      }
    } finally {
      jest.useRealTimers();
    }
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

  test("the own publish's pointer: the very version the read after it brought, for OWN_PUBLISH_TRIGGER_MS", () => {
    const own = { pointer: "site.test/@2", at: 10_000 };
    expect(OWN_PUBLISH_TRIGGER_MS).toBe(5_000);
    expect(isOwnPublishPointer(own, ptr("", "2"), 10_000)).toBe(true);
    // Forced variants in the address: the version decides.
    expect(isOwnPublishPointer(own, ptr("?__variant=home%40sections%3D1", "2"), 10_000)).toBe(true);
    expect(isOwnPublishPointer(own, ptr("", "2"), 10_000 + OWN_PUBLISH_TRIGGER_MS)).toBe(true);
    expect(isOwnPublishPointer(own, ptr("", "2"), 10_001 + OWN_PUBLISH_TRIGGER_MS)).toBe(false);
    // Another version (a save after it, someone else's change): not the publish's.
    expect(isOwnPublishPointer(own, ptr("", "3"), 10_000)).toBe(false);
    expect(isOwnPublishPointer(null, ptr("", "2"), 10_000)).toBe(false);
    expect(isOwnPublishPointer(own, ptr("", "2"), 9_999)).toBe(false);
    expect(isOwnPublishPointer({ pointer: "no-version", at: 10_000 }, ptr("", "2"), 10_000)).toBe(false);
    expect(isOwnPublishPointer(own, "https://site.test/", 10_000)).toBe(false);
  });

  test("only the draft version moved: the same page, query and variants", () => {
    expect(onlyDraftVersionMoved(ptr("", "1"), ptr("", "2"))).toBe(true);
    expect(onlyDraftVersionMoved(ptr("", "1"), ptr("", "1"))).toBe(false);
    // A variant picked with the new version: not only the version.
    expect(onlyDraftVersionMoved(ptr("", "1"), ptr("?__variant=home%40sections%3D1", "2"))).toBe(false);
    expect(onlyDraftVersionMoved(ptr("", "1"), ptr("", "2").replace("/?", "/p?"))).toBe(false);
    expect(onlyDraftVersionMoved(ptr("", "1"), `${ptr("", "2")}&q=1`)).toBe(false);
    expect(onlyDraftVersionMoved("https://site.test/", ptr("", "1"))).toBe(false);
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

// A swap the bar gave up on (`timeout`, 15 s) said nothing of where it had stopped: on montecarlo-tanstack the timeouts
// went 0.6% -> 2.5% (all saves) once the 2 s `no_start` errors were gone. Each `timeout` / `abandoned` row now says
// whether the page had started the swap, when, whether its end went to a window no longer heard, and the frame loads.
describe("preview_render: where a swap the preview gave up on had stopped", () => {
  const STUDIO = "https://editor.test";
  const SITE = "https://site.test";
  const setup = () => {
    const frameA = { postMessage: () => {} };
    const frameB = { postMessage: () => {} };
    let frame: unknown = frameA;
    const seen: string[] = [];
    const host = new StudioChannelHost({
      studioOrigin: STUDIO,
      build: "",
      frame: () => frame as never,
      onSwapEnd: () => void seen.push("end"),
      onSwapFailed: (r) => void seen.push(`failed:${r}`),
    });
    const from = (source: unknown, data: unknown, origin = SITE) => host.handle({ origin, source: source as never, data });
    from(frameA, { type: "deco:ready" });
    from(frameA, { type: "deco:loaded", url: studioModuleUrl(STUDIO, "html-swap", "") });
    return { host, from, seen, frameA, frameB, setFrame: (f: unknown) => (frame = f) };
  };

  test("swapStageProps: each stage", () => {
    expect(swapStageProps(null)).toEqual({ swap_stage: "not_asked", start_ms: null });
    expect(swapStageProps({ startMs: null, endedElsewhere: false })).toEqual({ swap_stage: "asked", start_ms: null });
    expect(swapStageProps({ startMs: 41.6, endedElsewhere: false })).toEqual({ swap_stage: "started", start_ms: 42 });
    expect(swapStageProps({ startMs: 12, endedElsewhere: true })).toEqual({ swap_stage: "ended_elsewhere", start_ms: 12 });
  });

  test("host: no swap, asked, then started (start_ms from the ask, the first start only)", () => {
    const h = setup();
    expect(h.host.swapProgress).toBeNull();
    h.host.refresh(`${SITE}/?__draft=b`);
    expect(h.host.swapProgress).toEqual({ startMs: null, endedElsewhere: false });
    h.from(h.frameA, { type: "html-swap:start", id: 1 });
    const first = h.host.swapProgress?.startMs;
    expect(first).toBeGreaterThanOrEqual(0);
    h.from(h.frameA, { type: "html-swap:start", id: 1 });
    expect(h.host.swapProgress).toEqual({ startMs: first!, endedElsewhere: false });
    h.from(h.frameA, { type: "html-swap:end", id: 1 });
    expect(h.host.swapProgress).toBeNull();
    expect(h.seen).toEqual(["end"]);
  });

  test("host: an end from the document asked, once a frame loads behind it, is still ignored but noted", () => {
    const h = setup();
    h.host.refresh(`${SITE}/?__draft=b`);
    h.from(h.frameA, { type: "html-swap:start", id: 1 });
    h.setFrame(h.frameB);
    // Another swap's id, another origin, or a window never ready: not this swap's end.
    expect(h.from(h.frameA, { type: "html-swap:end", id: 7 })).toBe(false);
    expect(h.from(h.frameA, { type: "html-swap:end", id: 1 }, "https://evil.test")).toBe(false);
    expect(h.from({ postMessage: () => {} }, { type: "html-swap:end", id: 1 })).toBe(false);
    expect(h.host.swapProgress?.endedElsewhere).toBe(false);
    expect(h.from(h.frameA, { type: "html-swap:end", id: 1 })).toBe(false);
    expect(h.seen).toEqual([]);
    expect(h.host.swapProgress?.endedElsewhere).toBe(true);
    expect(swapStageProps(h.host.swapProgress).swap_stage).toBe("ended_elsewhere");
  });

  test("host: an error from there counts too; the abandoned swap is forgotten", () => {
    const h = setup();
    h.host.refresh(`${SITE}/?__draft=b`);
    h.setFrame(h.frameB);
    h.from(h.frameA, { type: "html-swap:error", id: 1, message: "x" });
    expect(h.host.swapProgress?.endedElsewhere).toBe(true);
    expect(h.seen).toEqual([]);
    h.host.abandonSwap();
    expect(h.host.swapProgress).toBeNull();
  });

  test("timeout row: the stage, start_ms, frame_loading and the frame loads while it ran", () => {
    capture();
    const r = previewRenderTracker(props);
    r.frameLoad(); // before any ask: not counted
    r.asked({ trigger: "save", since_ready_ms: 12_000 });
    r.frameLoad();
    r.frameLoad();
    r.ended("timeout", { ...swapStageProps({ startMs: 180, endedElsewhere: false }), frame_loading: true });
    expect(sent[0]).toMatchObject({ outcome: "timeout", trigger: "save", swap_stage: "started", start_ms: 180, frame_loading: true, frame_reloads: 2 });
  });

  test("abandoned rows: replaced (where the old one stopped) and on dispose; ok and error rows carry none of it", () => {
    capture();
    const r = previewRenderTracker(props);
    r.asked({ trigger: "save" });
    r.ended("ok");
    r.asked({ trigger: "variant" });
    r.asked({ trigger: "save" }, swapStageProps({ startMs: null, endedElsewhere: false }));
    r.frameLoad();
    r.dispose(swapStageProps(null));
    expect(sent.map((e) => [e.outcome, e.swap_stage, e.frame_reloads])).toEqual([
      ["ok", undefined, undefined],
      ["abandoned", "asked", 0],
      ["abandoned", "not_asked", 1],
    ]);
  });

  test("the new props pass the RUM schema; malformed ones are dropped", () => {
    const ok = rumEvent({
      flow: "preview_render",
      outcome: "timeout",
      duration_ms: 15_000,
      props: { trigger: "save", swap_stage: "started", start_ms: 180, frame_reloads: 0, frame_loading: false },
    });
    expect(ok?.props).toEqual({ trigger: "save", swap_stage: "started", start_ms: 180, frame_reloads: 0, frame_loading: false });
    expect(rumEvent({ flow: "preview_render", outcome: "timeout", duration_ms: 1, props: { start_ms: null } })?.props).toEqual({ start_ms: null });
    const bad = rumEvent({
      flow: "preview_render",
      outcome: "timeout",
      duration_ms: 1,
      props: { swap_stage: "hung", start_ms: -5, frame_reloads: 1.5 },
    });
    expect(bad?.props).toEqual({});
    expect(rumEvent({ flow: "preview_render", outcome: "timeout", duration_ms: 1, props: { start_ms: "180", frame_reloads: -1 } })?.props).toEqual({});
  });
});

// H-PR12: an `ok` row said only that the swap took ~1.2 s. Each ended swap now says where the time went: the ask until
// the page's start (`start_ms`), and the page's own parts from `html-swap:end` / `error` (html-swap.ts HtmlSwapTiming).
describe("preview_render: where an ended swap's time went", () => {
  const STUDIO = "https://editor.test";
  const SITE = "https://site.test";
  const PARTS = { mode: "html", ttfb_ms: 612.4, body_ms: 40, html_kb: 180, site_server_ms: 590, css_ms: 12, css_n: 3, apply_ms: 95 };
  const setup = () => {
    const frameA = { postMessage: () => {} };
    const ends: SwapEndInfo[] = [];
    const fails: [SwapFailure, SwapEndInfo][] = [];
    const host = new StudioChannelHost({
      studioOrigin: STUDIO,
      build: "",
      frame: () => frameA as never,
      onSwapEnd: (info) => void ends.push(info),
      onSwapFailed: (reason, info) => void fails.push([reason, info]),
    });
    const from = (data: unknown) => host.handle({ origin: SITE, source: frameA as never, data });
    from({ type: "deco:ready" });
    from({ type: "deco:loaded", url: studioModuleUrl(STUDIO, "html-swap", "") });
    return { host, from, ends, fails };
  };

  test("host: an end with the page's parts gives start_ms and the parts, rounded", () => {
    const h = setup();
    h.host.refresh(`${SITE}/?__draft=b`);
    h.from({ type: "html-swap:start", id: 1 });
    h.from({ type: "html-swap:end", id: 1, timing: PARTS });
    expect(h.ends).toHaveLength(1);
    expect(h.ends[0]!.startMs).toBeGreaterThanOrEqual(0);
    expect(h.ends[0]!.timing).toEqual({ ...PARTS, mode: "html", ttfb_ms: 612 });
  });

  test("host: a module of an older build (no timing) still ends the swap, without parts", () => {
    const h = setup();
    h.host.refresh(`${SITE}/?__draft=b`);
    h.from({ type: "html-swap:start", id: 1 });
    h.from({ type: "html-swap:end", id: 1 });
    expect(h.ends).toHaveLength(1);
    expect(h.ends[0]).not.toHaveProperty("timing");
    expect(swapEndProps(h.ends[0])).toEqual({ start_ms: Math.round(h.ends[0]!.startMs!) });
  });

  test("host: a page error carries its parts; a swap the new document ended carries none", () => {
    const h = setup();
    h.host.refresh(`${SITE}/?__draft=b`);
    h.from({ type: "html-swap:start", id: 1 });
    h.from({ type: "html-swap:error", id: 1, message: "x", timing: { mode: "html", ttfb_ms: 2_000 } });
    expect(h.fails).toHaveLength(1);
    expect(h.fails[0]![0]).toBe("page");
    expect(h.fails[0]![1].timing).toEqual({ mode: "html", ttfb_ms: 2_000 });
    h.host.refresh(`${SITE}/?__draft=c`);
    h.from({ type: "deco:ready" });
    expect(h.ends).toEqual([{ startMs: null }]);
  });

  test("host: the page's router refresh timed out: the failure says so (the preview reloads at once)", () => {
    const h = setup();
    h.host.refresh(`${SITE}/?__draft=b`);
    h.from({ type: "html-swap:start", id: 1 });
    h.from({ type: "html-swap:error", id: 1, message: "x", reason: "router_refresh_timeout", timing: { mode: "router", apply_ms: 5_003, cutoff_ms: 5_000 } });
    expect(h.fails).toHaveLength(1);
    expect(h.fails[0]![0]).toBe("router_refresh_timeout");
    expect(h.fails[0]![1].timing).toEqual({ mode: "router", apply_ms: 5_003, cutoff_ms: 5_000 });
    expect(h.host.swapProgress).toBeNull();
    // Its row (content.tsx onSwapFailed): an `error` sent at once, not held like `no_start`, and a valid RUM prop.
    capture();
    const r = previewRenderTracker(props);
    r.asked({ trigger: "save" });
    r.ended("error", { ...swapEndProps(h.fails[0]![1]), error_kind: h.fails[0]![0], frame_loading: false });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ outcome: "error", trigger: "save", error_kind: "router_refresh_timeout", swap_mode: "router", apply_ms: 5_003, cutoff_ms: 5_000 });
    expect(rumEvent({ flow: "preview_render", outcome: "error", duration_ms: 5_100, props: { error_kind: "router_refresh_timeout", cutoff_ms: 5_000 } })?.props).toEqual({ error_kind: "router_refresh_timeout", cutoff_ms: 5_000 });
  });

  test("swapErrorReason: only a known reason; anything else from the page is `page`", () => {
    expect(swapErrorReason("router_refresh_timeout")).toBe("router_refresh_timeout");
    expect(swapErrorReason(undefined)).toBe("page");
    expect(swapErrorReason("no_start")).toBe("page");
    expect(swapErrorReason("evil reason with spaces")).toBe("page");
    expect(swapErrorReason({ toString: () => "router_refresh_timeout" })).toBe("page");
  });

  test("swapTimingOf: only known fields, finite numbers from 0 to an hour; nothing else from the page", () => {
    expect(swapTimingOf(undefined)).toBeUndefined();
    expect(swapTimingOf("1200")).toBeUndefined();
    expect(swapTimingOf({})).toBeUndefined();
    expect(
      swapTimingOf({
        mode: "morph",
        ttfb_ms: "300",
        body_ms: -1,
        css_ms: Number.NaN,
        apply_ms: Infinity,
        html_kb: 4 * 3_600_000,
        css_n: 2.4,
        url: "https://site.test/secret",
        html: "<p>content</p>",
      }),
    ).toEqual({ css_n: 2 });
  });

  test("swapEndProps: start_ms always, each part only when sent", () => {
    expect(swapEndProps(null)).toEqual({ start_ms: null });
    expect(swapEndProps({ startMs: 41.6 })).toEqual({ start_ms: 42 });
    expect(swapEndProps({ startMs: 10, timing: { mode: "router", apply_ms: 400 } })).toEqual({ start_ms: 10, swap_mode: "router", apply_ms: 400 });
    expect(swapEndProps({ startMs: 10, timing: { mode: "html", ttfb_ms: 612, body_ms: 40, html_kb: 180, site_server_ms: 590, css_ms: 12, css_n: 3, apply_ms: 95 } })).toEqual({
      start_ms: 10,
      swap_mode: "html",
      ttfb_ms: 612,
      body_ms: 40,
      html_kb: 180,
      site_server_ms: 590,
      css_ms: 12,
      css_n: 3,
      apply_ms: 95,
    });
  });

  test("the ok row carries them, and the RUM schema keeps them bounded", () => {
    capture();
    const r = previewRenderTracker(props);
    r.asked({ trigger: "save" });
    r.ended("ok", swapEndProps({ startMs: 30, timing: { mode: "html", ttfb_ms: 612, body_ms: 40, html_kb: 180, css_ms: 12, css_n: 3, apply_ms: 95 } }));
    expect(sent[0]).toMatchObject({ outcome: "ok", trigger: "save", start_ms: 30, swap_mode: "html", ttfb_ms: 612, apply_ms: 95 });
    const ev = rumEvent({ flow: "preview_render", outcome: "ok", duration_ms: 820, props: sent[0] });
    expect(ev?.props).toMatchObject({ start_ms: 30, swap_mode: "html", ttfb_ms: 612, body_ms: 40, html_kb: 180, css_ms: 12, css_n: 3, apply_ms: 95 });
    const bad = rumEvent({
      flow: "preview_render",
      outcome: "ok",
      duration_ms: 1,
      props: { swap_mode: "morph", ttfb_ms: -5, body_ms: "40", html_kb: 1.5, site_server_ms: 2 * 3_600_000, css_n: 5_000, apply_ms: 7, page_url: "https://site.test/" },
    });
    expect(bad?.props).toEqual({ apply_ms: 7 });
  });
});

// RUM, one day: 48 of 566 `preview_render` rows were `abandoned`, and in 30 of them a newer save had replaced the swap
// (the expected end during a burst of saves). They now say so, so the rest (unmount, navigation) can be told apart.
describe("preview_render: a swap a newer one replaced says superseded", () => {
  test("replaced by a new save: abandoned, superseded true, superseded_by save", () => {
    capture();
    const r = previewRenderTracker(props);
    r.asked({ trigger: "save" });
    r.asked({ trigger: "save" }, swapStageProps({ startMs: 120, endedElsewhere: false }));
    r.ended("ok");
    expect(sent.map((e) => [e.outcome, e.superseded, e.superseded_by])).toEqual([
      ["abandoned", true, "save"],
      ["ok", undefined, undefined],
    ]);
    expect(sent[0]).toMatchObject({ trigger: "save", swap_stage: "started", start_ms: 120, frame_reloads: 0 });
  });

  test("superseded_by is the newer ask's trigger (variant, pointer); left out when unknown", () => {
    capture();
    const r = previewRenderTracker(props);
    r.asked({ trigger: "save" });
    r.asked({ trigger: "variant" });
    r.asked({ trigger: "pointer" });
    r.asked({});
    r.ended("ok");
    expect(sent.map((e) => [e.outcome, e.superseded, e.superseded_by])).toEqual([
      ["abandoned", true, "variant"],
      ["abandoned", true, "pointer"],
      ["abandoned", true, undefined],
      ["ok", undefined, undefined],
    ]);
  });

  test("abandoned because the preview went away (unmount, navigation): no superseded", () => {
    capture();
    const r = previewRenderTracker(props);
    r.asked({ trigger: "save" });
    r.dispose(swapStageProps(null));
    const r2 = previewRenderTracker(props);
    r2.asked({ trigger: "save" });
    r2.ended("abandoned");
    expect(sent.map((e) => e.outcome)).toEqual(["abandoned", "abandoned"]);
    for (const e of sent) {
      expect("superseded" in e).toBe(false);
      expect("superseded_by" in e).toBe(false);
    }
  });

  test("ok, error and timeout rows are unchanged: no superseded", () => {
    jest.useFakeTimers();
    try {
      capture();
      const r = previewRenderTracker(props, { lateStartWaitMs: 10 });
      r.asked({ trigger: "save" });
      r.ended("ok");
      r.asked({ trigger: "save" });
      r.ended("error", { error_kind: "fetch" });
      r.asked({ trigger: "save" });
      r.ended("timeout");
      expect(sent.map((e) => e.outcome)).toEqual(["ok", "error", "timeout"]);
      for (const e of sent) expect("superseded" in e || "superseded_by" in e).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  test("the RUM schema keeps superseded / superseded_by; malformed ones are dropped", () => {
    const ok = rumEvent({ flow: "preview_render", outcome: "abandoned", duration_ms: 900, props: { trigger: "save", superseded: true, superseded_by: "save" } });
    expect(ok?.props).toEqual({ trigger: "save", superseded: true, superseded_by: "save" });
    const bad = rumEvent({ flow: "preview_render", outcome: "abandoned", duration_ms: 900, props: { superseded: "yes", superseded_by: "typing" } });
    expect(bad?.props).toEqual({});
    expect(rumEvent({ flow: "preview_render", outcome: "abandoned", duration_ms: 1, props: { superseded: false } })?.props).toEqual({});
  });
});
