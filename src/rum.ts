// The editor's RUM on the Worker (src/rum-schema.ts has the wire format, web/editor/rum.ts the page's side): POST /rum
// writes one D1 row per flow (`rum_editor_flow`, migrations/0001_rum_editor_flow.sql). As deco.chat's RUM
// (decocms/chat, src/rum.ts): the body is checked and bounded, a client over its rate is refused with 429, the write
// runs after the answer (waitUntil) and never throws, and old rows are pruned. Unlike deco.chat it keeps one row per
// flow (not an hourly histogram): the flows are few, and the loop wants their quantiles by editor build.
// No person is stored: the page session is a random id, the site is its org and site slugs, and the props are short
// identifiers and numbers only (rumEvent).
import { RUM_BODY_MAX, RUM_KEEP_DAYS, RumReport, rumEvent, type RumEvent } from "./rum-schema";

type Db = Pick<D1Database, "prepare" | "batch">;
export type RumEnv = { RUM?: Db };

const DAY = 86_400_000;
/** Reports one client address may send per minute, per Worker isolate (no Rate Limiting binding: best effort). */
export const RUM_REPORTS_PER_MINUTE = 30;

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

/** Rows older than RUM_KEEP_DAYS go. Not on a cron yet (that is a wrangler change): run it from the loop. */
export async function pruneRum(db: Db, now = Date.now()) {
  await db.prepare("DELETE FROM rum_editor_flow WHERE ts < ?").bind(now - RUM_KEEP_DAYS * DAY).run();
}

/** The loop's read: per flow and editor build over [from, to): all rows, the ones not `ok`, and p50 / p95 of the `ok`
 *  ones (nearest rank). Also in scripts/rum-report.ts. */
export const RUM_QUANTILES_SQL = `WITH w AS (
  SELECT build, flow, outcome, duration_ms FROM rum_editor_flow WHERE ts >= ?1 AND ts < ?2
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

export type RumQuantileRow = { flow: string; build: string; total: number; not_ok: number; ok: number; p50: number | null; p95: number | null };

export async function rumQuantiles(db: Db, from: number, to: number): Promise<RumQuantileRow[]> {
  return (await db.prepare(RUM_QUANTILES_SQL).bind(from, to).all<RumQuantileRow>()).results;
}

/** Per client address, the reports of the current minute. Only in this isolate's memory; the address is never stored. */
const recent = new Map<string, { n: number; until: number }>();
export function underRate(key: string, now = Date.now(), limit = RUM_REPORTS_PER_MINUTE): boolean {
  const r = recent.get(key);
  if (!r || r.until <= now) {
    if (recent.size > 10_000) recent.clear();
    recent.set(key, { n: 1, until: now + 60_000 });
    return true;
  }
  r.n++;
  return r.n <= limit;
}

/**
 * POST /rum. JSON or text/plain (the beacon: a JSON Blob type is not CORS-safelisted). Only from this Worker's own
 * origin (the standalone app and the MCP app page at /app). 204 when read (also with no valid event, or no D1 in a
 * Preview), 400 for a body that is not a report, 403 from another origin, 413 too large, 429 over the rate.
 */
export async function handleRum(request: Request, env: RumEnv, ctx: Pick<ExecutionContext, "waitUntil">, now = Date.now()): Promise<Response> {
  const url = new URL(request.url);
  if (request.headers.get("origin") !== url.origin) return new Response(null, { status: 403 });
  if (Number(request.headers.get("content-length") ?? 0) > RUM_BODY_MAX) return new Response(null, { status: 413 });
  if (!underRate(request.headers.get("cf-connecting-ip") ?? "local", now)) return new Response(null, { status: 429 });
  let text: string;
  try {
    text = await request.text();
  } catch {
    return new Response(null, { status: 400 });
  }
  if (text.length > RUM_BODY_MAX) return new Response(null, { status: 413 });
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
