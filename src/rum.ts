// The editor's RUM on the Worker (src/rum-schema.ts has the wire format, web/editor/rum.ts the page's side): POST /rum
// writes one D1 row per flow (`rum_editor_flow`, migrations/0001_rum_editor_flow.sql). As deco.chat's RUM
// (decocms/chat, src/rum.ts): the body is checked and bounded, a client over its rate is refused with 429, the write
// runs after the answer (waitUntil) and never throws, and a daily cron prunes old rows. Unlike deco.chat it keeps one row per
// flow (not an hourly histogram): the flows are few, and the loop wants their quantiles by editor build.
// No email or user id is stored. A row does hold the org and site slugs of the open site, a random page session id
// (made at page load, kept nowhere in the browser), and props of short identifiers and numbers only (rumEvent).
import { RUM_BODY_MAX, RUM_KEEP_DAYS, RumReport, rumEvent, type RumEvent } from "./rum-schema";

type Db = Pick<D1Database, "prepare" | "batch">;
export type RumEnv = { RUM?: Db; RUM_LIMIT?: Pick<RateLimit, "limit"> };

const DAY = 86_400_000;
/** Reports one client address may send per minute: the Rate Limiting binding RUM_LIMIT (wrangler.jsonc, the same
 *  number), or this isolate's memory where the binding is absent (local tests, Previews). */
export const RUM_REPORTS_PER_MINUTE = 10;

const INSERT =
  "INSERT INTO rum_editor_flow (ts, sid, org, site, build, flow, outcome, duration_ms, props) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)";

/** The rows of one report, already checked. */
export function rumRows(report: RumReport, now: number) {
  return report.events.flatMap((raw) => {
    const e = rumEvent(raw);
    return e ? [rowOf(report, e, now)] : [];
  });
}
const rowOf = (r: RumReport, e: RumEvent, now: number) => ({
  ts: now - Math.round(e.ago_ms ?? 0),
  sid: r.sid,
  org: r.org,
  site: r.site,
  build: r.build,
  flow: e.flow,
  outcome: e.outcome,
  duration_ms: e.duration_ms,
  props: JSON.stringify(e.props),
});
export type RumRow = ReturnType<typeof rowOf>;

/** Writes the rows in one batch. Never throws: the numbers are best effort. */
export async function recordRum(db: Db, rows: RumRow[]) {
  if (!rows.length) return;
  try {
    await db.batch(rows.map((x) => db.prepare(INSERT).bind(x.ts, x.sid, x.org, x.site, x.build, x.flow, x.outcome, x.duration_ms, x.props)));
  } catch (error) {
    console.error("rum insert failed", { error: String(error) });
  }
}

/** Rows one prune DELETE removes, and the most DELETEs of one run: a large backlog goes over several days' runs
 *  instead of one long query (D1 limits the time of one query). */
export const RUM_PRUNE_BATCH = 5_000;
export const RUM_PRUNE_MAX_BATCHES = 40;

/**
 * Deletes rows older than RUM_KEEP_DAYS (a row at the exact limit stays), RUM_PRUNE_BATCH at a time, at most
 * RUM_PRUNE_MAX_BATCHES per call. Called by the daily cron (src/index.ts `scheduled`). Returns the rows deleted. A
 * failed DELETE throws, so the cron run shows as failed.
 */
export async function pruneRum(db: Pick<D1Database, "prepare">, now = Date.now(), opts: { batch?: number; maxBatches?: number } = {}) {
  const batch = opts.batch ?? RUM_PRUNE_BATCH;
  const cutoff = now - RUM_KEEP_DAYS * DAY;
  const del = db.prepare("DELETE FROM rum_editor_flow WHERE id IN (SELECT id FROM rum_editor_flow WHERE ts < ? ORDER BY ts LIMIT ?)");
  let deleted = 0;
  for (let i = 0; i < (opts.maxBatches ?? RUM_PRUNE_MAX_BATCHES); i++) {
    const r = await del.bind(cutoff, batch).run();
    const n = r.meta?.changes ?? 0;
    deleted += n;
    if (n < batch) break;
  }
  return deleted;
}

/** The daily cron: no-op without the database (Previews). */
export async function scheduledRum(env: RumEnv & { RUM?: Pick<D1Database, "prepare" | "batch"> }, now = Date.now()) {
  if (!env.RUM) return 0;
  return pruneRum(env.RUM, now);
}

/** The loop's read: per flow and editor build over [from, to): all rows, the ones not `ok`, and p50 / p95 of the `ok`
 *  ones (nearest rank). With `allBuilds`, one row per flow, its build `*`. Used by scripts/rum-report.ts and
 *  scripts/rum-loop.ts. */
export const rumQuantilesSql = (allBuilds = false) => `WITH w AS (
  SELECT ${allBuilds ? "'*' AS build" : "build"}, flow, outcome, duration_ms FROM rum_editor_flow WHERE ts >= ?1 AND ts < ?2
), ok AS (
  SELECT build, flow, duration_ms,
    ROW_NUMBER() OVER (PARTITION BY build, flow ORDER BY duration_ms) AS rn,
    COUNT(*) OVER (PARTITION BY build, flow) AS n
  FROM w WHERE outcome = 'ok'
), q AS (
  SELECT build, flow, MAX(n) AS ok,
    MIN(CASE WHEN rn * 100 >= n * 50 THEN duration_ms END) AS p50,
    MIN(CASE WHEN rn * 100 >= n * 95 THEN duration_ms END) AS p95
  FROM ok GROUP BY build, flow
), t AS (
  SELECT build, flow, COUNT(*) AS total, SUM(outcome <> 'ok') AS not_ok FROM w GROUP BY build, flow
)
SELECT t.flow, t.build, t.total, t.not_ok, COALESCE(q.ok, 0) AS ok, q.p50, q.p95
FROM t LEFT JOIN q ON q.build = t.build AND q.flow = t.flow
ORDER BY t.flow, t.build`;
export const RUM_QUANTILES_SQL = rumQuantilesSql();

/** The builds seen over [from, to), oldest first by their first row: a build id is the deploy's short git SHA
 *  (scripts/build.ts), so a new build here is a deploy that reached people. An old tab keeps its old build. */
export const RUM_BUILDS_SQL = `SELECT build, MIN(ts) AS first_ts, MAX(ts) AS last_ts, COUNT(*) AS total
FROM rum_editor_flow WHERE ts >= ?1 AND ts < ?2 GROUP BY build ORDER BY first_ts`;
export type RumBuildRow = { build: string; first_ts: number; last_ts: number; total: number };

export type RumQuantileRow = { flow: string; build: string; total: number; not_ok: number; ok: number; p50: number | null; p95: number | null };

export async function rumQuantiles(db: Db, from: number, to: number): Promise<RumQuantileRow[]> {
  return (await db.prepare(RUM_QUANTILES_SQL).bind(from, to).all<RumQuantileRow>()).results;
}

/** Per client address, the reports of the current minute. Only in this isolate's memory; the address is never stored. */
const recent = new Map<string, { n: number; until: number }>();
export function underMemoryRate(key: string, now = Date.now(), limit = RUM_REPORTS_PER_MINUTE): boolean {
  const r = recent.get(key);
  if (!r || r.until <= now) {
    if (recent.size > 10_000) recent.clear();
    recent.set(key, { n: 1, until: now + 60_000 });
    return true;
  }
  r.n++;
  return r.n <= limit;
}

/** Under the client address's rate: the Rate Limiting binding when there is one (a failure of it lets the report
 *  through), else this isolate's memory. */
export async function underRate(env: RumEnv, key: string, now = Date.now()): Promise<boolean> {
  if (!env.RUM_LIMIT) return underMemoryRate(key, now);
  try {
    return (await env.RUM_LIMIT.limit({ key: `rum:${key}` })).success;
  } catch {
    return underMemoryRate(key, now);
  }
}

/** The body as text, at most `max` bytes (UTF-8, not characters): null past it. A Content-Length over `max` refuses
 *  it before any read; without one the stream is read up to `max` and then cancelled. */
export async function readCapped(request: Request, max = RUM_BODY_MAX): Promise<string | null> {
  const length = request.headers.get("content-length");
  if (length !== null && Number(length) > max) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

/**
 * POST /rum. JSON or text/plain (the beacon: a JSON Blob type is not CORS-safelisted). Only from this Worker's own
 * origin (the standalone app and the MCP app page at /app); a client outside a browser can forge Origin, so the rate
 * limit is what bounds it. 204 when read (also with no valid event, or no D1 in a Preview), 400 for a body that is not
 * a report, 403 from another origin, 413 over RUM_BODY_MAX bytes, 429 over the rate.
 */
export async function handleRum(request: Request, env: RumEnv, ctx: Pick<ExecutionContext, "waitUntil">, now = Date.now()): Promise<Response> {
  const url = new URL(request.url);
  if (request.headers.get("origin") !== url.origin) return new Response(null, { status: 403 });
  if (Number(request.headers.get("content-length") ?? 0) > RUM_BODY_MAX) return new Response(null, { status: 413 });
  if (!(await underRate(env, request.headers.get("cf-connecting-ip") ?? "local", now))) return new Response(null, { status: 429 });
  let text: string | null;
  try {
    text = await readCapped(request);
  } catch {
    return new Response(null, { status: 400 });
  }
  if (text === null) return new Response(null, { status: 413 });
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return new Response(null, { status: 400 });
  }
  const report = RumReport.safeParse(raw);
  if (!report.success) return new Response(null, { status: 400 });
  const rows = rumRows(report.data, now);
  if (env.RUM && rows.length) ctx.waitUntil(recordRum(env.RUM, rows));
  return new Response(null, { status: 204 });
}
