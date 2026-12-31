// Real-user timings of the editor's flows, the same ones deco Studio times for its own site editor (event
// `perf_editor_flow`), so the two editors can be compared flow by flow. Each finished flow goes to the sink: the
// editor's own RUM (web/editor/rum.ts: batched to POST /rum, then D1). Without a sink (tests) nothing is sent.
//
// Flows:
// - `preview_load`: the draft preview mounted -> its frame's first load (`ok` only when the page also says deco:ready);
//   `final_ms`: -> the preview shows the page asked for (after a page variant's reload or swap); `page_block` and
//   `page_path`: which page it loaded (previewPageProps).
// - `section_open`: a section picked (a click in the preview or in the list) -> the next paint; `final_ms`: -> the saved
//   blocks its form had to load first are loaded and drawn (`waited_blocks`). A click in the preview on the section whose
//   form already shows opens nothing and is not sent (previewPickOpens).
// - `content_change`: the first save of an edit -> the preview shows it (the preview bar of that edit).
// - `preview_render`: an HTML swap asked of the page -> it ended; `page_block`, `page_path` and `sections`: which page
//   it rendered, read at the ask (previewRenderPageProps); `start_ms`, `ttfb_ms`, `body_ms`, `css_ms`, `apply_ms` and
//   the rest: where its time went (swapEndProps).
// - `save`: one autosave's write, conflict reads and saves again included.
// - `publish`: a click on Publish -> its answer (`settle_ms` the save that waited, `publish_ms` the call, its Server-Timing).
//
// Every flow says where the editor runs (`host`, setEditorFlowHost); `save` and `publish` also say how their tool call
// went (`transport`).
//
// No error message is sent: it can hold site content. The error's kind, and its code or status, group failures.
import { CmsError } from "./cms";
import type { SAVE_REBASE_REASONS } from "../../src/rum-schema";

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

/**
 * Where the editor runs: `studio` the MCP app inside deco Studio (web/studio-host.ts isStudioHost), `mcp_app` the MCP
 * app in another host, `standalone` the editor's own page (web/standalone.tsx). Null until it is known (the MCP app
 * learns its host when it connects): then no `host` is sent.
 */
export type EditorHost = "studio" | "mcp_app" | "standalone";

/** How a CMS tool call goes from each host: the MCP app's through the host's proxy (app.callServerTool), the
 *  standalone page's straight to the Worker (fetch). */
export const EDITOR_TRANSPORT = { studio: "studio_proxy", mcp_app: "host_proxy", standalone: "direct" } as const satisfies Record<EditorHost, string>;

/** The flows that are one CMS tool call (or a few), so their `transport` says what they went through. */
const TOOL_FLOWS: ReadonlySet<EditorFlow> = new Set(["save", "publish"]);

let host: EditorHost | null = null;

/** Where the editor runs, for every flow from now on (web/mcp-app.tsx, web/standalone.tsx). */
export function setEditorFlowHost(next: EditorHost | null) {
  host = next;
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
    const where: EditorFlowProps = host ? { host, ...(TOOL_FLOWS.has(flow) ? { transport: EDITOR_TRANSPORT[host] } : {}) } : {};
    sink({ ...props, ...where, flow, outcome, duration_ms: Math.max(0, Math.round(endedAt - startedAt)), editor: "v8" });
  } catch {
    // Telemetry never breaks the editor.
  }
}

/** Runs `fn` once the next frame was presented: a task queued from `requestAnimationFrame` runs after it. */
function afterNextPaint(fn: () => void) {
  requestAnimationFrame(() => {
    setTimeout(fn, 0);
  });
}

/**
 * A click in the preview opens a section only when its form does not already show: the page sends a pick for every click
 * in a section, also each click in the open one (its text edited in place). `shown`: the section whose form shows at
 * its top level (no drill-down, not its variants), or null. Those clicks paint nothing new, so as `section_open` rows
 * they made the preview's opens look ten times faster than the list's.
 */
export function previewPickOpens(index: number, shown: number | null): boolean {
  return index !== shown;
}

/** How long a `section_open` waits for the saved blocks its form loads (`final_ms`) before it is sent. */
export const SECTION_OPEN_FINAL_WAIT_MS = 15_000;

/** How the wait for saved blocks ended: loaded, a load failed, not loaded in time, or another section was opened. */
type BlocksEnd = "ok" | "error" | "timeout" | "abandoned";

interface SectionOpen {
  startedAt: number;
  props: EditorFlowProps;
  paintedAt: number | null;
  /** The saved blocks the form had to load, and those whose load failed. */
  names: Set<string>;
  failed: Set<string>;
  /** Loads not ended yet. */
  pending: number;
  end: { blocks: BlocksEnd; at: number } | null;
  sent: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

/** The open whose form's loads are counted: the latest one, until it is sent or another one starts. */
let currentOpen: SectionOpen | null = null;

function sendSectionOpen(open: SectionOpen) {
  if (open.sent || open.paintedAt === null || !open.end) return;
  open.sent = true;
  if (open.timer) clearTimeout(open.timer);
  if (currentOpen === open) currentOpen = null;
  const waited = open.names.size;
  const { blocks, at } = open.end;
  const props: EditorFlowProps = { ...open.props, waited_blocks: waited, blocks_failed: open.failed.size };
  if (waited === 0) props.final_ms = Math.max(0, Math.round(open.paintedAt - open.startedAt));
  else {
    props.final_ms = blocks === "ok" ? Math.max(0, Math.round(at - open.startedAt)) : null;
    props.blocks_outcome = blocks;
  }
  // The outcome and duration are the first paint's, as before saved blocks were timed: the rows stay comparable.
  reportEditorFlow("section_open", "ok", open.startedAt, props, open.paintedAt);
}

/** The first end wins; it is sent once the first paint happened. */
function endSectionOpen(open: SectionOpen, blocks: BlocksEnd, at = performance.now()) {
  if (open.end || open.sent) return;
  open.end = { blocks, at };
  sendSectionOpen(open);
}

/** No load is running: the open ends at once (a failure, or nothing waited for), else at the next paint, when the
 *  loaded blocks' fields are drawn. A load that starts in between (a block inside a loaded one) is waited for too. */
function settleSectionOpen(open: SectionOpen) {
  if (open.end || open.paintedAt === null || open.pending > 0) return;
  if (open.failed.size > 0) return endSectionOpen(open, "error");
  if (open.names.size === 0) return endSectionOpen(open, "ok", open.paintedAt);
  afterNextPaint(() => {
    if (open.pending === 0 && open.failed.size === 0) endSectionOpen(open, "ok");
  });
}

/**
 * The `section_open` flow: a section was picked. Its duration is from now to the frame painted after it (the form
 * renders synchronously). A form field that points at a saved block not loaded yet shows a spinner and loads it
 * (web/studio/cms/block-boundary.tsx, `sectionOpenLoads`): then the flow waits for those loads, up to `finalWaitMs`,
 * and is sent with `waited_blocks` (how many blocks), `blocks_failed`, `blocks_outcome` and `final_ms` (until they are
 * loaded and drawn; null when they were not). With nothing to load, `final_ms` is the duration and it is sent at once.
 * Opening another section ends the wait of the one before (`abandoned`).
 */
export function reportSectionOpen(props: EditorFlowProps, opts: { finalWaitMs?: number } = {}) {
  if (!sink || typeof requestAnimationFrame !== "function") return;
  const previous = currentOpen;
  const open: SectionOpen = { startedAt: performance.now(), props, paintedAt: null, names: new Set(), failed: new Set(), pending: 0, end: null, sent: false, timer: null };
  currentOpen = open;
  if (previous && previous.pending > 0) endSectionOpen(previous, "abandoned");
  open.timer = setTimeout(() => endSectionOpen(open, "timeout"), opts.finalWaitMs ?? SECTION_OPEN_FINAL_WAIT_MS);
  afterNextPaint(() => {
    open.paintedAt = performance.now();
    if (open.end) return sendSectionOpen(open);
    settleSectionOpen(open);
  });
}

/** The form started loading saved blocks (`load`): the section open being timed, if any, waits for it. */
export function sectionOpenLoads(names: readonly string[], load: Promise<unknown>) {
  const open = currentOpen;
  if (!open || open.end || open.sent) return;
  for (const n of names) open.names.add(n);
  open.pending++;
  const done = (ok: boolean) => {
    open.pending--;
    if (!ok) for (const n of names) open.failed.add(n);
    settleSectionOpen(open);
  };
  load.then(
    () => done(true),
    () => done(false),
  );
}

/**
 * The server's share of a save or a publish, from the tools route's Server-Timing (src/api.ts): `server_ms` the Worker's
 * whole call, `do_ms` the call to the site's object (the hop included), `do_run_ms` the object's own run, `do_ops` and
 * `do_r2_ms` its bucket operations and their summed time (src/cms/direct.ts, `x-do-timing`). Then what tells a slow run's
 * causes apart (src/cms/site-object.ts `timing`): `do_r2_max_ms` the slowest operation, `do_read_kb` the bodies read,
 * `do_age_s` and `do_reqs` the object instance's age and requests, `do_cache_kb` the bodies its isolate holds, `do_ws`
 * its open sockets. Then what came before and after the run (site-object.ts `withEntry`): `do_in_ms` the object's whole
 * time from the request's arrival to its answer (`do_ms` minus it is the hop between the Worker and the object),
 * `do_wait_ms` the wait for the draft's lock, `do_body_ms` and `do_sent_kb` the request body's arrival and size. The
 * rest of the flow is the network between the page and the Worker. Empty without a header.
 */
/** The object's extra fields in `x-do-timing` (absent from an older object's answer: then the prop is absent). */
const DO_EXTRAS: ReadonlyArray<readonly [string, RegExp]> = [
  ["do_r2_max_ms", /\bmax (\d+)ms\b/],
  ["do_read_kb", /\bread (\d+)kb\b/],
  ["do_age_s", /\bage (\d+)s\b/],
  ["do_reqs", /\breqs (\d+)\b/],
  ["do_cache_kb", /\bcache (\d+)kb\b/],
  ["do_ws", /\bws (\d+)\b/],
  ["do_in_ms", /\bin (\d+)ms\b/],
  ["do_wait_ms", /\bwait (\d+)ms\b/],
  ["do_body_ms", /\bbody (\d+)ms\b/],
  ["do_sent_kb", /\bsent (\d+)kb\b/],
];

export function saveTiming(header: string | null | undefined): EditorFlowProps {
  const out: EditorFlowProps = {};
  for (const part of (header ?? "").split(",")) {
    const [name, ...params] = part.trim().split(";");
    const dur = params.map((p) => /^\s*dur=([0-9.]+)\s*$/.exec(p)?.[1]).find((d) => d !== undefined);
    if (name === "total" && dur !== undefined) out.server_ms = Math.round(Number(dur));
    if (name === "do" && dur !== undefined) out.do_ms = Math.round(Number(dur));
    const run = name === "do" ? /\brun (\d+)ms\b/.exec(part)?.[1] : undefined;
    if (run !== undefined) out.do_run_ms = Number(run);
    const ops = name === "do" ? /\b(\d+) ops (\d+)ms\b/.exec(part) : null;
    if (ops) {
      out.do_ops = Number(ops[1]);
      out.do_r2_ms = Number(ops[2]);
    }
    if (name !== "do") continue;
    for (const [prop, re] of DO_EXTRAS) {
      const v = re.exec(part)?.[1];
      if (v !== undefined) out[prop] = Number(v);
    }
  }
  return out;
}

/**
 * Why the first refused round of a `save` flow was refused (rum-schema SAVE_REBASE_REASONS), from what the refusal and
 * the store's reconcile know of the block (block versions are hashes of their bodies, so a version moves only with the
 * body or with the draft holding or not holding the block):
 * - `live_moved`: the save's `ifLive` no longer matched: another draft published the block since this copy was read.
 * - `deleted`: the draft holds a delete of the block now.
 * - `draft_emptied`: the save named a draft version and the draft no longer holds the block: a publish or a discard
 *   emptied it (this tab's own publish included: it keeps the guards of the blocks it published).
 * - `own_lost_answer`: the draft holds a body this tab sent in a save whose answer never came.
 * - `same_body`: the draft holds this edit's body already (the same change made elsewhere).
 * - `guard_only`: the draft holds the body this edit started from: only the version this tab knew was wrong.
 * - `other_writer`: the draft holds another body (someone else's change, or this person's in another tab or chat).
 * - `unknown`: a refusal without the data that tells (or for another draft than the one open).
 */
export type SaveRebaseReason = (typeof SAVE_REBASE_REASONS)[number];

/** What a `save` flow learns of its rounds, filled by the store's saveNow and reconcile. Telemetry only. */
export interface SaveTrace {
  /** The last round's call: when it was answered (ok or refused), its Server-Timing props (`saveTiming`) and whether the
   *  answer carried the header (both only for an answered save; reset each round). */
  ok: boolean;
  timing: EditorFlowProps;
  timed: boolean;
  /** The first round's call, from its send to its answer (ms); null before it answered. */
  firstRoundMs: number | null;
  /** When the first refused answer came (performance.now()), and why it was refused. */
  conflictAt: number | null;
  reason: SaveRebaseReason | null;
  /** The reads of the draft's block that the conflicts needed (reconcile's `client.blocks`), summed (ms). */
  readMs: number;
}

export const newSaveTrace = (): SaveTrace => ({ ok: false, timing: {}, timed: false, firstRoundMs: null, conflictAt: null, reason: null, readMs: 0 });

/** The `last_*` props: the last round's server share in a flow of more than one round (the plain keys stay for flows
 *  of one round, where they cover the whole flow). */
const LAST_ROUND_KEYS = ["server_ms", "do_ms", "do_run_ms", "do_ops", "do_r2_ms", "do_wait_ms"] as const;

/**
 * The props of a `save` flow that met a conflict ({} for one that did not): why it was first refused (`rebase_reason`),
 * its first call (`first_round_ms`), the time from the first refusal to the flow's end (`rebase_ms`) and the block
 * reads the conflicts needed (`reconcile_read_ms`). With more than one round and a last round that saved: whether that
 * answer carried Server-Timing (`server_timing`) and its server share (`last_server_ms`, `last_do_*`).
 */
export function saveConflictProps(trace: SaveTrace, rounds: number, endedAt = performance.now()): EditorFlowProps {
  if (trace.conflictAt === null) return {};
  const out: EditorFlowProps = {
    rebase_reason: trace.reason ?? "unknown",
    rebase_ms: Math.max(0, Math.round(endedAt - trace.conflictAt)),
    reconcile_read_ms: Math.round(trace.readMs),
    ...(trace.firstRoundMs !== null ? { first_round_ms: Math.round(trace.firstRoundMs) } : {}),
  };
  if (rounds > 1 && trace.ok) {
    out.server_timing = trace.timed ? "present" : "absent";
    for (const k of LAST_ROUND_KEYS) if (trace.timing[k] !== undefined) out[`last_${k}`] = trace.timing[k]!;
  }
  return out;
}

/** One save call (one round trip) of the store's flush: when it was sent and answered, and how long it waited before
 * it was sent for an earlier save still in flight (performance.now() times and ms). */
export type SaveCall = { startedAt: number; endedAt: number; waitMs: number };

/** Where a save ended, for the `save` flow. */
export type SaveEnd = { outcome: "ok" } | { outcome: "needs_input" } | { outcome: "error"; error: unknown };

/**
 * The `content_change` flow of the draft preview: it starts at the first save of an edit, saves made before the preview
 * shows it extend it, and it ends when the preview is idle again (`ok`), its bar gave up (`timeout`), a save failed
 * (`error`), a conflict waits for the person (`needs_input`) or the preview went away (`abandoned`).
 *
 * The preview is idle for a moment between a save's answer and the HTML swap or reload that it starts (they start in
 * effects after it). So an idle preview ends the flow only when it stays idle for `settleMs`; the flow's end is the
 * moment it went idle, not the moment that was confirmed. *
 * Props about its saves:
 * - `writes`: the saves the preview's effect saw start. Saves chained in one task (one answers and the next starts) are
 *   batched by React into one render, so this undercounts while the person types; kept as it was for continuity.
 * - `saves`: the save calls that answered (or failed) inside the flow, counted where they run (`saveCall`, from the
 *   store's flush), so each round trip counts.
 * - `save_busy_ms`: the sum of those calls' times (from the later of the call's start and the flow's start); `save_ms`
 *   is still the wall time from the flow's start to the last save's answer, typing between saves included.
 * - `save_wait_ms`: the sum of the time those calls waited for an earlier save still in flight before they were sent.
 */
export function contentChangeTracker(props: () => EditorFlowProps, settleMs = 300) {
  let span: {
    startedAt: number;
    writes: number;
    saves: number;
    busyMs: number;
    waitMs: number;
    failed: number;
    asked: boolean;
    reloadingAt: number | null;
  } | null = null;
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
      saves: s.saves,
      save_busy_ms: Math.round(s.busyMs),
      save_wait_ms: Math.round(s.waitMs),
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
        span ??= { startedAt: performance.now(), writes: 0, saves: 0, busyMs: 0, waitMs: 0, failed: 0, asked: false, reloadingAt: null };
        span.writes++;
        span.reloadingAt = null;
      } else if (!span) return;
      else if (kind === "saved") span.reloadingAt = performance.now();
      else if (kind === "error") span.failed++;
      else span.asked = true;
    },
    /** A save call answered or failed (the store's flush, not a React effect): counted in the open flow, if any. */
    saveCall(call: SaveCall) {
      if (!span) return;
      span.saves++;
      span.busyMs += Math.max(0, call.endedAt - Math.max(call.startedAt, span.startedAt));
      span.waitMs += call.waitMs;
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
 * Where a swap the preview gave up on (`timeout`) or replaced (`abandoned`) had stopped, from the host's
 * `swapProgress` (studio-channel-host.ts):
 * - `not_asked`: the host was not waiting on it (it had already let it go);
 * - `asked`: the page never said `html-swap:start` (its 2 s start timeout did not fire either);
 * - `started`: the page said `start` and never `end`;
 * - `ended_elsewhere`: the page said `end` (or `error`), but from the document asked, after a frame began loading
 *   behind it: the host hears only the newest frame, so it never heard that end.
 */
export type SwapStage = "not_asked" | "asked" | "started" | "ended_elsewhere";

/** The `swap_stage` and `start_ms` of a swap closed while still pending, from the host's `swapProgress`. */
export function swapStageProps(progress: { startMs: number | null; endedElsewhere: boolean } | null): EditorFlowProps {
  const stage: SwapStage = !progress ? "not_asked" : progress.endedElsewhere ? "ended_elsewhere" : progress.startMs !== null ? "started" : "asked";
  return { swap_stage: stage, start_ms: progress?.startMs == null ? null : Math.round(progress.startMs) };
}

/** The page's parts of an ended swap (studio-modules/messages.ts HtmlSwapTiming), as the host checked them. */
export interface SwapEndParts {
  startMs: number | null;
  timing?: {
    mode?: "html" | "router";
    ttfb_ms?: number;
    body_ms?: number;
    html_kb?: number;
    site_server_ms?: number;
    css_ms?: number;
    css_n?: number;
    apply_ms?: number;
    cutoff_ms?: number;
  };
}

/** The page's numeric parts that `preview_render` sends as they are. */
const SWAP_PARTS = ["ttfb_ms", "body_ms", "html_kb", "site_server_ms", "css_ms", "css_n", "apply_ms", "cutoff_ms"] as const;

/**
 * Where the time of a swap that ended (`ok` or `error`) went: `start_ms` the ask until the page said `html-swap:start`
 * (null: never), then the page's own parts (HtmlSwapTiming): `swap_mode`, `ttfb_ms` (its fetch until the headers: the
 * site's render and the network), `body_ms` and `html_kb`, `site_server_ms` (the site's Server-Timing `total`),
 * `css_ms` and `css_n`, `apply_ms` (the DOM swap, or the router's refresh), `cutoff_ms` (the router refresh's
 * deadline). A part the page did not send (a module of an older build, a part it never reached) is left out. What is
 * left of the duration is the messages between the editor and the page.
 */
export function swapEndProps(info: SwapEndParts | null | undefined): EditorFlowProps {
  const out: EditorFlowProps = { start_ms: info?.startMs == null ? null : Math.round(info.startMs) };
  const t = info?.timing;
  if (!t) return out;
  if (t.mode) out.swap_mode = t.mode;
  for (const key of SWAP_PARTS) {
    const v = t[key];
    if (typeof v === "number" && Number.isFinite(v)) out[key] = Math.round(v);
  }
  return out;
}

/** What asked for a swap (`trigger` of `preview_render`, content.tsx swapTrigger). */
const SWAP_TRIGGERS = new Set(["save", "variant", "pointer", "other"]);

/** The props of a swap a newer ask replaced: `superseded`, and `superseded_by` the newer ask's `trigger` when known. */
export function supersededProps(trigger: EditorFlowProps[string] | undefined): EditorFlowProps {
  return typeof trigger === "string" && SWAP_TRIGGERS.has(trigger) ? { superseded: true, superseded_by: trigger } : { superseded: true };
}

/** How long a `no_start` error of `preview_render` waits for the page's late `start` (`late_start_ms`) before it is sent. */
export const LATE_START_WAIT_MS = 10_000;

/**
 * The `preview_render` flow of the draft preview: one HTML swap, from the ask to its end. Each ask is closed exactly
 * once: `ok` or `error` from the page, `timeout` when the preview's bar gave up waiting (content.tsx
 * PREVIEW_BUSY_TIMEOUT_MS), and `abandoned` when a newer swap replaced it (the page stops the older one and never
 * reports it) or the preview went away. Before, a replaced ask was dropped without a row.
 *
 * `asked(extra)` carries what is known at the ask (`trigger`, `since_ready_ms`, the page: previewRenderPageProps), `ended(outcome, extra)` what is known
 * at the end (`error_kind`, `frame_loading`). An `error` whose `error_kind` is `no_start` (the page never said
 * `html-swap:start` in time) waits up to `lateStartWaitMs` for that `start` to arrive after all (`lateStart`): then
 * `late_start_ms` says the page was busy, not gone; null when it never came. Its duration still ends at the failure.
 * `timeout` and `abandoned` rows also carry `frame_reloads`: the frame loads asked (`frameLoad`) while it ran.
 *
 * An `abandoned` row of a swap a newer one replaced also says `superseded: true` and `superseded_by` (the newer ask's
 * `trigger`): the expected end of a swap during a burst of saves, not a slow page. A swap abandoned because the preview
 * went away (`dispose`) has neither. The outcome stays `abandoned`, so older queries keep counting the same rows.
 */
export function previewRenderTracker(props: () => EditorFlowProps, opts: { lateStartWaitMs?: number } = {}) {
  const lateStartWaitMs = opts.lateStartWaitMs ?? LATE_START_WAIT_MS;
  let asked: { at: number; extra: EditorFlowProps; reloads: number } | null = null;
  // A `no_start` error waiting for its late `start`.
  let held: { at: number; endedAt: number; extra: EditorFlowProps; timer: ReturnType<typeof setTimeout> } | null = null;
  const flush = (lateMs: number | null) => {
    const h = held;
    if (!h) return;
    held = null;
    clearTimeout(h.timer);
    reportEditorFlow("preview_render", "error", h.at, { ...props(), ...h.extra, late_start_ms: lateMs }, h.endedAt);
  };
  const end = (outcome: EditorFlowOutcome, extra: EditorFlowProps = {}) => {
    const a = asked;
    asked = null;
    if (a === null) return false;
    const all: EditorFlowProps = { ...a.extra, ...extra };
    if (outcome === "timeout" || outcome === "abandoned") all.frame_reloads = a.reloads;
    if (outcome === "error" && all.error_kind === "no_start") {
      flush(null);
      held = { at: a.at, endedAt: performance.now(), extra: all, timer: setTimeout(() => flush(null), lateStartWaitMs) };
      return true;
    }
    reportEditorFlow("preview_render", outcome, a.at, { ...props(), ...all });
    return true;
  };
  return {
    /** A swap was asked for: one still running is replaced (`abandoned`, with `replaced`: where it had stopped, and
     *  `superseded`: what asked for the newer one). */
    asked(extra: EditorFlowProps = {}, replaced: EditorFlowProps = {}) {
      end("abandoned", { ...replaced, ...supersededProps(extra.trigger) });
      asked = { at: performance.now(), extra, reloads: 0 };
    },
    /** The preview asked its frame to load (a reload or another address) while a swap may be running. */
    frameLoad() {
      if (asked) asked.reloads++;
    },
    /** The swap asked last ended; false when none was running (already closed). */
    ended: end,
    /** The late `start` of the last `no_start` swap came, `ms` after its ask. */
    lateStart(ms: number) {
      flush(Math.round(ms));
    },
    /** The preview went away: a running swap is `abandoned` (with `extra`), a waiting `no_start` error is sent. */
    dispose(extra: EditorFlowProps = {}) {
      end("abandoned", extra);
      flush(null);
    },
    /** A swap is running. */
    get pending() {
      return asked !== null;
    },
  };
}

/** A preview that has not loaded by then is a `timeout`. */
export const PREVIEW_LOAD_TIMEOUT_MS = 30_000;
/** After its load, how long the page may take to say `deco:ready` on the Studio channel. */
export const PREVIEW_READY_GRACE_MS = 3_000;
/** After an `ok` first load, how long `preview_load` waits for the page asked for (`final_ms`) before it is sent. */
export const PREVIEW_FINAL_WAIT_MS = 15_000;

/** The longest `page_path` sent; a longer one is cut. */
export const RUM_PAGE_PATH_MAX = 96;
/** The most path segments `page_path` keeps. */
const PAGE_PATH_SEGMENTS = 6;

/** The open page's block name as a RUM label (rum-schema LABEL): a character it does not allow becomes `_`. A page
 *  block's name is the site's own (`pages-Home-123`), not a person's; null when no page is open. */
export function rumPageBlock(name: string | null | undefined): string | null {
  if (!name) return null;
  const s = name.replace(/[^A-Za-z0-9_.:-]+/g, "_").slice(0, 64);
  return s || null;
}

/**
 * The path the preview asked for, redacted to group by page and never carry an id or text typed by someone: no query
 * string or hash, at most PAGE_PATH_SEGMENTS segments, a segment with 4 digits in a row, a long hex run or more than
 * 48 characters becomes `:id`, and one with any other character than `A-Za-z0-9_.-` (a space, an `@`, an accent)
 * becomes `:x`. `/dipirona-500mg-1234567/p?skuId=9` -> `/:id/p`. Null when it is not a path or URL.
 */
export function rumPagePath(path: string | null | undefined): string | null {
  if (!path) return null;
  let p = path.split(/[?#]/)[0]!;
  if (!p.startsWith("/")) {
    try {
      p = new URL(path).pathname;
    } catch {
      return null;
    }
  }
  const segments = p.split("/").filter(Boolean);
  const out = segments.slice(0, PAGE_PATH_SEGMENTS).map((seg) => {
    let s = seg;
    try {
      s = decodeURIComponent(seg);
    } catch {
      // A malformed escape: judged as it is.
    }
    if (/\d{4}/.test(s) || /[0-9a-f]{12}/i.test(s) || s.length > 48) return ":id";
    return /^[A-Za-z0-9_.-]+$/.test(s) ? s : ":x";
  });
  if (segments.length > PAGE_PATH_SEGMENTS) out.push(":more");
  return `/${out.join("/")}`.slice(0, RUM_PAGE_PATH_MAX);
}

/** `preview_load`'s page: the open page's block (`page_block`) and the path the preview asked for (`page_path`; a
 *  template page such as `/:slug/p` previews another address, `/` until a link is followed). */
export function previewPageProps(block: string | null | undefined, path: string | null | undefined): EditorFlowProps {
  return { page_block: rumPageBlock(block), page_path: rumPagePath(path) };
}

/** The most sections `sections` says; a page with more says this. */
export const RUM_SECTIONS_MAX = 500;

/** A page's section count for RUM: an integer from 0 to RUM_SECTIONS_MAX (more is capped); null when not known. */
export function rumSectionCount(n: number | null | undefined): number | null {
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return null;
  return Math.min(Math.floor(n), RUM_SECTIONS_MAX);
}

/** `preview_render`'s page, read when the swap is asked: as `preview_load`'s (previewPageProps), plus how many sections
 *  the open page has (`sections`; null: not known yet), so a slow swap can be told apart by page and by size. */
export function previewRenderPageProps(block: string | null | undefined, path: string | null | undefined, sections: number | null | undefined): EditorFlowProps {
  return { ...previewPageProps(block, path), sections: rumSectionCount(sections) };
}

/**
 * The `preview_load` flow: from the preview's mount to its frame's first load. The frame's HTTP status cannot be read
 * (another origin), so `ok` needs the page itself: a v8 page that trusts this editor says `deco:ready` on the Studio
 * channel (before or just after its load). A load without it (an error page, a 500, a page that does not trust this
 * editor) is an `error` with `error_kind: "no_channel"`; a frame `error` event is `load_error`; no load in
 * PREVIEW_LOAD_TIMEOUT_MS after the frame was asked for is a `timeout`. The duration always ends at the load.
 *
 * The frame's `load` waits for every image and script of the page, third-party tags included, so the duration is
 * split by two marks from the same start: `request_ms`, when the frame was asked for (the editor's own share), and
 * `ready_ms`, when the page said `deco:ready` (an inline script of the page's body: its HTML is arriving). Null when
 * it did not happen.
 *
 * The first load is not always the page the person asked for: a page with a page-level variant first loads without
 * it (the variant is known only once the page's block arrives), then the variant reloads the frame or is swapped in.
 * `final_ms` is when the preview shows the page asked for (`final`): the same load when nothing followed it. An `ok`
 * flow waits up to `finalWaitMs` for it, then is sent with `final_ms: null`; its outcome and duration never change.
 * `final_step` says how it came on screen (PreviewFinalStep): only `reload` and `swap` are a second step, and their
 * cost is `final_ms - duration_ms`. `final_ms - ready_ms` is not: on a first load it is the frame's own wait after
 * deco:ready (images, third-party tags), since `final_ms` is then the load.
 *
 * `page`: which page the frame was asked for (previewPageProps), read when it is asked for, so a later page opened in
 * the editor does not take its name.
 */
/** How the page asked for came on screen: the preview's first frame load, a later frame load, or an HTML swap's end. */
export type PreviewFinalStep = "first_load" | "reload" | "swap";

export type PreviewLoadOpts = { timeoutMs?: number; graceMs?: number; finalWaitMs?: number; page?: () => EditorFlowProps };

/** What a draft preview of this tab showed: its draft and page (`gone`: when it went away; null: it is still there). */
export type PreviewMount = { draft: string | null; page: string | null; gone: number | null };
/** Why a preview mounted again (`reason`): another draft (or site) than the last one, another page, or the same. */
export type PreviewRemountReason = "draft" | "page" | "same";

/**
 * `preview_load`'s mount: `remount` is true when an earlier preview of this tab came before it (a preview_load row
 * that is not the tab's first: a draft switch, a section left and opened again); `reason` compares with the last one
 * (PreviewRemountReason) and `away_ms` says how long no preview was there (null: the last one is still mounted).
 */
export function previewRemountProps(last: PreviewMount | null, now: { draft: string | null; page: string | null }, at: number): EditorFlowProps {
  if (!last) return { remount: false };
  const reason: PreviewRemountReason = last.draft !== now.draft ? "draft" : last.page !== now.page ? "page" : "same";
  return { remount: true, reason, away_ms: last.gone === null ? null : Math.max(0, Math.round(at - last.gone)) };
}

let lastPreview: PreviewMount | null = null;

/**
 * One draft preview's mount, for `preview_load` (previewRemountProps). `props` is read when the preview mounts. `on`
 * makes it the tab's last preview (its cleanup records when it went away); `shows` records the draft and page that its
 * frame showed last (a load or swap that ended), so a draft switch that unmounts it before its swap ends is `draft`.
 */
export function previewMount(now: { draft: string | null; page: string | null }) {
  const props = previewRemountProps(lastPreview, now, performance.now());
  const me: PreviewMount = { ...now, gone: null };
  return {
    props,
    on() {
      me.gone = null;
      lastPreview = me;
      return () => void (me.gone = performance.now());
    },
    shows(next: { draft: string | null; page: string | null }) {
      me.draft = next.draft;
      me.page = next.page;
    },
  };
}

/** Tests: forget the tab's earlier previews. */
export function resetPreviewMounts() {
  lastPreview = null;
}

export function previewLoadTracker(props: () => EditorFlowProps, opts: PreviewLoadOpts = {}) {
  const startedAt = performance.now();
  // A hidden tab (a background tab, a minimized window) throttles the frame and the page: its loads are not comparable.
  const visible = typeof document === "undefined" ? null : document.visibilityState === "visible";
  let page: EditorFlowProps = {};
  let done = false;
  let ready = false;
  let requested = false;
  let requestedAt: number | null = null;
  let readyAt: number | null = null;
  let loadedAt: number | null = null;
  let finalAt: number | null = null;
  let finalStep: PreviewFinalStep | null = null;
  // The outcome, once known; an `ok` one waits for `finalAt` before it is sent.
  let decided: { outcome: EditorFlowOutcome; at: number; extra: EditorFlowProps } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const clear = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const send = () => {
    if (done || !decided) return;
    done = true;
    clear();
    const { outcome, at, extra } = decided;
    const mark = (t: number | null) => (t === null ? null : Math.round(t - startedAt));
    reportEditorFlow("preview_load", outcome, startedAt, {
      ...props(),
      ...page,
      page_age_ms: Math.round(startedAt),
      ...(visible === null ? {} : { visible }),
      request_ms: mark(requestedAt),
      ready_ms: mark(readyAt),
      // On the first load it is that load: one time, not a second reading of the clock a moment before the duration's.
      final_ms: mark(finalStep === "first_load" ? (loadedAt ?? finalAt) : finalAt),
      final_step: finalAt === null ? null : finalStep,
      ...extra,
    }, at);
  };
  const end = (outcome: EditorFlowOutcome, at: number, extra: EditorFlowProps = {}) => {
    if (done || decided) return;
    clear();
    decided = { outcome, at, extra };
    if (outcome !== "ok" || finalAt !== null) return send();
    timer = setTimeout(send, opts.finalWaitMs ?? PREVIEW_FINAL_WAIT_MS);
  };
  return {
    startedAt,
    /** The frame was asked for (a preview address exists): the timeout runs from now on. */
    requested() {
      if (requested || done || decided) return;
      requested = true;
      requestedAt = performance.now();
      try {
        page = opts.page?.() ?? {};
      } catch {
        // Telemetry never breaks the editor.
      }
      timer = setTimeout(() => end("timeout", performance.now()), opts.timeoutMs ?? PREVIEW_LOAD_TIMEOUT_MS);
    },
    /** The page said `deco:ready`. */
    ready() {
      if (!ready && !done && !decided) readyAt = performance.now();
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
    /** The preview shows the page asked for (`at`: since when; `step`: how it came on screen). Only the first counts. */
    final(at = performance.now(), step: PreviewFinalStep | null = null) {
      if (done || finalAt !== null) return;
      finalAt = at;
      finalStep = step;
      if (decided) send();
    },
    /** The preview went away first: `abandoned` (nothing when no frame was ever asked for). An outcome already known
     * is sent as it is, without `final_ms` when the page asked for never showed. */
    dispose() {
      if (!requested) {
        done = true;
        return clear();
      }
      if (decided) return send();
      end("abandoned", loadedAt ?? performance.now());
    },
  };
}
