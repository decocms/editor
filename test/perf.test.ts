// The editor's flow timings (web/editor/perf.ts): the event's shape, no message in an error, the content_change span,
// and nothing without a sink.
import { afterEach, describe, expect, test } from "bun:test";
import { CmsError } from "../web/editor/cms";
import {
  contentChangeTracker,
  EDITOR_BACKEND,
  editorFlowError,
  previewLoadTracker,
  reportAfterNextPaint,
  reportEditorFlow,
  saveTiming,
  setEditorFlowSink,
  type EditorFlowProps,
} from "../web/editor/perf";

let sent: EditorFlowProps[] = [];
const capture = () => {
  sent = [];
  setEditorFlowSink((d) => sent.push(d));
};
afterEach(() => setEditorFlowSink(null));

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

describe("saveTiming", () => {
  test("the tools route's header: the Worker's total, the object's call and its own run", () => {
    expect(saveTiming('do;desc="7 ops 140ms run 180ms";dur=420.4, cms;dur=455, total;dur=470')).toEqual({ do_ms: 420, do_run_ms: 180, do_ops: 7, do_r2_ms: 140, server_ms: 470 });
  });
  test("no header, or one without these entries: nothing", () => {
    expect(saveTiming(null)).toEqual({});
    expect(saveTiming("app;dur=3, total")).toEqual({});
  });
});

describe("reportAfterNextPaint", () => {
  test("reports after the next frame", async () => {
    capture();
    const raf = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 5)) as typeof raf;
    try {
      reportAfterNextPaint("section_open", { source: "list", backend: EDITOR_BACKEND });
      expect(sent).toHaveLength(0);
      await new Promise((r) => setTimeout(r, 30));
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ flow: "section_open", outcome: "ok", source: "list", editor: "v8" });
    } finally {
      globalThis.requestAnimationFrame = raf;
    }
  });
  test("no sink: no frame is asked for", () => {
    setEditorFlowSink(null);
    let asked = false;
    const raf = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = (() => ((asked = true), 0)) as typeof raf;
    try {
      reportAfterNextPaint("section_open", {});
      expect(asked).toBe(false);
    } finally {
      globalThis.requestAnimationFrame = raf;
    }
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
    t.final();
    t.loaded(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.final_ms).toBe(sent[0]!.duration_ms);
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
