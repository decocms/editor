/**
 * The Monitor's `site/data` (every view) and `site/events` (the Logs tab), read straight from the telemetry warehouse
 * by the editor instead of through Studio. A port of Studio's `apps/api/src/api/routes/monitor-site.ts` and
 * `monitor-site-events.ts`: the same SQL, the same tenant scope (`ServiceName` and `deco.site`, both stamped by the
 * collector after its site-token check, production only), the same windows and the same answers, so the UI and the
 * MCP `monitor` tool see no difference. Connection, timeout and readonly user as `monitor-paths.ts`.
 *
 * Callers check site access first (appAccess) and fall back to Studio's routes when the warehouse is not configured
 * here (see `monitorCall`).
 */
import type { Env } from "./env";
import { query } from "./monitor-paths";

export const SITE_DATA_ROUTE = "site/data";
export const SITE_EVENTS_ROUTE = "site/events";

type CHEnv = Pick<Env, "CLICKHOUSE_ANALYTICS_ADDRESS" | "CLICKHOUSE_ANALYTICS_USERNAME" | "CLICKHOUSE_ANALYTICS_PASSWORD">;
type Opts = { now?: number; fetch?: typeof fetch };

// --- Windows (Studio's resolveSiteWindow) ------------------------------------------------------------------------

export type SiteRange = "1h" | "24h" | "7d";
const RANGES: Record<SiteRange, { ms: number; stepS: number }> = {
  "1h": { ms: 3600_000, stepS: 60 },
  "24h": { ms: 86400_000, stepS: 900 },
  "7d": { ms: 7 * 86400_000, stepS: 7200 },
};

export interface SiteWindow {
  range: SiteRange;
  startMs: number;
  endMs: number;
  prevStartMs: number;
  stepS: number;
}

export function resolveSiteWindow(range: string, nowMs: number): SiteWindow | null {
  if (!Object.hasOwn(RANGES, range)) return null;
  const { ms, stepS } = RANGES[range as SiteRange];
  const stepMs = stepS * 1000;
  const endMs = Math.ceil((nowMs + 1) / stepMs) * stepMs;
  const startMs = endMs - ms;
  return { range: range as SiteRange, startMs, endMs, prevStartMs: startMs - ms, stepS };
}

// --- SQL -----------------------------------------------------------------------------------------------------------

export const SITE_VIEWS = new Set(["summary", "timeline", "routes", "upstreams", "errors", "releases"]);
const REQUEST_VIEWS = new Set(["summary", "timeline", "routes"]);
export const SERVER_METRIC = "http.server.request.duration";
export const CLIENT_METRIC = "http.client.request.duration";

export const SITE_SCOPE = `ServiceName = {slug:String}
        AND ResourceAttributes['deco.site'] = {slug:String}
        AND ResourceAttributes['deployment.environment.name'] IN ('production', '')`;
const HIST_TABLE = "default.otel_metrics_histogram";
const LOGS_TABLE = "default.otel_logs";
const TRACES_TABLE = "default.otel_traces";
const inWindow = (col: string, from: string) => `${col} >= fromUnixTimestamp64Milli({${from}:Int64}) AND ${col} < fromUnixTimestamp64Milli({end:Int64})`;
const HISTOGRAM_COLUMNS = `ExplicitBounds AS bounds,
        sumForEach(BucketCounts) AS buckets,
        sum(Count) AS count,
        max(Max) AS max`;
const VALID_HISTOGRAM = "length(BucketCounts) = length(ExplicitBounds) + 1";

type Param = string | number | string[];
export interface SiteQuery {
  query: string;
  params: Record<string, Param>;
}

const baseParams = (slug: string, w: SiteWindow, metric: string) => ({ slug, metric, start: w.startMs, prev: w.prevStartMs, end: w.endMs, step: w.stepS });

/** The SQL of one view (Studio's `siteViewQuery`, verbatim). */
export function siteViewQuery(view: string, slug: string, w: SiteWindow): SiteQuery {
  switch (view) {
    case "summary":
      return {
        query: `SELECT
        TimeUnix >= fromUnixTimestamp64Milli({start:Int64}) AS current,
        ${HISTOGRAM_COLUMNS},
        sumIf(Count, Attributes['status_class'] = '5xx') AS errors,
        sumIf(Count, Attributes['cache'] = 'HIT') AS hits,
        sumIf(Count, Attributes['cache'] IN ('HIT', 'MISS')) AS cacheable
      FROM ${HIST_TABLE}
      WHERE ${SITE_SCOPE}
        AND MetricName = {metric:String}
        AND ${inWindow("TimeUnix", "prev")}
        AND ${VALID_HISTOGRAM}
      GROUP BY current, bounds`,
        params: baseParams(slug, w, SERVER_METRIC),
      };
    case "timeline":
      return {
        query: `SELECT
        intDiv(toUnixTimestamp(toDateTime(TimeUnix)), {step:UInt32}) * {step:UInt32} AS t,
        Attributes['status_class'] AS status_class,
        ${HISTOGRAM_COLUMNS}
      FROM ${HIST_TABLE}
      WHERE ${SITE_SCOPE}
        AND MetricName = {metric:String}
        AND ${inWindow("TimeUnix", "start")}
        AND ${VALID_HISTOGRAM}
      GROUP BY t, status_class, bounds
      ORDER BY t`,
        params: baseParams(slug, w, SERVER_METRIC),
      };
    case "routes":
      return {
        query: `SELECT
        Attributes['http.route'] AS route,
        ${HISTOGRAM_COLUMNS},
        sumIf(Count, Attributes['status_class'] = '5xx') AS errors
      FROM ${HIST_TABLE}
      WHERE ${SITE_SCOPE}
        AND MetricName = {metric:String}
        AND ${inWindow("TimeUnix", "start")}
        AND ${VALID_HISTOGRAM}
      GROUP BY route, bounds
      ORDER BY count DESC
      LIMIT 1000`,
        params: baseParams(slug, w, SERVER_METRIC),
      };
    case "upstreams":
      return {
        query: `SELECT
        Attributes['provider'] AS provider,
        Attributes['operation'] AS operation,
        ${HISTOGRAM_COLUMNS},
        sumIf(Count, Attributes['status_class'] IN ('5xx', 'error')) AS errors,
        sumIf(Count, Attributes['cached'] = 'true') AS cached
      FROM ${HIST_TABLE}
      WHERE ${SITE_SCOPE}
        AND MetricName = {metric:String}
        AND ${inWindow("TimeUnix", "start")}
        AND ${VALID_HISTOGRAM}
      GROUP BY provider, operation, bounds
      ORDER BY count DESC
      LIMIT 1000`,
        params: baseParams(slug, w, CLIENT_METRIC),
      };
    case "errors":
      return {
        query: `SELECT
        substring(Body, 1, 500) AS message,
        LogAttributes['http.route'] AS route,
        any(LogAttributes['error.code']) AS code,
        any(multiIf(
          LogAttributes['deco.block.type'] != '', LogAttributes['deco.block.type'],
          LogAttributes['provider'] != '', concat(LogAttributes['provider'], ' · ', LogAttributes['operation']),
          '')) AS source,
        count() AS count,
        toUnixTimestamp64Milli(max(Timestamp)) AS last_seen_ms
      FROM ${LOGS_TABLE}
      WHERE ${SITE_SCOPE}
        AND SeverityNumber >= 17
        AND ${inWindow("Timestamp", "start")}
      GROUP BY message, route
      ORDER BY count DESC, last_seen_ms DESC
      LIMIT 50`,
        params: { slug, start: w.startMs, end: w.endMs },
      };
    case "releases":
      // First seen over this window and the one before it: a release already live before the window is no change in it.
      return {
        query: `SELECT
        ResourceAttributes['deco.release'] AS release,
        toUnixTimestamp64Milli(min(TimeUnix)) AS first_seen_ms
      FROM ${HIST_TABLE}
      WHERE ${SITE_SCOPE}
        AND ${inWindow("TimeUnix", "prev")}
        AND release != ''
      GROUP BY release
      HAVING first_seen_ms >= {start:Int64}
      ORDER BY first_seen_ms
      LIMIT 50`,
        params: { slug, start: w.startMs, prev: w.prevStartMs, end: w.endMs },
      };
    default:
      throw new Error(`unknown view: ${view}`);
  }
}

/** Which metrics the site sent in the last 7 days: why a request view has no rows. */
export function metricsProbeQuery(slug: string, nowMs: number): SiteQuery {
  return {
    query: `SELECT DISTINCT MetricName AS metric
      FROM ${HIST_TABLE}
      WHERE ${SITE_SCOPE}
        AND TimeUnix >= fromUnixTimestamp64Milli({since:Int64})
      LIMIT 20`,
    params: { slug, since: nowMs - 7 * 86400_000 },
  };
}

// --- Percentiles over merged histograms (Studio's `quantile`) ------------------------------------------------------

export interface Histogram {
  bounds: number[];
  buckets: number[];
  max?: number;
}

export function quantileOf(histograms: Histogram[], q: number): number | null {
  type Piece = { lo: number; hi: number; count: number };
  const pieces: Piece[] = [];
  for (const h of histograms) {
    if (h.buckets.length !== h.bounds.length + 1) continue;
    h.buckets.forEach((raw, i) => {
      const count = Number(raw);
      if (!(count > 0)) return;
      const lo = i === 0 ? 0 : (h.bounds[i - 1] ?? 0);
      const hi = i < h.bounds.length ? (h.bounds[i] ?? lo) : Math.max(lo, Number.isFinite(h.max) ? (h.max as number) : lo);
      pieces.push({ lo, hi, count });
    });
  }
  const total = pieces.reduce((s, p) => s + p.count, 0);
  if (total === 0) return null;
  const edges = [...new Set(pieces.flatMap((p) => [p.lo, p.hi]))].sort((a, b) => a - b);
  const byCell = new Map<string, Piece>();
  const add = (lo: number, hi: number, count: number) => {
    const key = `${lo}:${hi}`;
    const cell = byCell.get(key);
    if (cell) cell.count += count;
    else byCell.set(key, { lo, hi, count });
  };
  for (const p of pieces) {
    if (p.hi === p.lo) {
      add(p.lo, p.hi, p.count);
      continue;
    }
    for (let i = 0; i < edges.length - 1; i++) {
      const a = edges[i]!;
      const b = edges[i + 1]!;
      if (a < p.lo || b > p.hi) continue;
      add(a, b, (p.count * (b - a)) / (p.hi - p.lo));
    }
  }
  const cells = [...byCell.values()].sort((x, y) => x.hi - y.hi || x.lo - y.lo);
  const target = Math.min(Math.max(q, 0), 1) * total;
  let cumulative = 0;
  for (const c of cells) {
    if (cumulative + c.count >= target && c.count > 0) {
      const within = (target - cumulative) / c.count;
      return c.lo + (c.hi - c.lo) * Math.min(Math.max(within, 0), 1);
    }
    cumulative += c.count;
  }
  return cells.at(-1)?.hi ?? null;
}

// --- Rows -> answers (Studio's shapes) -----------------------------------------------------------------------------

type Num = number | string;
type HistogramRow = { bounds: number[]; buckets: Num[]; count: Num; max: number };
const n = (v: Num | undefined | null): number => {
  const x = Number(v ?? 0);
  return Number.isFinite(x) ? x : 0;
};
const hist = (r: HistogramRow): Histogram => ({ bounds: r.bounds.map(Number), buckets: r.buckets.map(n), max: Number(r.max) });
const ratio = (part: number, whole: number): number | null => (whole > 0 ? part / whole : null);
const toMs = (s: number | null) => (s === null ? null : Math.round(s * 1000));
const sum = <T>(rs: T[], f: (r: T) => Num) => rs.reduce((s, r) => s + n(f(r)), 0);

export interface SitePeriod {
  requests: number;
  errors5xx: number;
  errorRate: number | null;
  p50Ms: number | null;
  p95Ms: number | null;
  cacheHitRate: number | null;
}
type SummaryRow = HistogramRow & { current: Num | boolean; errors: Num; hits: Num; cacheable: Num };

export function toSummary(rows: SummaryRow[], w: SiteWindow) {
  const period = (current: boolean): SitePeriod => {
    const mine = rows.filter((r) => Boolean(n(r.current as Num)) === current);
    const requests = sum(mine, (r) => r.count);
    const errors5xx = sum(mine, (r) => r.errors);
    const hs = mine.map(hist);
    return {
      requests,
      errors5xx,
      errorRate: ratio(errors5xx, requests),
      p50Ms: toMs(quantileOf(hs, 0.5)),
      p95Ms: toMs(quantileOf(hs, 0.95)),
      cacheHitRate: ratio(sum(mine, (r) => r.hits), sum(mine, (r) => r.cacheable)),
    };
  };
  const current = period(true);
  return { current, previous: period(false), perSecond: current.requests / ((w.endMs - w.startMs) / 1000) };
}

type TimelineRow = HistogramRow & { t: Num; status_class: string };
export function toTimeline(rows: TimelineRow[], w: SiteWindow) {
  const stepMs = w.stepS * 1000;
  const byT = new Map<number, TimelineRow[]>();
  for (const r of rows) {
    const t = n(r.t) * 1000;
    byT.set(t, [...(byT.get(t) ?? []), r]);
  }
  const points = [];
  for (let t = w.startMs; t < w.endMs; t += stepMs) {
    const mine = byT.get(t) ?? [];
    const by = (cls: string) => sum(mine.filter((r) => r.status_class === cls), (r) => r.count);
    points.push({ t, requests: sum(mine, (r) => r.count), "2xx": by("2xx") + by("1xx"), "3xx": by("3xx"), "4xx": by("4xx"), "5xx": by("5xx"), p95Ms: toMs(quantileOf(mine.map(hist), 0.95)) });
  }
  return points;
}

type RouteSqlRow = HistogramRow & { route: string; errors: Num };
export function toRoutes(rows: RouteSqlRow[]) {
  const groups = new Map<string, RouteSqlRow[]>();
  for (const r of rows) {
    const key = r.route || "unmatched";
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  return [...groups]
    .map(([route, rs]) => {
      const requests = sum(rs, (r) => r.count);
      const hs = rs.map(hist);
      return { route, requests, p50Ms: toMs(quantileOf(hs, 0.5)), p95Ms: toMs(quantileOf(hs, 0.95)), errorRate: ratio(sum(rs, (r) => r.errors), requests) };
    })
    .sort((a, b) => b.requests - a.requests || a.route.localeCompare(b.route))
    .slice(0, 20);
}

type UpstreamSqlRow = HistogramRow & { provider: string; operation: string; errors: Num; cached: Num };
export function toUpstreams(rows: UpstreamSqlRow[]) {
  const groups = new Map<string, UpstreamSqlRow[]>();
  for (const r of rows) {
    const key = `${r.provider}\u0000${r.operation}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  return [...groups.values()]
    .map((rs) => {
      const calls = sum(rs, (r) => r.count);
      return {
        provider: rs[0]?.provider ?? "",
        operation: rs[0]?.operation ?? "",
        calls,
        p95Ms: toMs(quantileOf(rs.map(hist), 0.95)),
        errorRate: ratio(sum(rs, (r) => r.errors), calls),
        cachedRate: ratio(sum(rs, (r) => r.cached), calls),
      };
    })
    .sort((a, b) => b.calls - a.calls)
    .slice(0, 50);
}

type ErrorSqlRow = { message: string; route: string; code: string; source: string; count: Num; last_seen_ms: Num };
export const toErrors = (rows: ErrorSqlRow[]) => rows.map((r) => ({ message: r.message, route: r.route, code: r.code, source: r.source, count: n(r.count), lastSeenMs: n(r.last_seen_ms) }));
export const toReleases = (rows: Array<{ release: string; first_seen_ms: Num }>) => rows.map((r) => ({ release: r.release, firstSeenMs: n(r.first_seen_ms) }));

export type EmptyReason = "no_telemetry" | "server_metric_missing" | "no_requests";
export function emptyReason(metricsSent: string[]): EmptyReason {
  if (metricsSent.length === 0) return "no_telemetry";
  if (!metricsSent.includes(SERVER_METRIC)) return "server_metric_missing";
  return "no_requests";
}

function isEmptyRequestView(view: string, data: unknown): boolean {
  if (view === "summary") return (data as ReturnType<typeof toSummary>).current.requests === 0;
  if (view === "timeline") return (data as Array<{ requests: number }>).every((p) => p.requests === 0);
  return (data as unknown[]).length === 0;
}

export type RunQuery = <T>(sql: string, params: Record<string, Param>) => Promise<T[]>;

export async function querySiteView(run: RunQuery, view: string, slug: string, w: SiteWindow, nowMs: number): Promise<{ data: unknown; reason?: EmptyReason }> {
  const q = siteViewQuery(view, slug, w);
  const rows = await run<never>(q.query, q.params);
  const data =
    view === "summary" ? toSummary(rows, w) : view === "timeline" ? toTimeline(rows, w) : view === "routes" ? toRoutes(rows) : view === "upstreams" ? toUpstreams(rows) : view === "errors" ? toErrors(rows) : toReleases(rows);
  if (REQUEST_VIEWS.has(view) && isEmptyRequestView(view, data)) {
    const probe = metricsProbeQuery(slug, nowMs);
    const sent = await run<{ metric: string }>(probe.query, probe.params);
    return { data: null, reason: emptyReason(sent.map((r) => r.metric)) };
  }
  return { data };
}

// --- site/events (Studio's monitor-site-events.ts) -----------------------------------------------------------------

const SITE_EVENT_KINDS = ["log", "span"] as const;
const SITE_EVENT_LEVELS = ["error", "warn", "info", "ok", "debug"] as const;
type SiteEventKind = (typeof SITE_EVENT_KINDS)[number];
type SiteEventLevel = (typeof SITE_EVENT_LEVELS)[number];
export const SITE_EVENTS_PAGE_SIZE = 100;
const MAX_QUERY_LENGTH = 200;
const MAX_SERVICES = 20;

export interface SiteEventFilters {
  kinds: SiteEventKind[];
  levels: SiteEventLevel[];
  services: string[];
  q: string;
}
export interface SiteEventsCursor {
  t: string;
  id: string;
}
export class SiteEventsInputError extends Error {}

const list = (v: string | null | undefined) => [
  ...new Set(
    (v ?? "")
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean),
  ),
];
function oneOf<T extends string>(name: string, values: string[], allowed: readonly T[]): T[] {
  for (const v of values) if (!(allowed as readonly string[]).includes(v)) throw new SiteEventsInputError(`unknown ${name}: ${v}`);
  return values as T[];
}

export function parseSiteEventFilters(q: { kinds?: string | null; levels?: string | null; services?: string | null; q?: string | null }): SiteEventFilters {
  const text = (q.q ?? "").trim();
  if (text.length > MAX_QUERY_LENGTH) throw new SiteEventsInputError("q is too long");
  return { kinds: oneOf("kind", list(q.kinds), SITE_EVENT_KINDS), levels: oneOf("level", list(q.levels), SITE_EVENT_LEVELS), services: list(q.services).slice(0, MAX_SERVICES), q: text };
}

/** Studio's cursor encoding (base64url JSON), so a cursor from either side reads on the other. */
export const encodeSiteEventsCursor = (c: SiteEventsCursor) => Buffer.from(JSON.stringify(c), "utf-8").toString("base64url");
export function decodeSiteEventsCursor(value: string): SiteEventsCursor {
  try {
    const p = JSON.parse(Buffer.from(value, "base64url").toString("utf-8")) as { t?: unknown; id?: unknown } | null;
    if (typeof p?.t === "string" && /^\d{1,20}$/.test(p.t) && typeof p.id === "string" && /^[ls][0-9A-F]{1,16}$/.test(p.id)) return { t: p.t, id: p.id };
  } catch {
    // falls through
  }
  throw new SiteEventsInputError("invalid cursor");
}

const EVENTS = `(
    SELECT
      'log' AS kind,
      toUnixTimestamp64Nano(Timestamp) AS ts,
      concat('l', hex(cityHash64(Timestamp, TraceId, SpanId, SeverityNumber, Body))) AS id,
      multiIf(
        SeverityNumber >= 17, 'error',
        SeverityNumber >= 13, 'warn',
        SeverityNumber >= 9 OR SeverityNumber = 0, 'info',
        'debug') AS level,
      ServiceName AS service,
      Body AS message,
      CAST(NULL AS Nullable(Float64)) AS duration_ms,
      TraceId AS trace_id,
      SpanId AS span_id,
      CAST(LogAttributes, 'Map(String, String)') AS attributes
    FROM ${LOGS_TABLE}
    WHERE ${SITE_SCOPE}
      AND ${inWindow("Timestamp", "start")}
    UNION ALL
    SELECT
      'span' AS kind,
      toUnixTimestamp64Nano(Timestamp) AS ts,
      concat('s', hex(cityHash64(TraceId, SpanId))) AS id,
      if(StatusCode IN ('Error', 'STATUS_CODE_ERROR'), 'error', 'ok') AS level,
      ServiceName AS service,
      SpanName AS message,
      toNullable(toFloat64(Duration) / 1e6) AS duration_ms,
      TraceId AS trace_id,
      SpanId AS span_id,
      CAST(SpanAttributes, 'Map(String, String)') AS attributes
    FROM ${TRACES_TABLE}
    WHERE ${SITE_SCOPE}
      AND ${inWindow("Timestamp", "start")}
  )`;

type Filter = keyof SiteEventFilters;
function where(f: SiteEventFilters, skip?: Filter): string {
  const c = ["1"];
  if (skip !== "kinds" && f.kinds.length) c.push("kind IN {kinds:Array(String)}");
  if (skip !== "levels" && f.levels.length) c.push("level IN {levels:Array(String)}");
  if (skip !== "services" && f.services.length) c.push("service IN {services:Array(String)}");
  if (skip !== "q" && f.q) c.push("(positionCaseInsensitiveUTF8(message, {q:String}) > 0 OR trace_id = {q:String})");
  return c.join(" AND ");
}
const eventParams = (slug: string, w: SiteWindow, f: SiteEventFilters): Record<string, Param> => ({ slug, start: w.startMs, end: w.endMs, step: w.stepS, kinds: f.kinds, levels: f.levels, services: f.services, q: f.q });

export function eventsPageQuery(slug: string, w: SiteWindow, f: SiteEventFilters, cursor: SiteEventsCursor | null): SiteQuery {
  return {
    query: `SELECT kind, ts, id, level, service, message, duration_ms, trace_id, span_id, attributes
      FROM ${EVENTS}
      WHERE ${where(f)}${cursor ? "\n        AND (ts, id) < ({cursor_t:Int64}, {cursor_id:String})" : ""}
      ORDER BY ts DESC, id DESC
      LIMIT {limit:UInt32}`,
    params: { ...eventParams(slug, w, f), limit: SITE_EVENTS_PAGE_SIZE + 1, ...(cursor ? { cursor_t: cursor.t, cursor_id: cursor.id } : {}) },
  };
}
export function eventsHistogramQuery(slug: string, w: SiteWindow, f: SiteEventFilters): SiteQuery {
  return {
    query: `SELECT
        intDiv(intDiv(ts, 1000000000), {step:UInt32}) * {step:UInt32} AS t,
        level,
        count() AS count
      FROM ${EVENTS}
      WHERE ${where(f, "levels")}
      GROUP BY t, level
      ORDER BY t`,
    params: eventParams(slug, w, f),
  };
}
export function eventsServicesQuery(slug: string, w: SiteWindow, f: SiteEventFilters): SiteQuery {
  return {
    query: `SELECT service AS name, count() AS count
      FROM ${EVENTS}
      WHERE ${where(f, "services")}
      GROUP BY name
      ORDER BY count DESC, name
      LIMIT ${MAX_SERVICES}`,
    params: eventParams(slug, w, f),
  };
}

type EventRow = { kind: SiteEventKind; ts: Num; id: string; level: SiteEventLevel; service: string; message: string; duration_ms: number | null; trace_id: string; span_id: string; attributes: Record<string, string> | null };
type LevelCounts = Record<SiteEventLevel, number>;
const zeroLevels = (): LevelCounts => ({ error: 0, warn: 0, info: 0, ok: 0, debug: 0 });

export const toEvent = (r: EventRow) => ({
  id: r.id,
  timestamp: new Date(Number(BigInt(String(r.ts)) / 1_000_000n)).toISOString(),
  kind: r.kind,
  level: r.level,
  service: r.service,
  message: r.message,
  durationMs: r.duration_ms === null ? null : n(r.duration_ms),
  traceId: r.trace_id || null,
  spanId: r.span_id || null,
  attributes: r.attributes ?? {},
});

export function toEventsHistogram(rows: Array<{ t: Num; level: SiteEventLevel; count: Num }>, w: SiteWindow): Array<LevelCounts & { t: string }> {
  const byT = new Map<number, LevelCounts>();
  for (const r of rows) {
    const t = n(r.t);
    const c = byT.get(t) ?? zeroLevels();
    if (Object.hasOwn(c, r.level)) c[r.level] += n(r.count);
    byT.set(t, c);
  }
  const out = [];
  for (let t = w.startMs / 1000; t < w.endMs / 1000; t += w.stepS) out.push({ t: new Date(t * 1000).toISOString(), ...(byT.get(t) ?? zeroLevels()) });
  return out;
}

export async function querySiteEvents(run: RunQuery, slug: string, w: SiteWindow, f: SiteEventFilters, cursor: SiteEventsCursor | null) {
  const page = eventsPageQuery(slug, w, f, cursor);
  const counted = !cursor;
  const h = counted ? eventsHistogramQuery(slug, w, f) : null;
  const s = counted ? eventsServicesQuery(slug, w, f) : null;
  const [rows, histRows, svcRows] = await Promise.all([
    run<EventRow>(page.query, page.params),
    h ? run<{ t: Num; level: SiteEventLevel; count: Num }>(h.query, h.params) : Promise.resolve([]),
    s ? run<{ name: string; count: Num }>(s.query, s.params) : Promise.resolve([]),
  ]);
  const more = rows.length > SITE_EVENTS_PAGE_SIZE;
  const events = rows.slice(0, SITE_EVENTS_PAGE_SIZE).map(toEvent);
  const last = rows[SITE_EVENTS_PAGE_SIZE - 1];
  const nextCursor = more && last ? encodeSiteEventsCursor({ t: String(last.ts), id: last.id }) : null;
  const histogram = counted ? toEventsHistogram(histRows, w) : [];
  const levels = zeroLevels();
  for (const b of histogram) for (const l of SITE_EVENT_LEVELS) levels[l] += b[l];
  let total = 0;
  for (const l of f.levels.length ? f.levels : SITE_EVENT_LEVELS) total += levels[l];
  return { total, histogram, facets: { levels, services: svcRows.map((r) => ({ name: r.name, count: n(r.count) })) }, events, nextCursor };
}

// --- Transport and handlers ----------------------------------------------------------------------------------------

/** A query parameter in ClickHouse's text form: arrays as `['a','b']`, quotes and backslashes escaped. */
export function paramValue(v: Param): string | number {
  if (!Array.isArray(v)) return v;
  return `[${v.map((s) => `'${s.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`).join(",")}]`;
}
const runner =
  (env: CHEnv, f: typeof fetch): RunQuery =>
  (sql, params) =>
    query(env, sql, Object.fromEntries(Object.entries(params).map(([k, v]) => [k, paramValue(v)])), f);

const headers = { "cache-control": "no-store" };
const failed = (event: string, site: string, e: unknown) => {
  console.warn(JSON.stringify({ event, site, error: e instanceof Error ? e.message : String(e) }));
  return Response.json({ error: "Failed to query monitor warehouse", code: "collector_failed", source: "clickhouse" }, { status: 502, headers });
};

/** GET site/data?view=&range=: Studio's answer, `{ available, view, range, window, data, reason? }`. */
export async function siteData(env: CHEnv, site: string, search: string, opts: Opts = {}): Promise<Response> {
  const sp = new URLSearchParams(search);
  const view = sp.get("view") ?? "summary";
  if (!SITE_VIEWS.has(view)) return Response.json({ error: `unknown or unavailable view: ${view}`, source: "editor" }, { status: 400, headers });
  const range = sp.get("range") ?? "24h";
  const now = opts.now ?? Date.now();
  const w = resolveSiteWindow(range, now);
  if (!w) return Response.json({ error: `unknown range: ${range}`, source: "editor" }, { status: 400, headers });
  const slug = site.toLowerCase();
  try {
    const answer = await querySiteView(runner(env, opts.fetch ?? fetch), view, slug, w, now);
    return Response.json({ available: true, view, range, window: { startMs: w.startMs, endMs: w.endMs, stepS: w.stepS }, ...answer }, { headers });
  } catch (e) {
    return failed("monitor.site_data_failed", slug, e);
  }
}

/** GET site/events?range&kinds&levels&services&q&cursor: Studio's Logs page. */
export async function siteEvents(env: CHEnv, site: string, search: string, opts: Opts = {}): Promise<Response> {
  const sp = new URLSearchParams(search);
  const range = sp.get("range") ?? "24h";
  const w = resolveSiteWindow(range, opts.now ?? Date.now());
  if (!w) return Response.json({ error: `unknown range: ${sp.get("range")}`, source: "editor" }, { status: 400, headers });
  let filters: SiteEventFilters;
  let cursor: SiteEventsCursor | null;
  try {
    filters = parseSiteEventFilters({ kinds: sp.get("kinds"), levels: sp.get("levels"), services: sp.get("services"), q: sp.get("q") });
    const raw = sp.get("cursor");
    cursor = raw ? decodeSiteEventsCursor(raw) : null;
  } catch (e) {
    if (e instanceof SiteEventsInputError) return Response.json({ error: e.message, source: "editor" }, { status: 400, headers });
    throw e;
  }
  const slug = site.toLowerCase();
  try {
    return Response.json(await querySiteEvents(runner(env, opts.fetch ?? fetch), slug, w, filters, cursor), { headers });
  } catch (e) {
    return failed("monitor.site_events_failed", slug, e);
  }
}
