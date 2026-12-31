// The editor's flow timings (web/editor/perf.ts): the event's shape, no message in an error, the content_change span,
// and nothing without a sink.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { CmsError } from "../web/editor/cms";
import {
  contentChangeTracker,
  EDITOR_BACKEND,
  editorFlowError,
  previewLoadTracker,
  previewMount,
  previewPageProps,
  previewRemountProps,
  resetPreviewMounts,
  previewRenderPageProps,
  RUM_SECTIONS_MAX,
  rumSectionCount,
  reportEditorFlow,
  rumPageBlock,
  rumPagePath,
  reportSectionOpen,
  sectionOpenLoads,
  saveTiming,
  newSaveTrace,
  saveConflictProps,
  setEditorFlowHost,
  setEditorFlowSink,
  type EditorFlowProps,
} from "../web/editor/perf";
import { rumEvent } from "../src/rum-schema";

let sent: EditorFlowProps[] = [];
const capture = () => {
  sent = [];
  setEditorFlowSink((d) => sent.push(d));
};
afterEach(() => {
  setEditorFlowSink(null);
  setEditorFlowHost(null);
});

describe("reportEditorFlow", () => {
  test("no sink: nothing is sent and nothing throws", () => {
    setEditorFlowSink(null);
    expect(() => reportEditorFlow("save", "ok", performance.now())).not.toThrow();
  });

  test("the event has Studio's props and editor v8", () => {
    capture();
    reportEditorFlow("save", "ok", performance.now() - 50, { backend: EDITOR_BACKEND, blocks: 1 });
    expect(sent).toHaveLength(1);
    const e = sent[0]!;
    expect(e).toMatchObject({ flow: "save", outcome: "ok", backend: "v8_hosted", blocks: 1, editor: "v8" });
    expect(e.duration_ms as number).toBeGreaterThanOrEqual(49);
    expect(Number.isInteger(e.duration_ms)).toBe(true);
  });

  test("a clock that went back is 0 ms, never negative", () => {
    capture();
    reportEditorFlow("publish", "ok", performance.now() + 1000);
    expect(sent[0]!.duration_ms).toBe(0);
  });

  test("the props cannot replace flow, outcome, duration or editor", () => {
    capture();
    reportEditorFlow("save", "error", performance.now(), { flow: "x", outcome: "x", duration_ms: -1, editor: "x" });
    expect(sent[0]).toMatchObject({ flow: "save", outcome: "error", editor: "v8" });
    expect(sent[0]!.duration_ms).toBeGreaterThanOrEqual(0);
  });

  test("a sink that throws does not break the editor", () => {
    setEditorFlowSink(() => {
      throw new Error("host gone");
    });
    expect(() => reportEditorFlow("save", "ok", performance.now())).not.toThrow();
  });
});

describe("where the editor runs", () => {
  test("no host known yet: no host or transport", () => {
    capture();
    reportEditorFlow("save", "ok", performance.now());
    expect(sent[0]).not.toHaveProperty("host");
    expect(sent[0]).not.toHaveProperty("transport");
  });

  test("every flow says the host; save and publish also say the transport", () => {
    capture();
    setEditorFlowHost("studio");
    reportEditorFlow("save", "ok", performance.now());
    reportEditorFlow("publish", "ok", performance.now());
    reportEditorFlow("preview_load", "ok", performance.now());
    reportEditorFlow("section_open", "ok", performance.now());
    expect(sent.map((e) => [e.flow, e.host, e.transport])).toEqual([
      ["save", "studio", "studio_proxy"],
      ["publish", "studio", "studio_proxy"],
      ["preview_load", "studio", undefined],
      ["section_open", "studio", undefined],
    ]);
  });

  test("each host's transport", () => {
    capture();
    for (const h of ["studio", "mcp_app", "standalone"] as const) {
      setEditorFlowHost(h);
      reportEditorFlow("save", "ok", performance.now());
    }
    expect(sent.map((e) => [e.host, e.transport])).toEqual([
      ["studio", "studio_proxy"],
      ["mcp_app", "host_proxy"],
      ["standalone", "direct"],
    ]);
  });

  test("the props cannot replace the host or transport", () => {
    capture();
    setEditorFlowHost("standalone");
    reportEditorFlow("save", "ok", performance.now(), { host: "x", transport: "x" });
    expect(sent[0]).toMatchObject({ host: "standalone", transport: "direct" });
  });

  test("the schema keeps the known values and drops anything else", () => {
    capture();
    for (const h of ["studio", "mcp_app", "standalone"] as const) {
      setEditorFlowHost(h);
      reportEditorFlow("publish", "ok", performance.now());
    }
    for (const e of sent) {
      const { flow, outcome, duration_ms, editor: _editor, ...props } = e;
      expect(rumEvent({ flow, outcome, duration_ms, props })!.props).toEqual({ host: e.host!, transport: e.transport! });
    }
    const bad = rumEvent({ flow: "save", outcome: "ok", duration_ms: 1, props: { host: "editor.decocms.com", transport: "https://studio" } });
    expect(bad!.props).toEqual({});
    expect(rumEvent({ flow: "save", outcome: "ok", duration_ms: 1, props: { host: "Studio", transport: 1 } })!.props).toEqual({});
  });
});

describe("editorFlowError", () => {
  test("a CMS error: its kind, code and status, never its message", () => {
    const props = editorFlowError(new CmsError("block home of ana@example.com", 409, "publish_conflict"));
    expect(props).toEqual({ error_kind: "CmsError", error_code: "publish_conflict", error_status: 409 });
    expect(JSON.stringify(props)).not.toContain("ana@example.com");
  });
  test("a JSON-RPC code is a number", () => {
    expect(editorFlowError(new CmsError("x", 200, -32002))).toEqual({ error_kind: "CmsError", error_code: -32002, error_status: 200 });
  });
  test("another error: its name only", () => {
    expect(editorFlowError(new TypeError("secret text"))).toEqual({ error_kind: "TypeError" });
  });
  test("not an Error: its type", () => {
    expect(editorFlowError("secret text")).toEqual({ error_kind: "string" });
  });
});

describe("saveConflictProps", () => {
  test("no conflict: nothing", () => {
    expect(saveConflictProps({ ...newSaveTrace(), ok: true, timed: true, timing: { server_ms: 1 }, firstRoundMs: 10 }, 1, 100)).toEqual({});
  });
  test("a conflict settled in a second round: why, the rounds' times and the last round's server share", () => {
    const trace = { ...newSaveTrace(), ok: true, timed: true, timing: saveTiming('do;desc="7 ops 140ms run 180ms wait 3ms max 90ms";dur=420, total;dur=470'), firstRoundMs: 812.4, conflictAt: 1000, reason: "draft_emptied" as const, readMs: 250.6 };
    expect(saveConflictProps(trace, 2, 3500)).toEqual({ rebase_reason: "draft_emptied", first_round_ms: 812, rebase_ms: 2500, reconcile_read_ms: 251, server_timing: "present", last_server_ms: 470, last_do_ms: 420, last_do_run_ms: 180, last_do_ops: 7, last_do_r2_ms: 140, last_do_wait_ms: 3 });
  });
  test("a last answer without Server-Timing: absent, no last_* keys", () => {
    expect(saveConflictProps({ ...newSaveTrace(), ok: true, conflictAt: 0, firstRoundMs: 5, reason: "guard_only" }, 2, 10)).toEqual({ rebase_reason: "guard_only", first_round_ms: 5, rebase_ms: 10, reconcile_read_ms: 0, server_timing: "absent" });
  });
  test("a flow that ended refused (one round, or a last round refused): no server_timing; no reason known: unknown", () => {
    expect(saveConflictProps({ ...newSaveTrace(), conflictAt: 0, firstRoundMs: 5 }, 1, 10)).toEqual({ rebase_reason: "unknown", first_round_ms: 5, rebase_ms: 10, reconcile_read_ms: 0 });
    expect(saveConflictProps({ ...newSaveTrace(), conflictAt: 0, firstRoundMs: 5, reason: "other_writer" }, 3, 10)).not.toHaveProperty("server_timing");
  });
});

describe("saveTiming", () => {
  test("the tools route's header: the Worker's total, the object's call and its own run", () => {
    expect(saveTiming('do;desc="7 ops 140ms run 180ms";dur=420.4, cms;dur=455, total;dur=470')).toEqual({ do_ms: 420, do_run_ms: 180, do_ops: 7, do_r2_ms: 140, server_ms: 470 });
  });
  test("the object's extra fields: slowest operation, KB read, the instance's age and requests, cached KB, sockets", () => {
    expect(saveTiming('do;desc="15 ops 645ms run 564ms max 90ms read 412kb age 3600s reqs 812 cache 2048kb ws 3";dur=700')).toEqual({
      do_ms: 700,
      do_run_ms: 564,
      do_ops: 15,
      do_r2_ms: 645,
      do_r2_max_ms: 90,
      do_read_kb: 412,
      do_age_s: 3600,
      do_reqs: 812,
      do_cache_kb: 2048,
      do_ws: 3,
    });
  });
  test("what came before and after the run: the object's whole time, the lock's wait, the request body", () => {
    expect(saveTiming('do;desc="9 ops 500ms run 480ms max 175ms read 159kb age 52s reqs 20 cache 193kb ws 4 in 495ms wait 0ms body 2ms sent 150kb";dur=738')).toMatchObject({
      do_ms: 738,
      do_run_ms: 480,
      do_in_ms: 495,
      do_wait_ms: 0,
      do_body_ms: 2,
      do_sent_kb: 150,
      do_read_kb: 159,
      do_ws: 4,
    });
  });
  test("no header, or one without these entries: nothing", () => {
    expect(saveTiming(null)).toEqual({});
    expect(saveTiming("app;dur=3, total")).toEqual({});
  });
});

describe("reportSectionOpen", () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  // A frame every 5 ms.
  let raf: typeof requestAnimationFrame;
  beforeEach(() => {
    raf = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 5)) as typeof raf;
  });
  afterEach(() => {
    globalThis.requestAnimationFrame = raf;
  });
  const deferred = () => {
    let resolve!: () => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<void>((res, rej) => ((resolve = res), (reject = rej)));
    return { promise, resolve, reject };
  };

  test("nothing to load: sent after the next frame, waited_blocks 0, final_ms is the duration", async () => {
    capture();
    reportSectionOpen({ source: "list", backend: EDITOR_BACKEND });
    expect(sent).toHaveLength(0);
    await wait(30);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ flow: "section_open", outcome: "ok", source: "list", editor: "v8", waited_blocks: 0, blocks_failed: 0 });
    expect(sent[0]!.final_ms).toBe(sent[0]!.duration_ms);
    expect(sent[0]).not.toHaveProperty("blocks_outcome");
  });

  test("the form loads saved blocks: ok at the first paint, final_ms once they are loaded and drawn", async () => {
    capture();
    reportSectionOpen({ source: "preview", backend: EDITOR_BACKEND });
    const a = deferred();
    const b = deferred();
    sectionOpenLoads(["Header"], a.promise);
    sectionOpenLoads(["Footer", "Header"], b.promise);
    await wait(30);
    expect(sent).toHaveLength(0);
    a.resolve();
    await wait(20);
    expect(sent).toHaveLength(0);
    b.resolve();
    await wait(30);
    expect(sent).toHaveLength(1);
    const e = sent[0]!;
    expect(e).toMatchObject({ flow: "section_open", outcome: "ok", waited_blocks: 2, blocks_failed: 0, blocks_outcome: "ok" });
    // The duration is the first paint; final_ms comes after both loads (50 ms after the click at least).
    expect(e.final_ms as number).toBeGreaterThanOrEqual(50);
    expect((e.final_ms as number) - (e.duration_ms as number)).toBeGreaterThanOrEqual(20);
  });

  test("a load that starts once another ended (a block inside a loaded one) is waited for too", async () => {
    capture();
    reportSectionOpen({ source: "list", backend: EDITOR_BACKEND });
    const a = deferred();
    const b = deferred();
    sectionOpenLoads(["Shelf"], a.promise);
    await wait(20);
    a.resolve();
    await Promise.resolve();
    sectionOpenLoads(["Product"], b.promise);
    await wait(30);
    expect(sent).toHaveLength(0);
    b.resolve();
    await wait(30);
    expect(sent[0]).toMatchObject({ waited_blocks: 2, blocks_outcome: "ok" });
  });

  test("a load that fails: blocks_failed, blocks_outcome error, final_ms null, the open still ok", async () => {
    capture();
    reportSectionOpen({ source: "list", backend: EDITOR_BACKEND });
    const a = deferred();
    sectionOpenLoads(["Header"], a.promise);
    await wait(20);
    a.reject(new Error("gone"));
    await wait(5);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ outcome: "ok", waited_blocks: 1, blocks_failed: 1, blocks_outcome: "error", final_ms: null });
  });

  test("not loaded in time: blocks_outcome timeout, final_ms null; a late load adds nothing", async () => {
    capture();
    reportSectionOpen({ source: "list", backend: EDITOR_BACKEND }, { finalWaitMs: 40 });
    const a = deferred();
    sectionOpenLoads(["Header"], a.promise);
    await wait(60);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ outcome: "ok", waited_blocks: 1, blocks_outcome: "timeout", final_ms: null });
    a.resolve();
    await wait(30);
    expect(sent).toHaveLength(1);
  });

  test("another section opened while waiting: the first is abandoned, the loads after count for the second", async () => {
    capture();
    reportSectionOpen({ source: "list", backend: EDITOR_BACKEND });
    const a = deferred();
    sectionOpenLoads(["Header"], a.promise);
    await wait(20);
    reportSectionOpen({ source: "preview", backend: EDITOR_BACKEND });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ source: "list", outcome: "ok", waited_blocks: 1, blocks_outcome: "abandoned", final_ms: null });
    const b = deferred();
    sectionOpenLoads(["Footer"], b.promise);
    a.resolve();
    b.resolve();
    await wait(30);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({ source: "preview", waited_blocks: 1, blocks_outcome: "ok" });
  });

  test("a load with no open being timed (the open was already sent) is not counted", async () => {
    capture();
    reportSectionOpen({ source: "list", backend: EDITOR_BACKEND });
    await wait(30);
    const a = deferred();
    sectionOpenLoads(["Header"], a.promise);
    a.resolve();
    await wait(30);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ waited_blocks: 0 });
  });

  test("no sink: no frame is asked for, and a load is ignored", () => {
    setEditorFlowSink(null);
    let asked = false;
    globalThis.requestAnimationFrame = (() => ((asked = true), 0)) as typeof raf;
    reportSectionOpen({});
    expect(asked).toBe(false);
    expect(() => sectionOpenLoads(["Header"], Promise.reject(new Error("x")))).not.toThrow();
  });
});

describe("contentChangeTracker", () => {
  const props = () => ({ surface: "draft", backend: EDITOR_BACKEND });
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  test("one edit: from its save until the preview is idle, once", async () => {
    capture();
    const t = contentChangeTracker(props, 5);
    t.save("saving");
    t.settle(true, false);
    t.save("saved");
    t.settle(false, false);
    t.settle(false, false);
    await wait(20);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ flow: "content_change", outcome: "ok", kind: "edit", writes: 1, failed_writes: 0, waited_for_preview: true, surface: "draft" });
    expect(typeof sent[0]!.save_ms).toBe("number");
    expect(typeof sent[0]!.preview_ms).toBe("number");
  });

  test("idle between the save and the swap it starts: the flow goes on, and ends when the swap does", async () => {
    capture();
    const t = contentChangeTracker(props, 30);
    const started = performance.now();
    t.save("saving");
    t.save("saved");
    t.settle(false, false); // the save answered; the swap starts in the next effect
    await wait(5);
    t.settle(true, false); // swapping
    await wait(40);
    expect(sent).toHaveLength(0);
    const swapEnded = performance.now();
    t.settle(false, false);
    await wait(60);
    expect(sent).toHaveLength(1);
    // The end is when it went idle, not when that was confirmed.
    expect(sent[0]!.duration_ms as number).toBeGreaterThanOrEqual(45);
    expect(sent[0]!.duration_ms as number).toBeLessThanOrEqual(Math.ceil(swapEnded - started) + 1);
  });

  test("saves before the preview shows the change extend it", async () => {
    capture();
    const t = contentChangeTracker(props, 5);
    t.save("saving");
    t.save("saved");
    t.save("saving");
    t.save("saved");
    t.settle(false, false);
    await wait(20);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.writes).toBe(2);
  });

  test("a save once the preview showed the change is the next change", async () => {
    capture();
    const t = contentChangeTracker(props, 50);
    t.save("saving");
    t.save("saved");
    t.settle(false, false);
    t.save("saving");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.writes).toBe(1);
    t.save("saved");
    t.settle(false, false);
    await wait(70);
    expect(sent).toHaveLength(2);
  });

  test("a page navigation (busy without a save) is not a change", async () => {
    capture();
    const t = contentChangeTracker(props, 5);
    t.settle(true, false);
    t.settle(false, false);
    t.save("saved");
    t.abandon();
    await wait(20);
    expect(sent).toHaveLength(0);
  });

  test("a failed save is an error, without the preview", async () => {
    capture();
    const t = contentChangeTracker(props, 5);
    t.save("saving");
    t.save("error");
    t.settle(false, false);
    await wait(20);
    expect(sent[0]).toMatchObject({ outcome: "error", failed_writes: 1, waited_for_preview: false, preview_ms: null });
  });

  test("a conflict that waits for the person", async () => {
    capture();
    const t = contentChangeTracker(props, 5);
    t.save("saving");
    t.save("idle");
    t.settle(false, false);
    await wait(20);
    expect(sent[0]!.outcome).toBe("needs_input");
  });

  test("the bar gave up: timeout", async () => {
    capture();
    const t = contentChangeTracker(props, 5);
    t.save("saving");
    t.save("saved");
    t.settle(false, true);
    await wait(20);
    expect(sent[0]!.outcome).toBe("timeout");
  });

  test("the preview closed first: abandoned, once", async () => {
    capture();
    const t = contentChangeTracker(props, 5);
    t.save("saving");
    t.abandon();
    t.abandon();
    await wait(20);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.outcome).toBe("abandoned");
  });

  test("chained saves in one task (the effect sees one `saving`) are each counted, with their own time", async () => {
    capture();
    const t = contentChangeTracker(props, 5);
    t.save("saving"); // the only state the effect sees: saved and the next saving land in one render
    const at = performance.now();
    t.saveCall({ startedAt: at, endedAt: at + 1000, waitMs: 0 });
    t.saveCall({ startedAt: at + 1000, endedAt: at + 2200, waitMs: 700 });
    t.saveCall({ startedAt: at + 2200, endedAt: at + 3000, waitMs: 300 });
    t.save("saved");
    t.settle(false, false);
    await wait(20);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ writes: 1, saves: 3, save_busy_ms: 3000, save_wait_ms: 1000 });
  });

  test("one save: one call, its time inside the flow (a call that began before the flow counts from its start)", async () => {
    capture();
    const before = performance.now() - 50;
    const t = contentChangeTracker(props, 5);
    t.save("saving");
    await wait(10);
    t.saveCall({ startedAt: before, endedAt: performance.now(), waitMs: 0 });
    t.save("saved");
    t.settle(false, false);
    await wait(20);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ writes: 1, saves: 1, save_wait_ms: 0 });
    expect(sent[0]!.save_busy_ms as number).toBeGreaterThanOrEqual(9);
    expect(sent[0]!.save_busy_ms as number).toBeLessThanOrEqual(sent[0]!.save_ms as number);
  });

  test("a save call with no flow open is not counted (nor carried into the next one)", async () => {
    capture();
    const t = contentChangeTracker(props, 5);
    const at = performance.now();
    t.saveCall({ startedAt: at, endedAt: at + 100, waitMs: 0 });
    t.save("saving");
    t.save("saved");
    t.settle(false, false);
    await wait(20);
    expect(sent[0]).toMatchObject({ saves: 0, save_busy_ms: 0, save_wait_ms: 0 });
  });

  test("closed while its idle was being confirmed: it ends as it was, at once", () => {
    capture();
    const t = contentChangeTracker(props, 1000);
    t.save("saving");
    t.save("saved");
    t.settle(false, false);
    t.abandon();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.outcome).toBe("ok");
  });
});

describe("previewLoadTracker", () => {
  const props = () => ({ surface: "draft", backend: EDITOR_BACKEND });
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const make = () => previewLoadTracker(props, { timeoutMs: 40, graceMs: 20, finalWaitMs: 30 });

  test("loaded and the page said deco:ready: ok, ending at the load", async () => {
    capture();
    const t = make();
    t.requested();
    await wait(5);
    t.final();
    t.loaded(true);
    await wait(10);
    t.ready();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ flow: "preview_load", outcome: "ok", surface: "draft" });
    expect(sent[0]!.duration_ms as number).toBeLessThan(14);
    expect(typeof sent[0]!.page_age_ms).toBe("number");
  });

  test("request_ms and ready_ms split the duration: asked for, then deco:ready, then the load", async () => {
    capture();
    const t = make();
    await wait(5);
    t.requested();
    await wait(5);
    t.ready();
    t.ready();
    await wait(5);
    t.loaded(true);
    t.final();
    const e = sent[0]!;
    expect(e.outcome).toBe("ok");
    const [request, ready, duration] = [e.request_ms as number, e.ready_ms as number, e.duration_ms as number];
    expect(request).toBeGreaterThanOrEqual(4);
    expect(ready).toBeGreaterThan(request);
    expect(duration).toBeGreaterThanOrEqual(ready);
  });

  test("no deco:ready: ready_ms is null", async () => {
    capture();
    const t = make();
    t.requested();
    t.loaded(true);
    await wait(40);
    expect(sent[0]).toMatchObject({ outcome: "error", error_kind: "no_channel", ready_ms: null });
    expect(typeof sent[0]!.request_ms).toBe("number");
  });

  test("deco:ready before the load event: ok at the load", () => {
    capture();
    const t = make();
    t.requested();
    t.ready();
    expect(sent).toHaveLength(0);
    t.loaded(true);
    t.final();
    expect(sent[0]!.outcome).toBe("ok");
  });

  test("the first load is the page asked for: final_ms is the load, sent at once", () => {
    capture();
    const t = make();
    t.requested();
    t.ready();
    t.final(undefined, "first_load");
    t.loaded(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.final_ms).toBe(sent[0]!.duration_ms);
    expect(sent[0]!.final_step).toBe("first_load");
  });

  test("the first load has one time, however long the editor takes between final and loaded, in both orders", () => {
    const clock = spyOn(performance, "now");
    try {
      for (const finalFirst of [true, false]) {
        capture();
        clock.mockReturnValue(1_000);
        const t = make();
        t.requested();
        t.ready();
        // What the preview does in one `load` event: 45.4 ms and 45.6 ms round to two numbers.
        clock.mockReturnValue(1_045.4);
        if (finalFirst) t.final(undefined, "first_load");
        else t.loaded(true);
        clock.mockReturnValue(1_045.6);
        if (finalFirst) t.loaded(true);
        else t.final(1_045.4 - 1, "first_load");
        expect(sent).toHaveLength(1);
        expect([finalFirst, sent[0]!.final_ms]).toEqual([finalFirst, sent[0]!.duration_ms]);
      }
    } finally {
      clock.mockRestore();
    }
  });

  test("final_step says how the page asked for came on screen; null when it never did", async () => {
    capture();
    const a = make();
    a.requested();
    a.ready();
    a.final(undefined, "first_load");
    a.loaded(true);
    const b = make();
    b.requested();
    b.ready();
    b.loaded(true);
    b.final(undefined, "swap");
    b.final(undefined, "reload");
    const c = make();
    c.requested();
    c.ready();
    c.loaded(true);
    await wait(40);
    expect(sent.map((e) => e.final_step)).toEqual(["first_load", "swap", null]);
  });

  test("a page variant loads after the first load: ok at the first load, final_ms at the variant, sent then", async () => {
    capture();
    const t = make();
    t.requested();
    t.ready();
    t.loaded(true);
    expect(sent).toHaveLength(0);
    await wait(10);
    t.final();
    t.final();
    expect(sent).toHaveLength(1);
    const e = sent[0]!;
    expect(e.outcome).toBe("ok");
    expect(e.final_ms as number).toBeGreaterThanOrEqual((e.duration_ms as number) + 9);
    expect(e.final_step).toBeNull();
  });

  test("final with a past time (the page on screen was already the one asked for): that time", async () => {
    capture();
    const t = make();
    t.requested();
    t.ready();
    t.loaded(true);
    const at = performance.now();
    await wait(10);
    t.final(at);
    expect(sent[0]!.final_ms as number).toBeLessThan((sent[0]!.duration_ms as number) + 5);
  });

  test("the page asked for never shows: still ok, sent after the wait with final_ms null", async () => {
    capture();
    const t = make();
    t.requested();
    t.ready();
    t.loaded(true);
    await wait(10);
    expect(sent).toHaveLength(0);
    await wait(30);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ outcome: "ok", final_ms: null });
    t.final();
    expect(sent).toHaveLength(1);
  });

  test("closed while waiting for the page asked for: ok as decided, final_ms null", () => {
    capture();
    const t = make();
    t.requested();
    t.ready();
    t.loaded(true);
    t.dispose();
    expect(sent.map((e) => [e.outcome, e.final_ms])).toEqual([["ok", null]]);
  });

  test("an error outcome does not wait for the page asked for", () => {
    capture();
    const t = make();
    t.requested();
    t.loaded(false);
    expect(sent[0]).toMatchObject({ outcome: "error", error_kind: "load_error", final_ms: null });
  });

  test("loaded without deco:ready (an error page, a 500): error no_channel", async () => {
    capture();
    const t = make();
    t.requested();
    t.loaded(true);
    await wait(40);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ outcome: "error", error_kind: "no_channel" });
  });

  test("the frame's error event: error load_error", () => {
    capture();
    const t = make();
    t.requested();
    t.loaded(false);
    expect(sent[0]).toMatchObject({ outcome: "error", error_kind: "load_error" });
  });

  test("never loads: timeout, once; a late load adds nothing", async () => {
    capture();
    const t = make();
    t.requested();
    await wait(60);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.outcome).toBe("timeout");
    t.loaded(true);
    t.ready();
    expect(sent).toHaveLength(1);
  });

  test("no preview address (never asked for): nothing, not a timeout", async () => {
    capture();
    const t = make();
    await wait(60);
    t.dispose();
    expect(sent).toHaveLength(0);
  });

  test("closed before it loaded: abandoned", () => {
    capture();
    const t = make();
    t.requested();
    t.dispose();
    t.loaded(true);
    expect(sent.map((e) => e.outcome)).toEqual(["abandoned"]);
  });
});

describe("preview_load's page", () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  test("the page's block and path, read when the frame was asked for, not when it is sent", async () => {
    capture();
    let page = { block: "pages-Home-123", path: "/" };
    const t = previewLoadTracker(() => ({ surface: "draft" }), {
      timeoutMs: 40,
      graceMs: 20,
      finalWaitMs: 30,
      page: () => previewPageProps(page.block, page.path),
    });
    t.requested();
    page = { block: "pages-PDP-9", path: "/x/p" };
    t.ready();
    t.loaded(true);
    t.final();
    await wait(1);
    expect(sent[0]).toMatchObject({ flow: "preview_load", outcome: "ok", page_block: "pages-Home-123", page_path: "/" });
  });

  test("no page getter: no page props; one that throws breaks nothing", async () => {
    capture();
    const a = previewLoadTracker(() => ({}), { timeoutMs: 40 });
    a.requested();
    a.ready();
    a.loaded(true);
    a.final();
    const b = previewLoadTracker(() => ({}), {
      timeoutMs: 40,
      page: () => {
        throw new Error("x");
      },
    });
    b.requested();
    b.ready();
    b.loaded(true);
    b.final();
    expect(sent).toHaveLength(2);
    for (const e of sent) expect("page_block" in e || "page_path" in e).toBe(false);
  });

  test("the block name is a RUM label", () => {
    expect(rumPageBlock("pages-Home-3f2a")).toBe("pages-Home-3f2a");
    expect(rumPageBlock("Black Friday / Ofertas")).toBe("Black_Friday_Ofertas");
    expect(rumPageBlock("x".repeat(100))).toHaveLength(64);
    expect(rumPageBlock(null)).toBeNull();
    expect(rumPageBlock("")).toBeNull();
  });

  test("the path: no query or hash, ids and odd segments redacted", () => {
    expect(rumPagePath("/")).toBe("/");
    expect(rumPagePath("/medicamentos/dor-e-febre?page=2#top")).toBe("/medicamentos/dor-e-febre");
    expect(rumPagePath("/dipirona-500mg-10-comprimidos-1234567/p?skuId=9")).toBe("/:id/p");
    expect(rumPagePath("/pedido/2024/a1b2c3d4e5f6a7b8")).toBe("/pedido/:id/:id");
    expect(rumPagePath("/conta/joao@example.com")).toBe("/conta/:x");
    expect(rumPagePath("/busca/protetor%20solar")).toBe("/busca/:x");
    expect(rumPagePath("/s/" + "a".repeat(60))).toBe("/s/:id");
    expect(rumPagePath("/a/b/c/d/e/f/g/h")).toBe("/a/b/c/d/e/f/:more");
    expect(rumPagePath("https://www.site.com/cat/x?q=1")).toBe("/cat/x");
    expect(rumPagePath("not a path")).toBeNull();
    expect(rumPagePath(null)).toBeNull();
  });

  test("the Worker keeps both, and drops a path that is not redacted", () => {
    const keep = (props: Record<string, unknown>) => rumEvent({ flow: "preview_load", outcome: "ok", duration_ms: 1, props })?.props;
    expect(keep(previewPageProps("pages-Home-1", "/dipirona-1234567/p?skuId=9"))).toEqual({ page_block: "pages-Home-1", page_path: "/:id/p" });
    expect(keep({ page_block: null, page_path: null })).toEqual({ page_block: null, page_path: null });
    expect(keep({ page_block: "a b", page_path: "/p?q=1" })).toEqual({});
    expect(keep({ page_path: "/pedido/12345" })).toEqual({});
    expect(keep({ page_path: "/a@b.com" })).toEqual({});
    expect(keep({ page_path: "https://x.com/" })).toEqual({});
    expect(keep({ page_path: "/" + "a".repeat(100) })).toEqual({});
  });
});

describe("preview_render's page", () => {
  test("the page's block, path and section count, redacted as preview_load's", () => {
    expect(previewRenderPageProps("pages-PLP-7", "/medicamentos/dor?page=2", 14)).toEqual({ page_block: "pages-PLP-7", page_path: "/medicamentos/dor", sections: 14 });
    expect(previewRenderPageProps(null, null, undefined)).toEqual({ page_block: null, page_path: null, sections: null });
  });

  test("the section count is an integer from 0 to the cap; null when not known", () => {
    expect(rumSectionCount(0)).toBe(0);
    expect(rumSectionCount(37)).toBe(37);
    expect(rumSectionCount(10_000)).toBe(RUM_SECTIONS_MAX);
    expect(rumSectionCount(2.7)).toBe(2);
    expect(rumSectionCount(-1)).toBeNull();
    expect(rumSectionCount(Number.NaN)).toBeNull();
    expect(rumSectionCount(null)).toBeNull();
    expect(rumSectionCount(undefined)).toBeNull();
  });

  test("the Worker keeps them on preview_render, and drops a bad section count or path", () => {
    const keep = (props: Record<string, unknown>) => rumEvent({ flow: "preview_render", outcome: "ok", duration_ms: 1, props })?.props;
    expect(keep(previewRenderPageProps("pages-Home-1", "/dipirona-1234567/p?skuId=9", 600))).toEqual({ page_block: "pages-Home-1", page_path: "/:id/p", sections: 500 });
    expect(keep({ page_block: null, page_path: null, sections: null })).toEqual({ page_block: null, page_path: null, sections: null });
    expect(keep({ sections: 501 })).toEqual({});
    expect(keep({ sections: -1 })).toEqual({});
    expect(keep({ sections: 1.5 })).toEqual({});
    expect(keep({ sections: "12" })).toEqual({});
    expect(keep({ page_path: "/pedido/12345" })).toEqual({});
  });
});

describe("preview_load's mount", () => {
  afterEach(resetPreviewMounts);

  test("the tab's first preview is no remount", () => {
    resetPreviewMounts();
    expect(previewMount({ draft: "d1", page: "pages-Home" }).props).toEqual({ remount: false });
  });

  test("a preview after one that went away: a remount, why, and how long none was there", () => {
    resetPreviewMounts();
    const a = previewMount({ draft: "d1", page: "pages-Home" });
    const off = a.on();
    a.shows({ draft: "d1", page: "pages-Home" });
    off();
    const b = previewMount({ draft: "d1", page: "pages-Home" });
    expect(b.props).toMatchObject({ remount: true, reason: "same" });
    expect(b.props.away_ms as number).toBeGreaterThanOrEqual(0);
  });

  test("the reason compares with what the last preview's frame showed", () => {
    expect(previewRemountProps({ draft: "d1", page: "p", gone: 0 }, { draft: "d2", page: "p" }, 0)).toMatchObject({ reason: "draft" });
    expect(previewRemountProps({ draft: "d1", page: "p", gone: 10 }, { draft: "d1", page: "q" }, 25)).toEqual({ remount: true, reason: "page", away_ms: 15 });
    expect(previewRemountProps({ draft: "d1", page: "p", gone: null }, { draft: "d1", page: "p" }, 25)).toEqual({ remount: true, reason: "same", away_ms: null });
    // A draft switch: the preview unmounts before the new draft's swap ends, so its frame still showed the old draft.
    resetPreviewMounts();
    const a = previewMount({ draft: "d1", page: "p" });
    const off = a.on();
    a.shows({ draft: "d1", page: "p" });
    off();
    expect(previewMount({ draft: "d2", page: "p" }).props).toMatchObject({ remount: true, reason: "draft" });
    // A preview that swapped the new draft in, then went away and came back: the same.
    resetPreviewMounts();
    const c = previewMount({ draft: "d1", page: "p" });
    const offC = c.on();
    c.shows({ draft: "d2", page: "p" });
    offC();
    expect(previewMount({ draft: "d2", page: "p" }).props).toMatchObject({ remount: true, reason: "same" });
  });

  test("the row says whether the tab was visible, and the schema keeps the new props", () => {
    capture();
    const t = previewLoadTracker(() => ({ surface: "draft", remount: true, reason: "draft", away_ms: 12 }), { timeoutMs: 40 });
    t.requested();
    t.ready();
    t.loaded(true);
    t.final();
    const e = sent[0]!;
    expect(e).toMatchObject({ remount: true, reason: "draft", away_ms: 12 });
    if (typeof document !== "undefined") expect(typeof e.visible).toBe("boolean");
    const parsed = rumEvent({ flow: "preview_load", outcome: "ok", duration_ms: 5, props: { visible: false, remount: true, reason: "page", away_ms: null } });
    expect(parsed?.props).toEqual({ visible: false, remount: true, reason: "page", away_ms: null });
    expect(rumEvent({ flow: "preview_load", outcome: "ok", duration_ms: 5, props: { reason: "other" } })?.props).toEqual({});
  });

  test("the schema keeps `retried` (the automatic retry's row) only as a boolean", () => {
    expect(rumEvent({ flow: "preview_load", outcome: "ok", duration_ms: 5, props: { retried: true } })?.props).toEqual({ retried: true });
    expect(rumEvent({ flow: "preview_load", outcome: "ok", duration_ms: 5, props: { retried: "yes" } })?.props).toEqual({});
  });
});
