/**
 * Top pages, top paths and slow / failed requests of a v8 site, read straight from the telemetry warehouse (the
 * stats-lake ClickHouse the hosted OTLP collector writes, the same one Studio's `monitor-site.ts` reads), not through
 * Studio. Signals from `@decocms/blocks` 8.24+:
 *   - `http.server.request.duration` (histogram, DELTA, seconds) labelled `deco.page` (the CMS page, else
 *     `route:<template>`) and `status_class`;
 *   - `deco.paths.top` log events (one a minute per isolate): `deco.paths` is a JSON table of
 *     `[path, template, page, count, over, sumMs, p95Ms, 5xx, hits]` (Space-Saving counts, `over` = overestimate);
 *   - `deco.request.tail` log events (5xx or slower than its page's p95, at most 10/min per isolate).
 *
 * Callers check site access first (appAccess: the person's app token for this org/site). Every query is scoped like
 * Studio's: `ServiceName` and `deco.site` (both stamped by the collector after its site-token check), production only,
 * a bounded window and a LIMIT.
 *
 * Connection: the HTTP interface of the warehouse, as Studio's `CLICKHOUSE_ANALYTICS_*`:
 *   CLICKHOUSE_ANALYTICS_ADDRESS (var), CLICKHOUSE_ANALYTICS_USERNAME (var, default "admin_monitor"),
 *   CLICKHOUSE_ANALYTICS_PASSWORD (secret). Without address and password the view answers `collector_unconfigured`.
 * The user is `readonly`: no per-query settings are sent (ClickHouse would reject them, code 164).
 */
import type { Env } from "./env";

export const PATHS_ROUTE = "site/paths";

const RANGES: Record<string, number> = { "1h": 3600_000, "24h": 86400_000, "7d": 7 * 86400_000 };
/** How far back the latest top-paths tables are merged (one per isolate per minute). */
const TOP_WINDOW_MS = 15 * 60_000;
const TIMEOUT_MS = 15_000;

const SCOPE = `ServiceName = {slug:String}
  AND ResourceAttributes['deco.site'] = {slug:String}
  AND ResourceAttributes['deployment.environment.name'] IN ('production', '')`;
const IN_WINDOW = (col: string) => `${col} >= fromUnixTimestamp64Milli({start:Int64}) AND ${col} < fromUnixTimestamp64Milli({end:Int64})`;

export interface PageRow {
  page: string;
  requests: number;
  p95Ms: number | null;
  errors5xx: number;
  errorRate: number | null;
}
export interface PathRow {
  path: string;
  template: string;
  page: string;
  count: number;
  p95Ms: number | null;
  errors5xx: number;
}
export interface TailRow {
  timeMs: number;
  reason: string;
  path: string;
  route: string;
  page: string;
  method: string;
  status: number | null;
  durationMs: number | null;
}
export interface PathsData {
  pages: PageRow[];
  top: PathRow[];
  tails: TailRow[];
}

type PathsEnv = Pick<Env, "CLICKHOUSE_ANALYTICS_ADDRESS" | "CLICKHOUSE_ANALYTICS_USERNAME" | "CLICKHOUSE_ANALYTICS_PASSWORD">;

export const collectorConfigured = (env: PathsEnv) => !!(env.CLICKHOUSE_ANALYTICS_ADDRESS && env.CLICKHOUSE_ANALYTICS_PASSWORD);

export async function query<T>(env: PathsEnv, sql: string, params: Record<string, string | number>, f: typeof fetch): Promise<T[]> {
  const url = new URL(env.CLICKHOUSE_ANALYTICS_ADDRESS!);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(`param_${k}`, String(v));
  const res = await f(url, {
    method: "POST",
    headers: { "X-ClickHouse-User": env.CLICKHOUSE_ANALYTICS_USERNAME || "admin_monitor", "X-ClickHouse-Key": env.CLICKHOUSE_ANALYTICS_PASSWORD!, "content-type": "text/plain" },
    body: `${sql}\nFORMAT JSONEachRow`,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`collector ${res.status}: ${text.slice(0, 200)}`);
  return text
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as T);
}

export const pagesSql = `SELECT
  Attributes['deco.page'] AS page,
  ExplicitBounds AS bounds,
  sumForEach(BucketCounts) AS buckets,
  sum(Count) AS count,
  max(Max) AS max,
  sumIf(Count, Attributes['status_class'] = '5xx') AS errors
FROM default.otel_metrics_histogram
WHERE ${SCOPE}
  AND MetricName = 'http.server.request.duration'
  AND Attributes['deco.page'] != ''
  AND ${IN_WINDOW("TimeUnix")}
  AND length(BucketCounts) = length(ExplicitBounds) + 1
GROUP BY page, bounds
ORDER BY count DESC
LIMIT 200`;

export const topSql = `SELECT LogAttributes['deco.paths'] AS paths
FROM default.otel_logs
WHERE ${SCOPE}
  AND LogAttributes['event.name'] = 'deco.paths.top'
  AND ${IN_WINDOW("Timestamp")}
ORDER BY Timestamp DESC
LIMIT 300`;

export const tailsSql = `SELECT
  toUnixTimestamp64Milli(Timestamp) AS t,
  LogAttributes['deco.tail.reason'] AS reason,
  LogAttributes['url.path'] AS path,
  LogAttributes['http.route'] AS route,
  LogAttributes['deco.page'] AS page,
  LogAttributes['http.request.method'] AS method,
  LogAttributes['http.response.status_code'] AS status,
  LogAttributes['deco.duration_ms'] AS duration
FROM default.otel_logs
WHERE ${SCOPE}
  AND LogAttributes['event.name'] = 'deco.request.tail'
  AND ${IN_WINDOW("Timestamp")}
ORDER BY Timestamp DESC
LIMIT 50`;

type Num = number | string;
type HistRow = { page: string; bounds: number[]; buckets: Num[]; count: Num; max: number; errors: Num };

/** The q-quantile of one histogram (seconds), linear inside a bucket; the last bucket ends at the max. */
export function quantile(bounds: number[], buckets: Num[], max: number, q: number): number | null {
  const counts = buckets.map(Number);
  const total = counts.reduce((s, c) => s + c, 0);
  if (!(total > 0)) return null;
  const target = q * total;
  let cum = 0;
  for (let i = 0; i < counts.length; i++) {
    const c = counts[i]!;
    if (c > 0 && cum + c >= target) {
      const lo = i === 0 ? 0 : bounds[i - 1]!;
      const hi = i < bounds.length ? bounds[i]! : Math.max(lo, Number.isFinite(max) ? max : lo);
      return lo + (hi - lo) * Math.min(Math.max((target - cum) / c, 0), 1);
    }
    cum += c;
  }
  return null;
}

/** Requests per `deco.page`, top 20. A page whose rows carry different bucket bounds takes its p95 from the largest group. */
export function toPages(rows: HistRow[]): PageRow[] {
  const by = new Map<string, { requests: number; errors: number; main: HistRow; mainCount: number }>();
  for (const r of rows) {
    const count = Number(r.count);
    const g = by.get(r.page);
    if (!g) by.set(r.page, { requests: count, errors: Number(r.errors), main: r, mainCount: count });
    else {
      g.requests += count;
      g.errors += Number(r.errors);
      if (count > g.mainCount) Object.assign(g, { main: r, mainCount: count });
    }
  }
  return [...by]
    .map(([page, g]) => {
      const p95 = quantile(g.main.bounds, g.main.buckets, g.main.max, 0.95);
      return { page, requests: g.requests, p95Ms: p95 == null ? null : Math.round(p95 * 1000), errors5xx: g.errors, errorRate: g.requests ? g.errors / g.requests : null };
    })
    .sort((a, b) => b.requests - a.requests || a.page.localeCompare(b.page))
    .slice(0, 20);
}

/** Merges the latest top-paths tables (each isolate's own minute) into the top 50 paths by count. */
export function toTop(rows: Array<{ paths: string }>): PathRow[] {
  const by = new Map<string, PathRow & { weighted: number }>();
  for (const r of rows) {
    let table: unknown;
    try {
      table = JSON.parse(r.paths);
    } catch {
      continue;
    }
    if (!Array.isArray(table)) continue;
    for (const row of table) {
      if (!Array.isArray(row) || typeof row[0] !== "string") continue;
      const [path, template, page, count, , , p95, errors] = row as [string, string, string, number, number, number, number | null, number];
      const c = Number(count) || 0;
      const g = by.get(path) ?? { path, template: String(template ?? ""), page: String(page ?? ""), count: 0, p95Ms: null, errors5xx: 0, weighted: 0 };
      g.count += c;
      g.errors5xx += Number(errors) || 0;
      // p95 across isolates: the count-weighted mean of theirs (an estimate; the exact one needs the raw samples).
      if (typeof p95 === "number") {
        g.weighted += c;
        g.p95Ms = Math.round(((g.p95Ms ?? 0) * (g.weighted - c) + p95 * c) / (g.weighted || 1));
      }
      by.set(path, g);
    }
  }
  return [...by.values()]
    .sort((a, b) => b.count - a.count || a.path.localeCompare(b.path))
    .slice(0, 50)
    .map(({ weighted: _, ...r }) => r);
}

type TailSqlRow = { t: Num; reason: string; path: string; route: string; page: string; method: string; status: string; duration: string };
const num = (v: string) => (v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
export const toTails = (rows: TailSqlRow[]): TailRow[] =>
  rows.map((r) => ({ timeMs: Number(r.t), reason: r.reason, path: r.path, route: r.route, page: r.page, method: r.method, status: num(r.status), durationMs: num(r.duration) }));

/** GET site/paths?range=1h|24h|7d: the Monitor's top pages, top paths and tail requests of a site. */
export async function sitePaths(env: PathsEnv, site: string, search: string, opts: { now?: number; fetch?: typeof fetch } = {}): Promise<Response> {
  const range = new URLSearchParams(search).get("range") ?? "24h";
  const ms = RANGES[range];
  if (!ms) return Response.json({ error: "Unknown range.", code: "bad_range" }, { status: 400 });
  const headers = { "cache-control": "no-store" };
  if (!collectorConfigured(env)) return Response.json({ data: { pages: [], top: [], tails: [] }, reason: "collector_unconfigured" }, { headers });
  const now = opts.now ?? Date.now();
  const f = opts.fetch ?? fetch;
  const slug = site.toLowerCase();
  const w = { slug, start: now - ms, end: now + 1 };
  try {
    const [pages, top, tails] = await Promise.all([
      query<HistRow>(env, pagesSql, w, f),
      query<{ paths: string }>(env, topSql, { ...w, start: now - Math.min(ms, TOP_WINDOW_MS) }, f),
      query<TailSqlRow>(env, tailsSql, w, f),
    ]);
    const data: PathsData = { pages: toPages(pages), top: toTop(top), tails: toTails(tails) };
    return Response.json({ data, window: { startMs: w.start, endMs: now, topStartMs: now - Math.min(ms, TOP_WINDOW_MS) } }, { headers });
  } catch (e) {
    console.warn(JSON.stringify({ event: "monitor.paths_failed", site, error: e instanceof Error ? e.message : String(e) }));
    return Response.json({ error: "The telemetry warehouse did not answer.", code: "collector_failed" }, { status: 502, headers });
  }
}
