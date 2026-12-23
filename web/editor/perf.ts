// Real-user timings of the editor's flows, the same ones deco Studio times for its own site editor (event
// `perf_editor_flow`), so the two editors can be compared flow by flow. Each finished flow goes to the sink: the
// editor's own RUM (web/editor/rum.ts: batched to POST /rum, then D1). Without a sink (tests) nothing is sent.
//
// Flows:
// - `preview_load`: the draft preview mounted -> its frame's first load (`ok` only when the page also says deco:ready).
// - `section_open`: a section picked (a click in the preview or in the list) -> the next paint.
// - `content_change`: the first save of an edit -> the preview shows it (the preview bar of that edit).
// - `preview_render`: an HTML swap asked of the page -> it ended.
// - `save`: one autosave's write, conflict reads and saves again included.
// - `publish`: a click on Publish -> it settled.
//
// No error message is sent: it can hold site content. The error's kind, and its code or status, group failures.
import { CmsError } from "./cms";

export const EDITOR_FLOW_EVENT = "perf_editor_flow";

export type EditorFlow = "preview_load" | "section_open" | "content_change" | "preview_render" | "save" | "publish";

/** `needs_input`: the flow stopped to ask the person (a conflict). `abandoned`: what it waited for went away. */
export type EditorFlowOutcome = "ok" | "error" | "timeout" | "needs_input" | "abandoned";

export type EditorFlowProps = Record<string, string | number | boolean | null>;

/** The CMS this editor writes to: the hosted v8 CMS (Studio's label for it). */
export const EDITOR_BACKEND = "v8_hosted";

type Sink = (data: EditorFlowProps) => void;

let sink: Sink | null = null;

/** Where the events go: the RUM batcher (web/editor/rum.ts). Null: nowhere. */
export function setEditorFlowSink(next: Sink | null) {
  sink = next;
}

/** What groups a failure without its message. */
export function editorFlowError(error: unknown): EditorFlowProps {
  if (!(error instanceof Error)) return { error_kind: typeof error };
  // The build minifies class names: name the CMS's own error.
  const props: EditorFlowProps = { error_kind: error instanceof CmsError ? "CmsError" : error.name };
  const { code, status } = error as { code?: unknown; status?: unknown };
  if (typeof code === "string" || typeof code === "number") props.error_code = code;
  if (typeof status === "number") props.error_status = status;
  return props;
}

/** `endedAt`: when the flow ended, if before now. */
export function reportEditorFlow(flow: EditorFlow, outcome: EditorFlowOutcome, startedAt: number, props: EditorFlowProps = {}, endedAt = performance.now()) {
  if (!sink) return;
  try {
    sink({ ...props, flow, outcome, duration_ms: Math.max(0, Math.round(endedAt - startedAt)), editor: "v8" });
  } catch {
    // Telemetry never breaks the editor.
  }
}

/**
 * Times an interaction whose result renders synchronously: from now to the frame painted after it. A task queued from
 * `requestAnimationFrame` runs once that frame was presented.
 */
export function reportAfterNextPaint(flow: EditorFlow, props: EditorFlowProps) {
  if (!sink || typeof requestAnimationFrame !== "function") return;
  const startedAt = performance.now();
  requestAnimationFrame(() => {
    setTimeout(() => reportEditorFlow(flow, "ok", startedAt, props), 0);
  });
}

/**
 * The server's share of a save, from the tools route's Server-Timing (src/api.ts): `server_ms` the Worker's whole call,
 * `do_ms` the call to the site's object (the hop included), `do_run_ms` the object's own run (src/cms/direct.ts,
 * `x-do-timing`). The rest of the `save` flow is the network between the page and the Worker. Empty without a header.
 */
export function saveTiming(header: string | null | undefined): EditorFlowProps {
  const out: EditorFlowProps = {};
  for (const part of (header ?? "").split(",")) {
    const [name, ...params] = part.trim().split(";");
    const dur = params.map((p) => /^\s*dur=([0-9.]+)\s*$/.exec(p)?.[1]).find((d) => d !== undefined);
    if (name === "total" && dur !== undefined) out.server_ms = Math.round(Number(dur));
    if (name === "do" && dur !== undefined) out.do_ms = Math.round(Number(dur));
    const run = name === "do" ? /\brun (\d+)ms\b/.exec(part)?.[1] : undefined;
    if (run !== undefined) out.do_run_ms = Number(run);
  }
  return out;
}

/** Where a save ended, for the `save` flow. */
export type SaveEnd = { outcome: "ok" } | { outcome: "needs_input" } | { outcome: "error"; error: unknown };

/**
 * The `content_change` flow of the draft preview: it starts at the first save of an edit, saves made before the preview
 * shows it extend it, and it ends when the preview is idle again (`ok`), its bar gave up (`timeout`), a save failed
 * (`error`), a conflict waits for the person (`needs_input`) or the preview went away (`abandoned`).
 *
 * The preview is idle for a moment between a save's answer and the HTML swap or reload that it starts (they start in
 * effects after it). So an idle preview ends the flow only when it stays idle for `settleMs`; the flow's end is the
 * moment it went idle, not the moment that was confirmed.
 */
export function contentChangeTracker(props: () => EditorFlowProps, settleMs = 300) {
  let span: { startedAt: number; writes: number; failed: number; asked: boolean; reloadingAt: number | null } | null = null;
  let idle: { at: number; outcome: EditorFlowOutcome; timer: ReturnType<typeof setTimeout> } | null = null;
  const end = (outcome: EditorFlowOutcome, at = performance.now()) => {
    const s = span;
    span = null;
    if (idle) clearTimeout(idle.timer);
    idle = null;
    if (!s) return;
    const result: EditorFlowOutcome = s.failed > 0 ? "error" : s.asked && outcome === "ok" ? "needs_input" : outcome;
    reportEditorFlow("content_change", result, s.startedAt, {
      ...props(),
      kind: "edit",
      writes: s.writes,
      failed_writes: s.failed,
      waited_for_preview: s.reloadingAt !== null,
      save_ms: Math.round((s.reloadingAt ?? at) - s.startedAt),
      preview_ms: s.reloadingAt === null ? null : Math.round(at - s.reloadingAt),
    }, at);
  };
  const busyAgain = () => {
    if (idle) clearTimeout(idle.timer);
    idle = null;
  };
  return {
    /** The store's save state changed. */
    save(kind: "idle" | "saving" | "saved" | "error") {
      if (kind === "saving") {
        // A save after the preview showed the change (still being confirmed) is the next change.
        if (idle) end(idle.outcome, idle.at);
        span ??= { startedAt: performance.now(), writes: 0, failed: 0, asked: false, reloadingAt: null };
        span.writes++;
        span.reloadingAt = null;
      } else if (!span) return;
      else if (kind === "saved") span.reloadingAt = performance.now();
      else if (kind === "error") span.failed++;
      else span.asked = true;
    },
    /** The preview's busy state changed: idle for `settleMs` ends the flow. `stuck`: the bar gave up waiting. */
    settle(busy: boolean, stuck: boolean) {
      if (busy) return busyAgain();
      if (!span || idle) return;
      const at = performance.now();
      const outcome: EditorFlowOutcome = stuck ? "timeout" : "ok";
      idle = { at, outcome, timer: setTimeout(() => end(outcome, at), settleMs) };
    },
    /** The preview unmounted: a flow already idle ends as it was; else it is `abandoned`. */
    abandon() {
      if (idle) end(idle.outcome, idle.at);
      else end("abandoned");
    },
  };
}

/** A preview that has not loaded by then is a `timeout`. */
export const PREVIEW_LOAD_TIMEOUT_MS = 30_000;
/** After its load, how long the page may take to say `deco:ready` on the Studio channel. */
export const PREVIEW_READY_GRACE_MS = 3_000;

/**
 * The `preview_load` flow: from the preview's mount to its frame's first load. The frame's HTTP status cannot be read
 * (another origin), so `ok` needs the page itself: a v8 page that trusts this editor says `deco:ready` on the Studio
 * channel (before or just after its load). A load without it (an error page, a 500, a page that does not trust this
 * editor) is an `error` with `error_kind: "no_channel"`; a frame `error` event is `load_error`; no load in
 * PREVIEW_LOAD_TIMEOUT_MS after the frame was asked for is a `timeout`. The duration always ends at the load.
 */
export function previewLoadTracker(props: () => EditorFlowProps, opts: { timeoutMs?: number; graceMs?: number } = {}) {
  const startedAt = performance.now();
  let done = false;
  let ready = false;
  let requested = false;
  let loadedAt: number | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const clear = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const end = (outcome: EditorFlowOutcome, at: number, extra: EditorFlowProps = {}) => {
    if (done) return;
    done = true;
    clear();
    reportEditorFlow("preview_load", outcome, startedAt, { ...props(), page_age_ms: Math.round(startedAt), ...extra }, at);
  };
  return {
    startedAt,
    /** The frame was asked for (a preview address exists): the timeout runs from now on. */
    requested() {
      if (requested || done) return;
      requested = true;
      timer = setTimeout(() => end("timeout", performance.now()), opts.timeoutMs ?? PREVIEW_LOAD_TIMEOUT_MS);
    },
    /** The page said `deco:ready`. */
    ready() {
      ready = true;
      if (loadedAt !== null) end("ok", loadedAt);
    },
    /** The frame's `load` (ok) or `error` event. Only the first counts. */
    loaded(ok: boolean) {
      if (done || loadedAt !== null) return;
      loadedAt = performance.now();
      clear();
      if (!ok) return end("error", loadedAt, { error_kind: "load_error" });
      if (ready) return end("ok", loadedAt);
      const at = loadedAt;
      timer = setTimeout(() => end("error", at, { error_kind: "no_channel" }), opts.graceMs ?? PREVIEW_READY_GRACE_MS);
    },
    /** The preview went away first: `abandoned` (nothing when no frame was ever asked for). */
    dispose() {
      if (!requested) {
        done = true;
        return clear();
      }
      end("abandoned", loadedAt ?? performance.now());
    },
  };
}
