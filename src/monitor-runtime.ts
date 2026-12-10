/**
 * Runtime health of a v8 site on Node.js (Next.js with `@decocms/nextjs`, blocks 8.28+): event-loop delay and
 * utilization and V8 heap use, read straight from the telemetry warehouse like `monitor-paths.ts` (same connection,
 * same `ServiceName` + `deco.site` + production scope, a bounded window, LIMIT). Workers sites and older blocks send
 * none of these; the view then answers no points and the card hides.
 *
 * Signals (OTLP gauges, one reading a minute per process, in `otel_metrics_gauge`; every point carries
 * `service.instance.id`):
 *   - `nodejs.eventloop.delay.p99` / `.max` (seconds): that minute's event-loop delay;
 *   - `nodejs.eventloop.utilization` (0–1): that minute's utilization;
 *   - `v8js.memory.heap.used` (bytes), one point per V8 heap space (`v8js.heap.space.name`);
 *   - `v8js.memory.heap.limit` (bytes): the process's heap limit, no space label.
 *
 * Shaping: loop delay is the worst process per bucket (max of p99, max of max); utilization is the mean over
 * processes and minutes; heap is summed over spaces per process and minute, divided by that process's limit, and the
 * worst process-minute wins the bucket.
 */
import type { Env } from "./env";
import { collectorConfigured, query } from "./monitor-paths";

export const RUNTIME_ROUTE = "site/runtime";

/** Range → [window ms, bucket seconds]: at most ~100 points a series. */
const RANGES: Record<string, [number, number]> = { "1h": [3600_000, 60], "24h": [86400_000, 900], "7d": [7 * 86400_000, 7200] };

const SCOPE = `ServiceName = {slug:String}
  AND ResourceAttributes['deco.site'] = {slug:String}
  AND ResourceAttributes['deployment.environment.name'] IN ('production', '')
  AND TimeUnix >= fromUnixTimestamp64Milli({start:Int64}) AND TimeUnix < fromUnixTimestamp64Milli({end:Int64})`;

export const loopSql = `SELECT
  toUnixTimestamp(toStartOfInterval(TimeUnix, INTERVAL {step:UInt32} SECOND)) * 1000 AS t,
  maxOrNullIf(Value, MetricName = 'nodejs.eventloop.delay.p99') AS p99,
  maxOrNullIf(Value, MetricName = 'nodejs.eventloop.delay.max') AS max,
  avgOrNullIf(Value, MetricName = 'nodejs.eventloop.utilization') AS elu
FROM default.otel_metrics_gauge
WHERE ${SCOPE}
  AND MetricName IN ('nodejs.eventloop.delay.p99', 'nodejs.eventloop.delay.max', 'nodejs.eventloop.utilization')
GROUP BY t
ORDER BY t
LIMIT 500`;

export const heapSql = `SELECT
  toUnixTimestamp(b) * 1000 AS t,
  max(used / lim) AS ratio,
  argMax(used, used / lim) AS used_bytes,
  argMax(lim, used / lim) AS limit_bytes
FROM (
  SELECT b, m, inst,
    sumIf(v, name = 'v8js.memory.heap.used') AS used,
    maxIf(v, name = 'v8js.memory.heap.limit') AS lim
  FROM (
    SELECT
      toStartOfInterval(TimeUnix, INTERVAL {step:UInt32} SECOND) AS b,
      toStartOfMinute(TimeUnix) AS m,
      Attributes['service.instance.id'] AS inst,
      MetricName AS name,
      Attributes['v8js.heap.space.name'] AS space,
      max(Value) AS v
    FROM default.otel_metrics_gauge
    WHERE ${SCOPE}
      AND MetricName IN ('v8js.memory.heap.used', 'v8js.memory.heap.limit')
    GROUP BY b, m, inst, name, space
  )
  GROUP BY b, m, inst
  HAVING lim > 0 AND used > 0
)
GROUP BY b
ORDER BY b
LIMIT 500`;

/** Processes reporting per bucket: distinct `service.instance.id` of the utilization gauge (one reading a minute each). */
export const instancesSql = `SELECT
  toUnixTimestamp(toStartOfInterval(TimeUnix, INTERVAL {step:UInt32} SECOND)) * 1000 AS t,
  uniqExact(Attributes['service.instance.id']) AS n
FROM default.otel_metrics_gauge
WHERE ${SCOPE}
  AND MetricName = 'nodejs.eventloop.utilization'
  AND Attributes['service.instance.id'] != ''
GROUP BY t
ORDER BY t
LIMIT 500`;

/** How far back "now" looks for reporting processes: a bit over two of their one-a-minute readings. */
export const INSTANCES_NOW_MS = 150_000;

/** Processes reporting now: distinct instance ids over the last `INSTANCES_NOW_MS` (bucket-independent, so a 2 h
 * bucket of the 7d range doesn't count every process that came and went in it). */
export const instancesNowSql = `SELECT uniqExact(Attributes['service.instance.id']) AS n
FROM default.otel_metrics_gauge
WHERE ${SCOPE}
  AND MetricName = 'nodejs.eventloop.utilization'
  AND Attributes['service.instance.id'] != ''`;

type Num = number | string | null;
type LoopSqlRow = { t: Num; p99: Num; max: Num; elu: Num };
type HeapSqlRow = { t: Num; ratio: Num; used_bytes: Num; limit_bytes: Num };

export interface LoopPoint {
  t: number;
  p99Ms: number | null;
  maxMs: number | null;
  utilization: number | null;
}
export interface HeapPoint {
  t: number;
  ratio: number;
  usedBytes: number;
  limitBytes: number;
}
export interface InstancePoint {
  t: number;
  count: number;
}
export interface RuntimeSummary {
  /** The most processes reporting in one bucket; null when none carry an instance id. */
  instancesPeak?: number | null;
  /** Processes reporting in the last few minutes (`instancesNowSql`); falls back to the latest bucket. */
  instancesNow?: number | null;
  /** The worst event-loop delay of any process in the window. */
  maxDelayMs: number | null;
  /** The worst minute's p99 delay. */
  p99Ms: number | null;
  /** Mean utilization over the window (0–1). */
  utilization: number | null;
  /** The worst process-minute's heap use against its limit. */
  heapPeak: HeapPoint | null;
}
export interface RuntimeData {
  loop: LoopPoint[];
  heap: HeapPoint[];
  instances?: InstancePoint[];
  summary: RuntimeSummary;
}

export const toInstances = (rows: Array<{ t: Num; n: Num }>): InstancePoint[] =>
  rows.map((r) => ({ t: Number(r.t), count: Number(r.n) || 0 })).filter((p) => Number.isFinite(p.t) && p.count > 0);

const n = (v: Num): number | null => (v === null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const ms = (s: Num) => {
  const v = n(s);
  return v === null ? null : Math.round(v * 1000 * 10) / 10;
};

export function toLoop(rows: LoopSqlRow[]): LoopPoint[] {
  return rows
    .map((r) => {
      const elu = n(r.elu);
      return { t: Number(r.t), p99Ms: ms(r.p99), maxMs: ms(r.max), utilization: elu === null ? null : Math.min(Math.max(elu, 0), 1) };
    })
    .filter((p) => Number.isFinite(p.t) && (p.p99Ms !== null || p.maxMs !== null || p.utilization !== null));
}

export function toHeap(rows: HeapSqlRow[]): HeapPoint[] {
  const out: HeapPoint[] = [];
  for (const r of rows) {
    const t = Number(r.t),
      ratio = n(r.ratio),
      used = n(r.used_bytes),
      lim = n(r.limit_bytes);
    if (!Number.isFinite(t) || ratio === null || used === null || lim === null || lim <= 0) continue;
    out.push({ t, ratio, usedBytes: used, limitBytes: lim });
  }
  return out;
}

export function summarize(loop: LoopPoint[], heap: HeapPoint[], instances: InstancePoint[] = [], now?: number | null): RuntimeSummary {
  const max = (xs: Array<number | null>) => xs.reduce<number | null>((m, x) => (x === null ? m : m === null ? x : Math.max(m, x)), null);
  const elus = loop.map((p) => p.utilization).filter((x): x is number => x !== null);
  const heapPeak = heap.reduce<HeapPoint | null>((m, p) => (m === null || p.ratio > m.ratio ? p : m), null);
  return {
    maxDelayMs: max(loop.map((p) => p.maxMs)),
    p99Ms: max(loop.map((p) => p.p99Ms)),
    utilization: elus.length ? elus.reduce((s, x) => s + x, 0) / elus.length : null,
    heapPeak,
    instancesPeak: instances.length ? Math.max(...instances.map((p) => p.count)) : null,
    instancesNow: now ?? instances.at(-1)?.count ?? null,
  };
}

/** GET site/runtime?range=1h|24h|7d: the Monitor's runtime health of a Node.js site (empty for Workers sites). */
export async function siteRuntime(env: Pick<Env, "CLICKHOUSE_ANALYTICS_ADDRESS" | "CLICKHOUSE_ANALYTICS_USERNAME" | "CLICKHOUSE_ANALYTICS_PASSWORD">, site: string, search: string, opts: { now?: number; fetch?: typeof fetch } = {}): Promise<Response> {
  const range = new URLSearchParams(search).get("range") ?? "24h";
  const r = RANGES[range];
  if (!r) return Response.json({ error: "Unknown range.", code: "bad_range", source: "editor" }, { status: 400 });
  const headers = { "cache-control": "no-store" };
  const empty: RuntimeData = { loop: [], heap: [], summary: summarize([], []) };
  if (!collectorConfigured(env)) return Response.json({ data: empty, reason: "collector_unconfigured" }, { headers });
  const now = opts.now ?? Date.now();
  const [span, step] = r;
  const params = { slug: site.toLowerCase(), start: now - span, end: now + 1, step };
  try {
    const f = opts.fetch ?? fetch;
    const [loopRows, heapRows, instRows, nowRows] = await Promise.all([
      query<LoopSqlRow>(env, loopSql, params, f),
      query<HeapSqlRow>(env, heapSql, params, f),
      query<{ t: Num; n: Num }>(env, instancesSql, params, f),
      query<{ n: Num }>(env, instancesNowSql, { ...params, start: now - INSTANCES_NOW_MS }, f),
    ]);
    const loop = toLoop(loopRows),
      heap = toHeap(heapRows),
      instances = toInstances(instRows);
    const data: RuntimeData = { loop, heap, instances, summary: summarize(loop, heap, instances, n(nowRows[0]?.n ?? null)) };
    return Response.json({ data, window: { startMs: params.start, endMs: now, stepS: step } }, { headers });
  } catch (e) {
    console.warn(JSON.stringify({ event: "monitor.runtime_failed", site, error: e instanceof Error ? e.message : String(e) }));
    return Response.json({ error: "The telemetry warehouse did not answer.", code: "collector_failed", source: "clickhouse" }, { status: 502, headers });
  }
}
