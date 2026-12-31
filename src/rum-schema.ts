// The editor's RUM (real-user monitoring) wire format: the flow timings of web/editor/perf.ts, sent by the page with
// POST /rum (web/editor/rum.ts) and written to D1 by the Worker (src/rum.ts). As deco.chat's RUM (decocms/chat,
// shared/rum.ts): one schema shared by the page and the Worker, a small body, and no personal data: no email, no user
// id, no URL (a page's path only redacted: no query, no id), no message text. A page session has a random id that is
// not stored in the browser.
// Browser-safe, no I/O.
import * as z from "zod/mini";

export const RUM_PATH = "/rum";
/** The largest body the Worker reads, and the most events in one report. */
export const RUM_BODY_MAX = 16 * 1024;
export const RUM_REPORT_EVENTS = 20;
/** The page sends a report at this many events, RUM_FLUSH_MS after its oldest waiting event, and when it is hidden or
 *  goes away. */
export const RUM_FLUSH_EVENTS = 10;
export const RUM_FLUSH_MS = 60_000;
/** The oldest event a report may carry (its `ago_ms`): a tab asleep for longer is still counted, not dropped. */
export const RUM_MAX_AGO_MS = 24 * 60 * 60 * 1000;
/** A flow longer than this is not a measure (a sleeping laptop, a hidden tab): it is dropped. */
export const RUM_MAX_DURATION_MS = 60 * 60 * 1000;
/** Days of rows that pruneRum keeps. */
export const RUM_KEEP_DAYS = 30;

export const EDITOR_FLOWS = ["preview_load", "section_open", "content_change", "preview_render", "save", "publish"] as const;
export const FLOW_OUTCOMES = ["ok", "error", "timeout", "needs_input", "abandoned"] as const;
/** Why a save was first refused (web/editor/perf.ts SaveRebaseReason). */
export const SAVE_REBASE_REASONS = ["live_moved", "deleted", "draft_emptied", "own_lost_answer", "same_body", "guard_only", "other_writer", "unknown"] as const;

/** The oldest object instance a save's `do_age_s` may name: 30 days. */
const RUM_MAX_AGE_S = 30 * 86_400;
/** A short identifier: no space, `@` or `/`, so no message, email, URL or path fits. */
export const LABEL = /^[A-Za-z0-9_.:-]{1,64}$/;
const label = z.string().check(z.regex(LABEL));
const ms = z.number().check(z.minimum(0), z.maximum(RUM_MAX_DURATION_MS));
const count = z.int().check(z.minimum(0), z.maximum(100_000));
/** A redacted path (perf.ts rumPagePath): `/` and segments of `A-Za-z0-9_.:-`, no 4 digits in a row, no query. */
export const PAGE_PATH = /^(?!.*\d{4})\/(?:[A-Za-z0-9_.:-]+(?:\/[A-Za-z0-9_.:-]+)*)?$/;
const pagePath = z.string().check(z.maxLength(96), z.regex(PAGE_PATH));

/** The props a flow may carry besides flow, outcome and duration_ms (Studio's `perf_editor_flow` props). A prop that
 *  is not here, or not of its shape, is dropped (the event stays). */
export const RUM_PROPS = {
  backend: z.enum(["v8_hosted"]),
  // Every flow: where the editor runs (perf.ts EditorHost); save and publish: how the tool call went (EDITOR_TRANSPORT).
  host: z.enum(["studio", "mcp_app", "standalone"]),
  transport: z.enum(["studio_proxy", "host_proxy", "direct"]),
  surface: z.enum(["draft"]),
  source: z.enum(["list", "preview"]),
  kind: z.enum(["edit"]),
  mode: z.enum(["hosted"]),
  viewport: z.enum(["desktop", "mobile", "tablet"]),
  error_kind: label,
  error_code: z.union([label, z.int()]),
  error_status: z.int().check(z.minimum(0), z.maximum(999)),
  writes: count,
  // content_change: the save calls inside it (counted in the store, so chained saves count), the sum of their times and
  // of their waits for an earlier save in flight (perf.ts contentChangeTracker).
  saves: count,
  save_busy_ms: ms,
  save_wait_ms: ms,
  failed_writes: count,
  blocks: count,
  rounds: count,
  save_ms: z.nullable(ms),
  preview_ms: z.nullable(ms),
  server_ms: ms,
  do_ms: ms,
  do_run_ms: ms,
  do_ops: count,
  do_r2_ms: ms,
  // save and publish: what tells a slow object run's causes apart (src/cms/site-object.ts `timing`): the slowest bucket
  // operation, the KB of bodies read, the object instance's age (seconds) and requests since it started, the KB of bodies
  // its isolate caches, its open sockets.
  do_r2_max_ms: ms,
  do_read_kb: count,
  do_age_s: z.int().check(z.minimum(0), z.maximum(RUM_MAX_AGE_S)),
  do_reqs: z.int().check(z.minimum(0)),
  do_cache_kb: count,
  do_ws: count,
  // save and publish: what came before and after the object's run (site-object.ts `withEntry`): its whole time from the
  // request's arrival (`do_ms` minus it: the hop), the wait for the draft's lock, the request body's arrival and KB.
  do_in_ms: ms,
  do_wait_ms: ms,
  do_body_ms: ms,
  do_sent_kb: count,
  // save, a flow that met a conflict (web/editor/perf.ts saveConflictProps): why its first round was refused, that
  // round's call, the time from the refusal to the flow's end, the block reads the conflict needed. With more than one
  // round and a last round that saved: whether that answer carried Server-Timing, and its server share (`last_*`, the
  // keys above for the last round only; the plain keys stay for flows of one round).
  rebase_reason: z.enum(SAVE_REBASE_REASONS),
  first_round_ms: ms,
  rebase_ms: ms,
  reconcile_read_ms: ms,
  server_timing: z.enum(["present", "absent"]),
  last_server_ms: ms,
  last_do_ms: ms,
  last_do_run_ms: ms,
  last_do_ops: count,
  last_do_r2_ms: ms,
  last_do_wait_ms: ms,
  settle_ms: ms,
  publish_ms: ms,
  page_age_ms: z.number().check(z.minimum(0), z.maximum(7 * 86_400_000)),
  request_ms: z.nullable(ms),
  ready_ms: z.nullable(ms),
  final_ms: z.nullable(ms),
  // preview_load: how the page asked for came on screen (perf.ts PreviewFinalStep): the first load itself, a later frame
  // load (a reload), or an HTML swap. Null when it never did. Only `reload` and `swap` are a second step.
  final_step: z.nullable(z.enum(["first_load", "reload", "swap"])),
  // preview_load: whether the tab was visible when the preview mounted (a hidden tab throttles the frame), and whether
  // an earlier preview of this tab came before it (perf.ts previewMount): why (another draft or site, another page, the
  // same) and how long no preview was there (null: the earlier one was still mounted).
  visible: z.boolean(),
  remount: z.boolean(),
  // preview_load: the row of the automatic retry of a page that loaded without saying deco:ready (content.tsx
  // usePreviewNoResponse). The silent load before it has its own `no_channel` row.
  retried: z.boolean(),
  reason: z.enum(["draft", "page", "same"]),
  away_ms: z.nullable(ms),
  // preview_load and preview_render: which page it loaded or rendered: the open page's block name and the path asked
  // for, redacted (perf.ts previewPageProps). Null: no page open, or no path. preview_render also says how many
  // sections the page has (`sections`, capped at 500; null: not known).
  page_block: z.nullable(label),
  page_path: z.nullable(pagePath),
  sections: z.nullable(z.int().check(z.minimum(0), z.maximum(500))),
  waited_for_preview: z.boolean(),
  waited_blocks: count,
  blocks_failed: count,
  blocks_outcome: z.enum(["ok", "error", "timeout", "abandoned"]),
  published: z.boolean(),
  // preview_render: what asked for the swap (a save's new pointer, a variant picked, a pointer moved without a save:
  // a publish, another person's change), how long after the frame's document said deco:ready, whether a frame was
  // loading behind it when it failed, and when a `start` that came too late arrived (from the ask).
  trigger: z.enum(["save", "variant", "pointer", "other"]),
  since_ready_ms: z.nullable(ms),
  frame_loading: z.boolean(),
  late_start_ms: z.nullable(ms),
  // preview_render `timeout` / `abandoned`: where the swap had stopped (perf.ts SwapStage), when the page said
  // `html-swap:start` (from the ask; null: never; every row has it), and how many frame loads were asked while it ran.
  swap_stage: z.enum(["not_asked", "asked", "started", "ended_elsewhere"]),
  start_ms: z.nullable(ms),
  frame_reloads: count,
  // preview_render `abandoned` because a newer swap replaced it (perf.ts supersededProps): `superseded` true and what
  // asked for the newer one (as `trigger`). An abandoned row without them: the preview went away (unmount, navigation).
  superseded: z.literal(true),
  superseded_by: z.enum(["save", "variant", "pointer", "other"]),
  // preview_render `ok` / `error`: where the swap's time went (perf.ts swapEndProps; the page's HtmlSwapTiming): `start_ms`
  // above (the ask until the page said start), then how the page swapped (`html` its own fetch, `router` the site's
  // refresh), its fetch until the headers, the headers until the body was read and the body's KB, the site's own
  // Server-Timing `total`, the stylesheets it waited for and how many, and the DOM swap until it said end. Numbers only.
  swap_mode: z.enum(["html", "router"]),
  ttfb_ms: ms,
  body_ms: ms,
  html_kb: z.int().check(z.minimum(0), z.maximum(100_000)),
  site_server_ms: ms,
  css_ms: ms,
  css_n: z.int().check(z.minimum(0), z.maximum(1_000)),
  apply_ms: ms,
  // preview_render, router mode: the deadline the page's refresh had (studio-modules/html-swap.ts routerDeadlineMs).
  cutoff_ms: ms,
} as const;
export type RumProps = Record<string, string | number | boolean | null>;

const EventHead = z.object({
  flow: z.enum(EDITOR_FLOWS),
  outcome: z.enum(FLOW_OUTCOMES),
  duration_ms: ms,
  /** How long before the report the flow ended, ms (the row's time is the Worker's clock minus this). */
  ago_ms: z.optional(z.number().check(z.minimum(0), z.maximum(RUM_MAX_AGO_MS))),
});

/** POST /rum (also the page's beacon, as text/plain). The events are checked one by one (rumEvent). */
export const RumReport = z.object({
  v: z.literal(1),
  /** The page session: random, made at page load, kept nowhere. */
  sid: z.string().check(z.regex(/^[A-Za-z0-9_-]{8,32}$/)),
  /** The editor's build (the git commit it was built from). */
  build: label,
  /** The open site's org and site slugs (null before one is open). */
  org: z.nullable(label),
  site: z.nullable(label),
  events: z.array(z.unknown()).check(z.minLength(1), z.maxLength(RUM_REPORT_EVENTS)),
});
export type RumReport = z.infer<typeof RumReport>;

export type RumEvent = z.infer<typeof EventHead> & { props: RumProps };

/** One event of a report, or null when its flow, outcome or duration is not valid. Unknown props, and props of the wrong
 *  shape, are dropped. */
export function rumEvent(raw: unknown): RumEvent | null {
  const head = EventHead.safeParse(raw);
  if (!head.success) return null;
  const all = raw as Record<string, unknown>;
  const props: RumProps = {};
  const given = (all.props && typeof all.props === "object" ? all.props : {}) as Record<string, unknown>;
  for (const [key, schema] of Object.entries(RUM_PROPS)) {
    if (!(key in given)) continue;
    const r = (schema as z.ZodMiniType).safeParse(given[key]);
    if (r.success) props[key] = r.data as RumProps[string];
  }
  return { ...head.data, duration_ms: Math.round(head.data.duration_ms), props };
}
