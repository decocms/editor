/**
 * A site's visitor data (visits, Web Vitals, events, browser errors, heatmap), read straight from Deco Analytics'
 * ClickHouse (database `analytics`). Callers go through `readSiteData` (src/site-data.ts), which checks access and
 * finds the site's analytics id; this file only turns a proven id into bounded queries.
 *
 * Connection: SITE_ANALYTICS_DB_ADDRESS (HTTPS URL) and SITE_ANALYTICS_DB_PASSWORD (secret) of the user
 * `editor_reader`. Its role `tenant_scoped` has a row policy per table on the setting `SQL_tenant`, so every request
 * declares the site, and the SQL filters by `site_id` too. No other credential is ever used here: without these two,
 * the data is not available.
 *
 * Everything variable goes as a query parameter (`{name:Type}`), never into the SQL text.
 */
import { ANALYTICS_SITE_ID } from "./app-token";
import type { Env } from "./env";
import { audienceWindow, previousWindow } from "./monitor-audience";

export type AnalyticsEnv = Pick<Env, "SITE_ANALYTICS_DB_ADDRESS" | "SITE_ANALYTICS_DB_PASSWORD">;

const USER = "editor_reader";
const TIMEOUT_S = 15;
/** The readiness check reads one row; the Traffic tab waits for it. */
const CHECK_TIMEOUT_S = 3;

export const analyticsConfigured = (env: AnalyticsEnv) => !!(env.SITE_ANALYTICS_DB_ADDRESS && env.SITE_ANALYTICS_DB_PASSWORD);

/** A read that failed. `setup`: the database does not know our user, or gives it nothing to read (not an outage). */
export class AnalyticsError extends Error {
  constructor(
    readonly setup: boolean,
    message: string,
  ) {
    super(message);
  }
}

/** ClickHouse's codes for an unknown user, a wrong or missing password, missing grants, and a failed sign-in, and for a user that
 * may not change a setting we send (`readonly = 1`). */
const SETUP_CODES = new Set(["164", "192", "193", "194", "497", "516"]);

type Params = Record<string, string | number>;
type Row = Record<string, string | number | null>;

/** One query as the site `siteId`. The error never carries the database's text (it can quote the query). */
export async function analyticsQuery(env: AnalyticsEnv, siteId: string, sql: string, params: Params, f: typeof fetch, timeoutS = TIMEOUT_S): Promise<Row[]> {
  if (!ANALYTICS_SITE_ID.test(siteId)) throw new AnalyticsError(false, "bad analytics site id");
  if (!analyticsConfigured(env)) throw new AnalyticsError(true, "not configured");
  const url = new URL(env.SITE_ANALYTICS_DB_ADDRESS!);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(`param_${k}`, String(v));
  url.searchParams.set("param_site", siteId);
  url.searchParams.set("SQL_tenant", siteId);
  // Without it, a query that this Worker gave up on goes on in the database. A user with `readonly = 1` refuses it.
  url.searchParams.set("max_execution_time", String(timeoutS));
  const res = await f(url, {
    method: "POST",
    headers: { "X-ClickHouse-User": USER, "X-ClickHouse-Key": env.SITE_ANALYTICS_DB_PASSWORD!, "content-type": "text/plain" },
    body: `${sql}\nFORMAT JSONEachRow`,
    signal: AbortSignal.timeout(timeoutS * 1000),
  }).catch((e: unknown) => {
    throw new AnalyticsError(false, e instanceof Error ? e.name : "no answer");
  });
  const text = await res.text().catch(() => {
    throw new AnalyticsError(false, "the answer was cut");
  });
  if (!res.ok) {
    const code = res.headers.get("x-clickhouse-exception-code") ?? /^Code: (\d+)/.exec(text)?.[1] ?? "";
    throw new AnalyticsError(SETUP_CODES.has(code) || res.status === 401, `HTTP ${res.status}, code ${code || "unknown"}`);
  }
  try {
    return text
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l) as Row);
  } catch {
    // ClickHouse reports an error in the middle of a 200 as text after the rows.
    throw new AnalyticsError(false, "the answer was cut");
  }
}

/** Whether Deco Analytics has ever counted anything for the site. */
export const hasAnalytics = async (env: AnalyticsEnv, siteId: string, f: typeof fetch) =>
  (await analyticsQuery(env, siteId, "SELECT 1 AS n FROM analytics.fact_analytics_hourly WHERE site_id = {site:String} LIMIT 1", {}, f, CHECK_TIMEOUT_S)).length > 0;

// --- SQL -----------------------------------------------------------------------------------------------------------

/** Whole UTC days, both included. */
const HOURS = `site_id = {site:String} AND hour >= toDateTime({since:Date}, 'UTC') AND hour < toDateTime({until:Date} + 1, 'UTC')`;
const DAYS = `site_id = {site:String} AND day BETWEEN {since:Date} AND {until:Date}`;
/** People only: the facts leave bots out too. */
const EVENTS = `site_id = {site:String} AND ts >= fromUnixTimestamp64Milli({start:Int64}) AND ts < fromUnixTimestamp64Milli({end:Int64}) AND bot_score >= 30`;
const ONE_PAGE = `${DAYS} AND page_key = analytics_page_key({page:String}) AND device = {device:String}`;

const trafficSql = `SELECT uniqMerge(visitors) AS visitors, sum(pageviews) AS pageviews
FROM analytics.fact_analytics_hourly WHERE ${HOURS}`;

const sessionsSql = `SELECT count() AS sessions, 100 * avg(is_bounce) AS bounce, avg(duration_s) AS duration
FROM analytics.fact_sessions FINAL
WHERE site_id = {site:String} AND started_at >= toDateTime({since:Date}, 'UTC') AND started_at < toDateTime({until:Date} + 1, 'UTC')`;

const timelineSql = (hourly: boolean) => `SELECT ${hourly ? "formatDateTime(hour, '%Y-%m-%d %H:00:00', 'UTC')" : "toString(toDate(hour, 'UTC'))"} AS t,
  uniqMerge(visitors) AS visitors, sum(pageviews) AS pageviews
FROM analytics.fact_analytics_hourly WHERE ${HOURS}
GROUP BY t ORDER BY t LIMIT 1000`;

const breakdownSql = (n: "sum(pageviews)" | "uniqMerge(visitors)") => `SELECT value AS k, ${n} AS n
FROM analytics.fact_dim_hourly WHERE ${HOURS} AND dim = {dim:String}
GROUP BY k HAVING n > 0 ORDER BY n DESC LIMIT 100`;

const eventsSql = `SELECT value AS k, sum(events) AS n, uniqMerge(visitors) AS people
FROM analytics.fact_dim_hourly WHERE ${HOURS} AND dim = 'name' AND value != '$pageview'
GROUP BY k ORDER BY startsWith(k, '$'), n DESC LIMIT 200`;

const VITALS = [["lcp", 0], ["inp", 0], ["cls", 3], ["ttfb", 0], ["fcp", 0]] as const;
const p75 = VITALS.map(([m, digits]) => `round(quantileIf(0.75)(vital_${m}, vital_${m} IS NOT NULL), ${digits}) AS ${m}_p75`).join(",\n  ");
const vitalsSql = `SELECT ${p75},
  countIf(vital_lcp IS NOT NULL) AS samples
FROM analytics.raw_events WHERE ${EVENTS} AND name = '$vitals'`;
const vitalsPagesSql = `SELECT path AS k, ${p75},
  countIf(vital_lcp IS NOT NULL) AS samples
FROM analytics.raw_events WHERE ${EVENTS} AND name = '$vitals' AND path != ''
GROUP BY k HAVING samples >= 3 ORDER BY samples DESC LIMIT 50`;

const errorsSql = `SELECT error_fingerprint AS id,
  anyIf(error_type, error_type != 'repeat') AS type,
  substring(anyIf(error_message, error_message != ''), 1, 500) AS message,
  anyIf(error_file, error_file != '') AS file,
  anyIf(error_line, error_line != 0) AS line,
  sum(error_count) AS count,
  uniqExact(visitor_id) AS people,
  toUnixTimestamp64Milli(max(ts)) AS last
FROM analytics.raw_events WHERE ${EVENTS} AND name = '$error' AND error_fingerprint != ''
GROUP BY id ORDER BY count DESC LIMIT 50`;

// The heatmap facts are rewritten by a refresh, so every read is FINAL. Counts are of the sampled views; `views_est`
// is the estimate of all of them.
const heatmapPagesSql = `SELECT page_key AS k, device AS dev, sum(views) AS v, round(sum(views_est)) AS e, sum(clicks) AS c
FROM analytics.fact_hm_page_daily FINAL WHERE ${DAYS}
GROUP BY k, dev ORDER BY v DESC LIMIT 50`;
const heatmapPageSql = `SELECT sum(views) AS v, round(sum(views_est)) AS e, sum(clicks) AS c, sum(rage) AS rg, sum(dead) AS dd
FROM analytics.fact_hm_page_daily FINAL WHERE ${ONE_PAGE}`;
const heatmapElementsSql = `SELECT root AS r, toString(el) AS id, sum(clicks) AS c, sum(views) AS v, sum(rage) AS rg, sum(dead) AS dd
FROM analytics.fact_hm_elements_daily FINAL WHERE ${ONE_PAGE}
GROUP BY r, id ORDER BY c DESC LIMIT 500`;
const heatmapScrollSql = `SELECT k AS deep, x AS v
FROM (SELECT sumMap(depth) AS m FROM analytics.fact_hm_page_daily FINAL WHERE ${ONE_PAGE})
ARRAY JOIN mapKeys(m) AS k, mapValues(m) AS x
ORDER BY deep LIMIT 200`;

// --- Views ---------------------------------------------------------------------------------------------------------

/** The breakdowns: the rollup's dimension and what orders it. The first six views are the Monitor's audience. */
const BREAKDOWNS: Record<string, { dim: string; by: "sum(pageviews)" | "uniqMerge(visitors)" }> = {
  pages: { dim: "path", by: "sum(pageviews)" },
  sources: { dim: "sourceDomain", by: "uniqMerge(visitors)" },
  countries: { dim: "country", by: "uniqMerge(visitors)" },
  devices: { dim: "device", by: "uniqMerge(visitors)" },
};
export const VISITOR_VIEWS = ["summary", "timeline", ...Object.keys(BREAKDOWNS), "events", "vitals", "vitals-pages", "errors", "heatmap-pages", "heatmap"];
/** These read events over the last hours; the others read whole UTC days, today included. */
const ROLLING = new Set(["vitals", "vitals-pages", "errors"]);
const SPANS: Record<string, number> = { "1h": 3600_000, "24h": 86400_000, "7d": 7 * 86400_000, "30d": 30 * 86400_000 };
const DEVICES = new Set(["mobile", "tablet", "desktop"]);

type Days = { since: string; until: string };
export type VisitorsWindow = ({ kind: "calendar" } & Days) | { kind: "rolling"; startMs: number; endMs: number };
export interface VisitorsQuery {
  view: string;
  range: string;
  window: VisitorsWindow;
  /** The window as query parameters, with the view's own. */
  params: Params;
  hourly: boolean;
  previous: Days | null;
}

/** Checks a query; a string says what is wrong with it. */
export function visitorsQuery(q: URLSearchParams, now: number): VisitorsQuery | string {
  const view = q.get("view") ?? "summary";
  if (!VISITOR_VIEWS.includes(view)) return `unknown view: ${view}`;
  const range = q.get("range") ?? "7d";
  if (!Object.hasOwn(SPANS, range)) return `unknown range: ${range}`;
  if (ROLLING.has(view)) {
    const window = { kind: "rolling" as const, startMs: now - SPANS[range]!, endMs: now };
    return { view, range, window, params: { start: window.startMs, end: window.endMs }, hourly: false, previous: null };
  }
  const w = audienceWindow(range, now);
  if (!w) return `${view} reads whole days: range is 24h, 7d or 30d`;
  const params: Params = { since: w.since, until: w.until };
  if (Object.hasOwn(BREAKDOWNS, view)) params.dim = BREAKDOWNS[view]!.dim;
  if (view === "heatmap") {
    const page = q.get("page") ?? "/";
    const device = q.get("device") ?? "mobile";
    if (!page.startsWith("/")) return "page is a path, such as /";
    if (!DEVICES.has(device)) return `unknown device: ${device}`;
    Object.assign(params, { page, device });
  }
  return { view, range, window: { kind: "calendar", since: w.since, until: w.until }, params, hourly: w.granularity === "hourly", previous: previousWindow(w.since, w.days) };
}

const num = (v: Row[string] | undefined) => Number(v ?? 0) || 0;
const orNull = (v: Row[string] | undefined) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));
const str = (v: Row[string] | undefined) => String(v ?? "");
const vitalsOf = (r: Row | undefined) => ({ ...Object.fromEntries(VITALS.map(([m]) => [`${m}_p75`, orNull(r?.[`${m}_p75`])])), samples: num(r?.samples) });

/** The `data` of one view. The audience views have the shape the Monitor reads (`toAudienceData`). */
export async function visitorsData(env: AnalyticsEnv, siteId: string, q: VisitorsQuery, f: typeof fetch): Promise<Record<string, unknown>> {
  const { view } = q;
  const read = (sql: string, params: Params = q.params) => analyticsQuery(env, siteId, sql, params, f);
  if (view === "summary") {
    const period = async (days: Days) => {
      const [[t], [s]] = await Promise.all([read(trafficSql, { ...days }), read(sessionsSql, { ...days })]);
      const sessions = num(s?.sessions);
      return { visitors: num(t?.visitors), pageviews: num(t?.pageviews), sessions, bounceRate: sessions ? orNull(s?.bounce) : null, visitDurationS: sessions ? orNull(s?.duration) : null };
    };
    const [summary, before] = await Promise.all([period({ since: str(q.params.since), until: str(q.params.until) }), period(q.previous!)]);
    // Nothing the period before: the site was not sending yet, and a change against zero says nothing.
    return { view, summary, previous: before.visitors ? before : null };
  }
  if (view === "timeline") return { view, points: (await read(timelineSql(q.hourly))).map((r) => ({ t: str(r.t), visitors: num(r.visitors), pageviews: num(r.pageviews) })) };
  if (Object.hasOwn(BREAKDOWNS, view)) return { view, rows: (await read(breakdownSql(BREAKDOWNS[view]!.by))).map((r) => ({ key: str(r.k), count: num(r.n) })) };
  // `$` names are the tag's own events; the others are the ones the site sends with `track`.
  if (view === "events") return { view, rows: (await read(eventsSql)).map((r) => ({ name: str(r.k), count: num(r.n), visitors: num(r.people), custom: !str(r.k).startsWith("$") })) };
  if (view === "vitals") return { view, vitals: [vitalsOf((await read(vitalsSql))[0])] };
  if (view === "vitals-pages") return { view, rows: (await read(vitalsPagesSql)).map((r) => ({ path: str(r.k), ...vitalsOf(r) })) };
  if (view === "errors")
    return {
      view,
      rows: (await read(errorsSql)).map((r) => ({ id: str(r.id), type: str(r.type), message: str(r.message), file: str(r.file), line: num(r.line) || null, count: num(r.count), visitors: num(r.people), lastSeenMs: num(r.last) })),
    };
  if (view === "heatmap-pages") return { view, rows: (await read(heatmapPagesSql)).map((r) => ({ page: str(r.k), device: str(r.dev), views: num(r.v), viewsEstimate: num(r.e), clicks: num(r.c) })) };
  const [[page], elements, scroll] = await Promise.all([read(heatmapPageSql), read(heatmapElementsSql), read(heatmapScrollSql)]);
  return {
    view,
    page: q.params.page,
    device: q.params.device,
    summary: { views: num(page?.v), viewsEstimate: num(page?.e), clicks: num(page?.c), rage: num(page?.rg), dead: num(page?.dd) },
    elements: elements.map((r) => ({ section: str(r.r), element: str(r.id), clicks: num(r.c), views: num(r.v), rage: num(r.rg), dead: num(r.dd) })),
    // Views by the deepest point they reached.
    scroll: scroll.map((r) => ({ depth: num(r.deep), views: num(r.v) })),
  };
}
