/**
 * The Monitor's audience (visitors, pageviews, sources, devices, countries), read by the editor itself from the same
 * sources and with the same rules as Studio's `GET /api/:org/monitor/:site/audience` (apps/api/src/api/routes/monitor.ts),
 * so the answer has Studio's shape (`{ available, source, range, window, data }` or `{ available: false, reason }`):
 *
 *   1. The analytics site: the site's Studio project `metadata.analyticsSiteSlug` when valid, else its `siteSlug`
 *      (Studio's `resolveAnalyticsSiteSlug`). Another slug must pass the org's site access too (`owns`).
 *   2. Deco Analytics (the org's customer lake, `customer_lake.site_*_hourly`) when the site is registered: the
 *      registration on the project (`metadata.decoAnalytics.id`, server-written) else the control plane's
 *      `/sites/:site/analytics/status` `config.id`. Read as the org's own lake user (`org_<id>`, HMAC password), whose
 *      row policy limits it to the org's sites.
 *   3. Else OneDollarStats (Plausible v2 API) for the site's busiest host from the telemetry warehouse.
 *   4. Else `{ available: false, reason: "no-source" }`.
 *
 * Every source the request needs must be configured here, or the editor proxies Studio (`null` is returned), so a
 * partly configured editor never answers differently from Studio. Env (Studio's names and meaning):
 *   CUSTOMER_LAKE_URL, CUSTOMER_LAKE_ADMIN_USERNAME (default "customer_lake_user_admin"), CUSTOMER_LAKE_ADMIN_PASSWORD,
 *   CUSTOMER_LAKE_TENANT_SECRET, CONTROLPLANE_REST_URL, CONTROLPLANE_SERVICE_TOKEN, ONEDOLLAR_BACKEND_API_KEY and
 *   CLICKHOUSE_ANALYTICS_* (hosts).
 * Not mirrored: Studio's `monitoring` plan gate (a gateway call the editor has no client for), as for the other direct
 * Monitor reads (src/monitor-site.ts).
 */
import type { Env } from "./env";
import { collectorConfigured, query as warehouse } from "./monitor-paths";

export const AUDIENCE_ROUTE = "audience";

type AudienceEnv = Pick<
  Env,
  | "CUSTOMER_LAKE_URL"
  | "CUSTOMER_LAKE_ADMIN_USERNAME"
  | "CUSTOMER_LAKE_ADMIN_PASSWORD"
  | "CUSTOMER_LAKE_TENANT_SECRET"
  | "CONTROLPLANE_REST_URL"
  | "CONTROLPLANE_SERVICE_TOKEN"
  | "ONEDOLLAR_BACKEND_API_KEY"
  | "CLICKHOUSE_ANALYTICS_ADDRESS"
  | "CLICKHOUSE_ANALYTICS_USERNAME"
  | "CLICKHOUSE_ANALYTICS_PASSWORD"
>;

/** The Studio project of a site, as far as the audience needs it. */
export interface AudienceProject {
  site: string | null;
  analyticsSite: string | null;
  decoAnalyticsId: string | null;
}

const SITE_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,59}$/;

/** Studio's `resolveAnalyticsSiteSlug`: a valid `analyticsSiteSlug` override, else the site slug. */
export function analyticsSiteOf(project: Pick<AudienceProject, "site" | "analyticsSite"> | null | undefined, site: string): string {
  const override = project?.analyticsSite?.trim().toLowerCase() ?? "";
  if (override && SITE_SLUG_RE.test(override)) return override;
  return project?.site?.trim().toLowerCase() || site.toLowerCase();
}

export const lakeConfigured = (env: AudienceEnv) => !!(env.CUSTOMER_LAKE_URL && env.CUSTOMER_LAKE_ADMIN_PASSWORD && env.CUSTOMER_LAKE_TENANT_SECRET);
export const controlplaneConfigured = (env: AudienceEnv) => !!(env.CONTROLPLANE_REST_URL && env.CONTROLPLANE_SERVICE_TOKEN);
export const oneDollarConfigured = (env: AudienceEnv) => !!env.ONEDOLLAR_BACKEND_API_KEY && collectorConfigured(env);

/** The audience views → the report each reads (Studio's `AUDIENCE_REPORTS`). */
export const AUDIENCE_REPORTS: Record<string, string> = { summary: "kpis", timeline: "timeseries", pages: "pages", sources: "sources", countries: "countries", devices: "devices" };
/** The ranges → inclusive UTC calendar windows (Studio's `AUDIENCE_RANGE_WINDOW` over `RANGE_TO_WINDOW`). */
const RANGES: Record<string, { days: number; granularity: "hourly" | "daily" }> = {
  "24h": { days: 1, granularity: "hourly" },
  "7d": { days: 7, granularity: "daily" },
  "30d": { days: 30, granularity: "daily" },
};

const DAY = 86400_000;
const isoDate = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function audienceWindow(range: string, now: number) {
  const w = RANGES[range];
  if (!w) return null;
  return { since: isoDate(now - (w.days - 1) * DAY), until: isoDate(now), granularity: w.granularity, days: w.days };
}

/** The window of equal length just before `since` (Studio's `previousWindow`). */
export function previousWindow(since: string, days: number): { since: string; until: string } {
  const s = Date.parse(`${since}T00:00:00Z`);
  return { since: isoDate(s - days * DAY), until: isoDate(s - DAY) };
}

export interface AudienceRow {
  dimensions: string[];
  metrics: number[];
}
type Source = "deco-analytics" | "onedollar";
type Win = { since: string; until: string; granularity: "hourly" | "daily" };

// --- the customer lake --------------------------------------------------------------------------------------------

const LAKE_TIMEOUT_MS = 40_000;
const ORG_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The org's lake user (Studio's `tenantCredentials`): `org_<id>`, password `Lk1!` + HMAC-SHA256(secret, id) hex. */
export async function tenantCredentials(organizationId: string, secret: string): Promise<{ username: string; password: string }> {
  if (!ORG_ID.test(organizationId)) throw new Error("Invalid organization id for the data lake");
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(organizationId)));
  return { username: `org_${organizationId}`, password: `Lk1!${[...mac].map((b) => b.toString(16).padStart(2, "0")).join("")}` };
}

async function lakeHttp(env: AudienceEnv, user: string, key: string, sql: string, params: Record<string, string>, f: typeof fetch): Promise<string> {
  const url = new URL(env.CUSTOMER_LAKE_URL!);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(`param_${k}`, v);
  const res = await f(url, {
    method: "POST",
    headers: { "X-ClickHouse-User": user, "X-ClickHouse-Key": key, "content-type": "text/plain" },
    body: sql,
    signal: AbortSignal.timeout(LAKE_TIMEOUT_MS),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`customer lake ${res.status}: ${text.slice(0, 200)}`);
  return text;
}

/** Org users this isolate already ensured; CREATE USER IF NOT EXISTS makes a repeat harmless. */
const ensured = new Set<string>();

async function ensureTenantUser(env: AudienceEnv, username: string, password: string, f: typeof fetch) {
  if (ensured.has(username)) return;
  const admin = env.CUSTOMER_LAKE_ADMIN_USERNAME || "customer_lake_user_admin";
  // Both values come from tenantCredentials: a validated id and hex (Studio's exact statements).
  await lakeHttp(
    env,
    admin,
    env.CUSTOMER_LAKE_ADMIN_PASSWORD!,
    `CREATE USER IF NOT EXISTS \`${username}\` IDENTIFIED WITH sha256_password BY '${password}' SETTINGS PROFILE customer_lake_tenant_limits DEFAULT ROLE customer_lake_tenant`,
    {},
    f,
  );
  await lakeHttp(env, admin, env.CUSTOMER_LAKE_ADMIN_PASSWORD!, `GRANT customer_lake_tenant TO \`${username}\``, {}, f);
  ensured.add(username);
}

async function queryLake(env: AudienceEnv, organizationId: string, sql: string, params: Record<string, string>, f: typeof fetch): Promise<Record<string, unknown>[]> {
  const { username, password } = await tenantCredentials(organizationId, env.CUSTOMER_LAKE_TENANT_SECRET!);
  await ensureTenantUser(env, username, password, f);
  const text = await lakeHttp(env, username, password, `${sql}\nFORMAT JSONEachRow`, params, f);
  return text
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

type Measure = "visitors" | "pageviews" | "events";
const BREAKDOWNS: Record<string, { dim: string; metrics: Measure[]; order: Measure }> = {
  pages: { dim: "path", metrics: ["pageviews", "visitors"], order: "pageviews" },
  sources: { dim: "sourceDomain", metrics: ["visitors"], order: "visitors" },
  countries: { dim: "country", metrics: ["visitors"], order: "visitors" },
  devices: { dim: "device", metrics: ["visitors"], order: "visitors" },
};

const LAKE_WINDOW = `site_id = {site:String}
  AND hour >= toDateTime({since:Date}) - INTERVAL 1 DAY
  AND hour < toDateTime({until:Date}) + INTERVAL 2 DAY
  AND toDate(hour, {tz:String}) BETWEEN {since:Date} AND {until:Date}`;

/** Studio's `loadDecoAudience` (UTC), rows in OneDollarStats' positional shape. */
export async function loadDecoAudience(env: AudienceEnv, organizationId: string, siteId: string, report: string, w: Win, f: typeof fetch): Promise<AudienceRow[]> {
  const params = { site: siteId, tz: "UTC", since: w.since, until: w.until };
  if (report === "kpis") {
    const [r] = await queryLake(
      env,
      organizationId,
      `SELECT uniqMerge(visitors) AS visitors, sum(pageviews) AS pageviews FROM customer_lake.site_traffic_hourly FINAL WHERE ${LAKE_WINDOW}`,
      params,
      f,
    );
    return [{ dimensions: [], metrics: [Number(r?.visitors ?? 0), 0, Number(r?.pageviews ?? 0), 0, 0] }];
  }
  if (report === "timeseries") {
    const bucket = w.granularity === "hourly" ? "formatDateTime(toStartOfHour(hour, {tz:String}), '%Y-%m-%d %H:00:00', {tz:String})" : "toString(toDate(hour, {tz:String}))";
    const rows = await queryLake(
      env,
      organizationId,
      `SELECT ${bucket} AS bucket, uniqMerge(visitors) AS visitors, sum(pageviews) AS pageviews FROM customer_lake.site_traffic_hourly FINAL WHERE ${LAKE_WINDOW} GROUP BY bucket ORDER BY bucket`,
      params,
      f,
    );
    return rows.map((r) => ({ dimensions: [String(r.bucket)], metrics: [Number(r.pageviews), 0, Number(r.visitors), 0, 0] }));
  }
  const spec = BREAKDOWNS[report];
  if (!spec) return [];
  const rows = await queryLake(
    env,
    organizationId,
    `SELECT value, uniqMerge(visitors) AS visitors, sum(pageviews) AS pageviews, sum(events) AS events FROM customer_lake.site_dims_hourly FINAL WHERE ${LAKE_WINDOW} AND dim = {dim:String} GROUP BY value ORDER BY ${spec.order} DESC LIMIT 100`,
    { ...params, dim: spec.dim },
    f,
  );
  return rows.map((r) => ({ dimensions: [String(r.value)], metrics: spec.metrics.map((m) => Number(r[m])) }));
}

// --- the control plane ----------------------------------------------------------------------------------------------

export type Registration = { status: "registered"; id: string } | { status: "unregistered" } | { status: "unhosted" } | { status: "error" };

/** Studio's `readAnalyticsRegistration`: `config.id` of `/sites/:site/analytics/status` once registered. */
export async function readRegistration(env: AudienceEnv, site: string, f: typeof fetch): Promise<Registration> {
  try {
    const res = await f(`${env.CONTROLPLANE_REST_URL!.replace(/\/+$/, "")}/sites/${encodeURIComponent(site)}/analytics/status`, {
      headers: { authorization: `Bearer ${env.CONTROLPLANE_SERVICE_TOKEN}`, accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 404) {
      const b = (await res.json().catch(() => null)) as { error?: unknown; message?: unknown } | null;
      if (b?.error === "not_found" && typeof b.message === "string" && b.message.startsWith("unknown site:")) return { status: "unhosted" };
    }
    if (!res.ok) return { status: "error" };
    const b = (await res.json().catch(() => null)) as { registered?: boolean; config?: { id?: string } | null } | null;
    return b?.registered && b.config?.id ? { status: "registered", id: b.config.id } : { status: "unregistered" };
  } catch {
    return { status: "error" };
  }
}

// --- OneDollarStats -------------------------------------------------------------------------------------------------

const OD_API = "https://deco.lilstts.com/plausible";
const OD_REPORTS: Record<string, { metrics: string[]; dimension?: string; order?: string }> = {
  kpis: { metrics: ["visitors", "visits", "pageviews", "bounce_rate", "visit_duration"] },
  timeseries: { metrics: ["pageviews", "visits", "visitors", "bounce_rate", "visit_duration"] },
  pages: { metrics: ["pageviews", "visitors"], dimension: "event:page", order: "pageviews" },
  sources: { metrics: ["visitors"], dimension: "visit:referrer", order: "visitors" },
  countries: { metrics: ["visitors"], dimension: "visit:country", order: "visitors" },
  devices: { metrics: ["visitors"], dimension: "visit:device", order: "visitors" },
};

export const toOneDollarHostname = (host: string) => (host.endsWith(".deco.site") || host.startsWith("www.") ? host : `www.${host}`);

/** Studio's `siteOdHosts`: the site's busiest hosts over 90 days from the warehouse, as OneDollarStats names them. */
export async function siteOdHosts(env: AudienceEnv, slug: string, now: number, f: typeof fetch): Promise<string[]> {
  const rows = await warehouse<{ host: string }>(
    env,
    `SELECT host FROM default.fact_usage_daily_view
      WHERE site_id IN (SELECT id FROM default.dim_sites WHERE name = {slug:String})
        AND date >= {since:Date} AND date <= {until:Date}
      GROUP BY host ORDER BY sum(requests) DESC LIMIT 25`,
    { slug, since: isoDate(now - 89 * DAY), until: isoDate(now) },
    f,
  );
  return [...new Set(rows.map((r) => r.host).filter(Boolean).map(toOneDollarHostname))];
}

async function readOneDollar(apiKey: string, host: string, report: string, w: Win, f: typeof fetch): Promise<AudienceRow[]> {
  const spec = OD_REPORTS[report]!;
  const dimension = report === "timeseries" ? (w.granularity === "hourly" ? "time:hour" : "time:day") : spec.dimension;
  const res = await f(OD_API, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": apiKey, accept: "application/json" },
    body: JSON.stringify({
      site_id: host,
      metrics: spec.metrics,
      date_range: [w.since, w.until],
      ...(dimension ? { dimensions: [dimension] } : {}),
      ...(spec.order ? { order_by: [[spec.order, "desc"]] } : {}),
      pagination: { limit: 100, offset: 0 },
    }),
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) throw new Error(`OneDollarStats ${res.status}`);
  const b = (await res.json().catch(() => null)) as { results?: AudienceRow[] } | null;
  return b?.results ?? [];
}

// --- the answer -----------------------------------------------------------------------------------------------------

/** Studio's `toAudienceData`. */
export function toAudienceData(view: string, rows: AudienceRow[], previous: AudienceRow[] | null, source: Source) {
  const od = source === "onedollar";
  const summary = (r: AudienceRow[] | null) => {
    const m = r?.[0]?.metrics;
    if (!m) return null;
    return { visitors: m[0] ?? 0, pageviews: m[2] ?? 0, sessions: od ? (m[1] ?? null) : null, bounceRate: od ? (m[3] ?? null) : null, visitDurationS: od ? (m[4] ?? null) : null };
  };
  if (view === "summary") return { view, summary: summary(rows) ?? { visitors: 0, pageviews: 0, sessions: null, bounceRate: null, visitDurationS: null }, previous: summary(previous) };
  if (view === "timeline") return { view, points: rows.map((r) => ({ t: r.dimensions[0] ?? "", visitors: r.metrics[2] ?? 0, pageviews: r.metrics[0] ?? 0 })) };
  return { view, rows: rows.map((r) => ({ key: r.dimensions[0] ?? "", count: r.metrics[0] ?? 0 })) };
}

export interface AudienceInput {
  organizationId: string;
  /** The analytics site (analyticsSiteOf), already checked to be the org's. */
  traffic: string;
  /** The traffic site's project registration (`metadata.decoAnalytics.id`), if any. */
  storedRegistration: string | null;
}

const headers = { "cache-control": "no-store" };
const fail = (status: number, error: string, source: string, code?: string) => Response.json({ error, source, ...(code ? { code } : {}) }, { status, headers });

/** Validates the query the way Studio does; a Response when it's bad. */
export function audienceQuery(search: string, now: number) {
  const q = new URLSearchParams(search);
  const view = q.get("view") ?? "summary";
  if (!Object.hasOwn(AUDIENCE_REPORTS, view)) return fail(400, `unknown view: ${view}`, "editor");
  const range = q.get("range") ?? "7d";
  const window = audienceWindow(range, now);
  if (!window) return fail(400, `unknown range: ${range}`, "editor");
  const source = q.get("source");
  if (source && source !== "deco-analytics" && source !== "onedollar") return fail(400, `unknown source: ${source}`, "editor");
  return { view, report: AUDIENCE_REPORTS[view]!, range, window, source: source as Source | null };
}

/** Whether this editor has every source a request with `source` may need; else Studio answers it. */
export function audienceDirect(env: AudienceEnv, source: Source | null): boolean {
  const lake = source === "onedollar" || (lakeConfigured(env) && controlplaneConfigured(env));
  const od = source === "deco-analytics" || oneDollarConfigured(env);
  return lake && od;
}

/** GET audience, answered by the editor (callers checked audienceDirect, site access and the traffic site's ownership). */
export async function siteAudience(env: AudienceEnv, input: AudienceInput, search: string, opts: { now?: number; fetch?: typeof fetch } = {}): Promise<Response> {
  const now = opts.now ?? Date.now();
  const f = opts.fetch ?? fetch;
  const q = audienceQuery(search, now);
  if (q instanceof Response) return q;
  const { view, report, range, window, source } = q;

  let read: ((w: Win) => Promise<AudienceRow[]>) | null = null;
  let answered: Source = "deco-analytics";
  if (source !== "onedollar") {
    let id = input.storedRegistration;
    if (!id) {
      const reg = await readRegistration(env, input.traffic, f);
      if (reg.status === "error") return fail(502, "Failed to resolve analytics registration", "control-plane");
      if (reg.status === "registered") id = reg.id;
    }
    if (id) {
      const siteId = id;
      read = (w) => loadDecoAudience(env, input.organizationId, siteId, report, w, f);
    }
  }
  if (!read && source !== "deco-analytics") {
    let host: string | undefined;
    try {
      [host] = await siteOdHosts(env, input.traffic, now, f);
    } catch (e) {
      console.warn(JSON.stringify({ event: "monitor.audience_hosts_failed", site: input.traffic, error: e instanceof Error ? e.message : String(e) }));
      return fail(502, "Failed to read audience data", "clickhouse");
    }
    if (host) {
      answered = "onedollar";
      const key = env.ONEDOLLAR_BACKEND_API_KEY!;
      read = (w) => readOneDollar(key, host, report, w, f);
    }
  }
  if (!read) return Response.json({ available: false, reason: "no-source", source: "editor" }, { headers });

  try {
    const prev = previousWindow(window.since, window.days);
    const [rows, previous] = await Promise.all([read(window), view === "summary" ? read({ ...prev, granularity: window.granularity }).catch(() => null) : Promise.resolve(null)]);
    return Response.json(
      { available: true, source: answered, range, window: { kind: "calendar", since: window.since, until: window.until }, data: toAudienceData(view, rows, previous, answered) },
      { headers },
    );
  } catch (e) {
    console.warn(JSON.stringify({ event: "monitor.audience_failed", site: input.traffic, view, error: e instanceof Error ? e.message : String(e) }));
    return fail(502, "Failed to read audience data", answered === "onedollar" ? "onedollar" : "customer-lake");
  }
}
