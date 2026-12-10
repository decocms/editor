/**
 * The Monitor's pages table, its errors-by-kind series and its per-route log stream, read straight from the telemetry
 * warehouse like `monitor-paths.ts` (same connection, same `ServiceName` + `deco.site` + production scope, a bounded
 * window, a LIMIT). Studio's `site/data` answers the site-wide numbers; these are the cuts it has no view for:
 *
 *   - `site/pages`: per `http.route` requests, 5xx / 4xx, p50 / p95, edge cache hit rate (the `cache` label of
 *     `http.server.request.duration`, HIT of HIT + MISS) and a requests / 5xx series per route for the trend and the
 *     page detail;
 *   - `site/error-kinds`: error logs (severity 17+) over time by where they came from: a section, a loader (or an
 *     upstream provider call), or anything else, from `deco.block.type` / `provider`, as Studio's errors view tells them;
 *     and the same logs per (message, route), Studio's error groups, as a series for their sparklines;
 *   - `site/route-events`: the error / warn / info logs of one route (`LogAttributes['http.route']`), newest first,
 *     in the Logs tab's shape, so "logs of this page" filters on the route and not on message text.
 *
 * Windows and buckets are Studio's (`resolveSiteWindow`): 1 h by the minute, 24 h by 15 min, 7 d by 2 h, the end
 * rounded up to the bucket, so these series line up with `site/data`'s timeline.
 */
import type { Env } from "./env";
import { collectorConfigured, quantile, query } from "./monitor-paths";

export const PAGES_ROUTE = "site/pages";
export const ERROR_KINDS_ROUTE = "site/error-kinds";
export const ROUTE_EVENTS_ROUTE = "site/route-events";

type CHEnv = Pick<Env, "CLICKHOUSE_ANALYTICS_ADDRESS" | "CLICKHOUSE_ANALYTICS_USERNAME" | "CLICKHOUSE_ANALYTICS_PASSWORD">;
type Opts = { now?: number; fetch?: typeof fetch };

const RANGES: Record<string, { ms: number; stepS: number }> = {
  "1h": { ms: 3600_000, stepS: 60 },
  "24h": { ms: 86400_000, stepS: 900 },
  "7d": { ms: 7 * 86400_000, stepS: 7200 },
};

/** Studio's window for a range ending now: the end rounded up to the bucket. Null for an unknown range. */
export function windowOf(range: string, now: number): { startMs: number; endMs: number; stepS: number } | null {
  const r = RANGES[range];
  if (!r) return null;
  const stepMs = r.stepS * 1000;
  const endMs = Math.ceil((now + 1) / stepMs) * stepMs;
  return { startMs: endMs - r.ms, endMs, stepS: r.stepS };
}

const SCOPE = `ServiceName = {slug:String}
  AND ResourceAttributes['deco.site'] = {slug:String}
  AND ResourceAttributes['deployment.environment.name'] IN ('production', '')`;
const IN_WINDOW = (col: string) => `${col} >= fromUnixTimestamp64Milli({start:Int64}) AND ${col} < fromUnixTimestamp64Milli({end:Int64})`;
const SERVER = `MetricName = 'http.server.request.duration' AND length(BucketCounts) = length(ExplicitBounds) + 1`;

export const routesSql = `SELECT
  Attributes['http.route'] AS route,
  any(Attributes['deco.page']) AS page,
  ExplicitBounds AS bounds,
  sumForEach(BucketCounts) AS buckets,
  sum(Count) AS count,
  max(Max) AS max,
  sumIf(Count, Attributes['status_class'] = '5xx') AS e5,
  sumIf(Count, Attributes['status_class'] = '4xx') AS e4,
  sumIf(Count, Attributes['cache'] = 'HIT') AS hits,
  sumIf(Count, Attributes['cache'] IN ('HIT', 'MISS')) AS cacheable
FROM default.otel_metrics_histogram
WHERE ${SCOPE}
  AND ${SERVER}
  AND Attributes['http.route'] != ''
  AND ${IN_WINDOW("TimeUnix")}
GROUP BY route, bounds
ORDER BY count DESC
LIMIT 1000`;

export const routeSeriesSql = `SELECT
  Attributes['http.route'] AS route,
  intDiv(toUnixTimestamp(toDateTime(TimeUnix)), {step:UInt32}) * {step:UInt32} AS t,
  sum(Count) AS count,
  sumIf(Count, Attributes['status_class'] = '5xx') AS e5
FROM default.otel_metrics_histogram
WHERE ${SCOPE}
  AND ${SERVER}
  AND Attributes['http.route'] != ''
  AND ${IN_WINDOW("TimeUnix")}
GROUP BY route, t
ORDER BY t
LIMIT 50000`;

export const errorKindsSql = `SELECT
  intDiv(toUnixTimestamp(toDateTime(Timestamp)), {step:UInt32}) * {step:UInt32} AS t,
  multiIf(
    position(LogAttributes['deco.block.type'], 'sections/') > 0, 'section',
    position(LogAttributes['deco.block.type'], 'loaders/') > 0 OR LogAttributes['provider'] != '', 'loader',
    'other') AS kind,
  count() AS n
FROM default.otel_logs
WHERE ${SCOPE}
  AND SeverityNumber >= 17
  AND ${IN_WINDOW("Timestamp")}
GROUP BY t, kind
ORDER BY t
LIMIT 5000`;

/** Error logs per (message, route) and bucket: the sparkline of each of Studio's error groups (same grouping). */
export const errorGroupsSql = `SELECT
  substring(Body, 1, 500) AS message,
  LogAttributes['http.route'] AS route,
  intDiv(toUnixTimestamp(toDateTime(Timestamp)), {step:UInt32}) * {step:UInt32} AS t,
  count() AS n
FROM default.otel_logs
WHERE ${SCOPE}
  AND SeverityNumber >= 17
  AND ${IN_WINDOW("Timestamp")}
GROUP BY message, route, t
ORDER BY n DESC
LIMIT 5000`;

export const routeEventsSql = `SELECT
  toUnixTimestamp64Nano(Timestamp) AS ts,
  concat('l', hex(cityHash64(Timestamp, TraceId, SpanId, SeverityNumber, Body))) AS id,
  multiIf(SeverityNumber >= 17, 'error', SeverityNumber >= 13, 'warn', SeverityNumber >= 9 OR SeverityNumber = 0, 'info', 'debug') AS level,
  ServiceName AS service,
  Body AS message,
  TraceId AS trace_id,
  SpanId AS span_id,
  CAST(LogAttributes, 'Map(String, String)') AS attributes
FROM default.otel_logs
WHERE ${SCOPE}
  AND LogAttributes['http.route'] = {route:String}
  AND ${IN_WINDOW("Timestamp")}
  AND has({levels:Array(String)}, multiIf(SeverityNumber >= 17, 'error', SeverityNumber >= 13, 'warn', SeverityNumber >= 9 OR SeverityNumber = 0, 'info', 'debug'))
  AND ({q:String} = '' OR positionCaseInsensitiveUTF8(Body, {q:String}) > 0 OR TraceId = {q:String})
  AND toUnixTimestamp64Nano(Timestamp) < {before:Int64}
ORDER BY Timestamp DESC
LIMIT 101`;

type Num = number | string;
type RouteSqlRow = { route: string; page: string; bounds: number[]; buckets: Num[]; count: Num; max: number; e5: Num; e4: Num; hits: Num; cacheable: Num };
type SeriesSqlRow = { route: string; t: Num; count: Num; e5: Num };

export interface PageStat {
  route: string;
  /** The CMS page the route served (`deco.page`), when the site sends it. */
  page: string;
  requests: number;
  errors5xx: number;
  errors4xx: number;
  errorRate: number;
  p50Ms: number | null;
  p95Ms: number | null;
  /** HIT / (HIT + MISS) of the edge cache; null when no request of the route was cacheable. */
  cacheHitRate: number | null;
  /** Requests and 5xx per bucket of the window (oldest first, every bucket present). */
  series: Array<{ t: number; requests: number; errors5xx: number }>;
}

const MAX_PAGES = 50;

/** Per route: the counts summed over bucket-bound groups, quantiles from the largest group (as `toPages`). */
export function toPageStats(rows: RouteSqlRow[], series: SeriesSqlRow[], w: { startMs: number; endMs: number; stepS: number }): PageStat[] {
  const by = new Map<string, { page: string; requests: number; e5: number; e4: number; hits: number; cacheable: number; main: RouteSqlRow; mainCount: number }>();
  for (const r of rows) {
    const c = Number(r.count) || 0;
    const g = by.get(r.route);
    if (!g) {
      by.set(r.route, { page: r.page || "", requests: c, e5: Number(r.e5) || 0, e4: Number(r.e4) || 0, hits: Number(r.hits) || 0, cacheable: Number(r.cacheable) || 0, main: r, mainCount: c });
      continue;
    }
    g.requests += c;
    g.e5 += Number(r.e5) || 0;
    g.e4 += Number(r.e4) || 0;
    g.hits += Number(r.hits) || 0;
    g.cacheable += Number(r.cacheable) || 0;
    if (!g.page && r.page) g.page = r.page;
    if (c > g.mainCount) Object.assign(g, { main: r, mainCount: c });
  }
  const stepMs = w.stepS * 1000;
  const n = Math.max(1, Math.round((w.endMs - w.startMs) / stepMs));
  const seriesOf = new Map<string, Array<{ t: number; requests: number; errors5xx: number }>>();
  for (const s of series) {
    const t = Number(s.t) * 1000;
    const i = Math.floor((t - w.startMs) / stepMs);
    if (!(i >= 0 && i < n)) continue;
    let arr = seriesOf.get(s.route);
    if (!arr) seriesOf.set(s.route, (arr = Array.from({ length: n }, (_, k) => ({ t: w.startMs + k * stepMs, requests: 0, errors5xx: 0 }))));
    arr[i]!.requests += Number(s.count) || 0;
    arr[i]!.errors5xx += Number(s.e5) || 0;
  }
  const ms = (v: number | null) => (v == null ? null : Math.round(v * 1000));
  return [...by]
    .map(([route, g]): PageStat => ({
      route,
      page: g.page,
      requests: g.requests,
      errors5xx: g.e5,
      errors4xx: g.e4,
      errorRate: g.requests ? g.e5 / g.requests : 0,
      p50Ms: ms(quantile(g.main.bounds, g.main.buckets, g.main.max, 0.5)),
      p95Ms: ms(quantile(g.main.bounds, g.main.buckets, g.main.max, 0.95)),
      cacheHitRate: g.cacheable > 0 ? g.hits / g.cacheable : null,
      series: seriesOf.get(route) ?? Array.from({ length: n }, (_, k) => ({ t: w.startMs + k * stepMs, requests: 0, errors5xx: 0 })),
    }))
    .sort((a, b) => b.requests - a.requests || a.route.localeCompare(b.route))
    .slice(0, MAX_PAGES);
}

export interface ErrorKindPoint {
  t: number;
  section: number;
  loader: number;
  other: number;
}

export function toErrorKinds(rows: Array<{ t: Num; kind: string; n: Num }>): ErrorKindPoint[] {
  const by = new Map<number, ErrorKindPoint>();
  for (const r of rows) {
    const t = Number(r.t) * 1000;
    if (!Number.isFinite(t)) continue;
    const p = by.get(t) ?? { t, section: 0, loader: 0, other: 0 };
    const k = r.kind === "section" || r.kind === "loader" ? r.kind : "other";
    p[k] += Number(r.n) || 0;
    by.set(t, p);
  }
  return [...by.values()].sort((a, b) => a.t - b.t);
}

export interface ErrorGroupSeries {
  message: string;
  route: string;
  /** Error logs per bucket of the window, oldest first. */
  series: number[];
}

export function toErrorGroups(rows: Array<{ message: string; route: string; t: Num; n: Num }>, w: { startMs: number; endMs: number; stepS: number }): ErrorGroupSeries[] {
  const stepMs = w.stepS * 1000;
  const n = Math.max(1, Math.round((w.endMs - w.startMs) / stepMs));
  const by = new Map<string, ErrorGroupSeries>();
  for (const r of rows) {
    const i = Math.floor((Number(r.t) * 1000 - w.startMs) / stepMs);
    if (!(i >= 0 && i < n)) continue;
    const key = `${r.message}\u0000${r.route}`;
    let g = by.get(key);
    if (!g) by.set(key, (g = { message: r.message, route: r.route, series: new Array<number>(n).fill(0) }));
    g.series[i]! += Number(r.n) || 0;
  }
  return [...by.values()];
}

const headers = { "cache-control": "no-store" };
const failedAnswer = (event: string, site: string, e: unknown) => {
  console.warn(JSON.stringify({ event, site, error: e instanceof Error ? e.message : String(e) }));
  return Response.json({ error: "The telemetry warehouse did not answer.", code: "collector_failed", source: "clickhouse" }, { status: 502, headers });
};
const badRange = () => Response.json({ error: "Unknown range.", code: "bad_range", source: "editor" }, { status: 400 });

/** GET site/pages?range=1h|24h|7d */
export async function sitePages(env: CHEnv, site: string, search: string, opts: Opts = {}): Promise<Response> {
  const w = windowOf(new URLSearchParams(search).get("range") ?? "24h", opts.now ?? Date.now());
  if (!w) return badRange();
  if (!collectorConfigured(env)) return Response.json({ data: { pages: [] }, reason: "collector_unconfigured" }, { headers });
  const f = opts.fetch ?? fetch;
  const params = { slug: site.toLowerCase(), start: w.startMs, end: w.endMs, step: w.stepS };
  try {
    const [rows, series] = await Promise.all([query<RouteSqlRow>(env, routesSql, params, f), query<SeriesSqlRow>(env, routeSeriesSql, params, f)]);
    return Response.json({ data: { pages: toPageStats(rows, series, w) }, window: w }, { headers });
  } catch (e) {
    return failedAnswer("monitor.pages_failed", site, e);
  }
}

/** GET site/error-kinds?range=1h|24h|7d */
export async function siteErrorKinds(env: CHEnv, site: string, search: string, opts: Opts = {}): Promise<Response> {
  const w = windowOf(new URLSearchParams(search).get("range") ?? "24h", opts.now ?? Date.now());
  if (!w) return badRange();
  if (!collectorConfigured(env)) return Response.json({ data: { kinds: [], groups: [] }, reason: "collector_unconfigured" }, { headers });
  try {
    const f = opts.fetch ?? fetch;
    const params = { slug: site.toLowerCase(), start: w.startMs, end: w.endMs, step: w.stepS };
    const [kinds, groups] = await Promise.all([query<{ t: Num; kind: string; n: Num }>(env, errorKindsSql, params, f), query<{ message: string; route: string; t: Num; n: Num }>(env, errorGroupsSql, params, f)]);
    return Response.json({ data: { kinds: toErrorKinds(kinds), groups: toErrorGroups(groups, w) }, window: w }, { headers });
  } catch (e) {
    return failedAnswer("monitor.error_kinds_failed", site, e);
  }
}

const LEVELS = new Set(["error", "warn", "info", "debug"]);
const PAGE = 100;

/** GET site/route-events?route=&range=&levels=&q=&cursor=: the logs of one route, in site/events' shape (logs only). */
export async function siteRouteEvents(env: CHEnv, site: string, search: string, opts: Opts = {}): Promise<Response> {
  const sp = new URLSearchParams(search);
  const w = windowOf(sp.get("range") ?? "24h", opts.now ?? Date.now());
  if (!w) return badRange();
  const route = sp.get("route") ?? "";
  const q = (sp.get("q") ?? "").trim();
  if (!route || route.length > 512 || q.length > 200) return Response.json({ error: "Bad route or query.", code: "bad_query", source: "editor" }, { status: 400 });
  const levels = (sp.get("levels") ?? "error,warn,info").split(",").filter((l) => LEVELS.has(l));
  const cursor = sp.get("cursor");
  if (cursor && !/^\d{1,20}$/.test(cursor)) return Response.json({ error: "Bad cursor.", code: "bad_query", source: "editor" }, { status: 400 });
  const empty = { total: 0, histogram: [], events: [], nextCursor: null };
  if (!collectorConfigured(env)) return Response.json({ ...empty, reason: "collector_unconfigured" }, { headers });
  try {
    type Row = { ts: Num; id: string; level: string; service: string; message: string; trace_id: string; span_id: string; attributes: Record<string, string> };
    const rows = await query<Row>(env, routeEventsSql, { slug: site.toLowerCase(), start: w.startMs, end: w.endMs, route, q, levels: `[${levels.map((l) => `'${l}'`).join(",")}]`, before: cursor ?? "9223372036854775807" }, opts.fetch ?? fetch);
    const page = rows.slice(0, PAGE);
    const events = page.map((r) => ({
      id: r.id,
      timestamp: Math.floor(Number(r.ts) / 1e6),
      kind: "log" as const,
      level: r.level,
      service: r.service,
      message: r.message,
      durationMs: null,
      traceId: r.trace_id || null,
      spanId: r.span_id || null,
      attributes: r.attributes ?? {},
    }));
    const nextCursor = rows.length > PAGE ? String(page.at(-1)!.ts) : null;
    return Response.json({ total: events.length + (nextCursor ? 1 : 0), histogram: [], events, nextCursor, more: !!nextCursor }, { headers });
  } catch (e) {
    return failedAnswer("monitor.route_events_failed", site, e);
  }
}
