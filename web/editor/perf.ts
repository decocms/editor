// Real-user timings of the editor's flows, the same ones deco Studio times for its own site editor (Studio's
// `editor-telemetry.ts`, event `perf_editor_flow`), so the two editors can be compared flow by flow. This repo has no
// analytics: each finished flow goes to the host as an MCP log message (`notifications/message`, logger
// `perf_editor_flow`), and deco Studio sends it on. With no host (the standalone app, or an MCP host that is not
// Studio) nothing is sent.
//
// Flows:
// - `preview_load`: the draft preview mounted -> its frame's first load.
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

/** Where the events go: set by the MCP app once it knows the host is deco Studio. Null: nowhere. */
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

/**
 * The MCP app's sink before the host is known: it holds the first events (at most `limit`) until `ready` says where they
 * go. `ready(null)` (no Studio host) drops them and every later one.
 */
export function hostFlowSink(limit = 50) {
  const queue: EditorFlowProps[] = [];
  let send: Sink | null | undefined;
  return {
    sink: (data: EditorFlowProps) => {
      if (send === undefined) {
        if (queue.length < limit) queue.push(data);
      } else send?.(data);
    },
    ready(next: Sink | null) {
      send = next;
      const held = queue.splice(0);
      if (next) for (const d of held) next(d);
    },
  };
}
