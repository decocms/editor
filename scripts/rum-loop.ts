// One round's read of the editor's RUM for the performance loop (docs/perf-loop.md). Read only.
//   bun scripts/rum-loop.ts [--remote] [--json] [--min 30]
// It prints, per flow, p50 / p95 / count over the last 1 h, 24 h and 7 d (all builds), the builds of the last 7 d,
// and a verdict for each flow: the newest build against the build before it. A side with fewer `ok` rows than --min
// gets "not_enough_data", never a guess. Without --remote it reads the local D1 of `wrangler dev`.
import { RUM_BUILDS_SQL, rumQuantilesSql, type RumBuildRow, type RumQuantileRow } from "../src/rum";

const HOUR = 3_600_000;
export const LOOP_WINDOWS = { "1h": HOUR, "24h": 24 * HOUR, "7d": 7 * 24 * HOUR } as const;
/** The fewest `ok` rows on each side before a p50 is judged. */
export const LOOP_MIN_OK = 30;
/** The fewest `ok` rows on each side before a p95 is judged: under 100 rows, a p95 rests on fewer than 5 rows. */
export const LOOP_MIN_OK_P95 = 100;
/** A change in p50 or p95 smaller than this share is "stable". */
export const LOOP_CHANGE = 0.1;
/** A rise in the share of rows that are not `ok` (error, timeout…) at least this large is "worse". */
export const LOOP_ERROR_RISE = 0.05;

export type Side = { build: string; total: number; not_ok: number; ok: number; p50: number | null; p95: number | null };
export type Verdict = "better" | "worse" | "stable" | "not_enough_data";
export type FlowJudgment = { flow: string; before: Side | null; after: Side | null; verdict: Verdict; why: string };

const pct = (a: number, b: number) => (b - a) / a;
const fmt = (x: number) => `${x > 0 ? "+" : ""}${Math.round(x * 100)}%`;

/** The verdict for one flow, `before` = the older build, `after` = the newer one. */
export function judgeFlow(flow: string, before: Side | null, after: Side | null, min = LOOP_MIN_OK, minP95 = Math.max(min, LOOP_MIN_OK_P95)): FlowJudgment {
  const base = { flow, before, after };
  if (!before || !after || before.ok < min || after.ok < min || before.p50 === null || after.p50 === null)
    return { ...base, verdict: "not_enough_data", why: `ok rows ${before?.ok ?? 0} → ${after?.ok ?? 0}, need ${min} on each side` };
  const why: string[] = [];
  const d50 = before.p50 > 0 ? pct(before.p50, after.p50) : 0;
  why.push(`p50 ${before.p50} → ${after.p50} ms (${fmt(d50)})`);
  let d95: number | null = null;
  if (before.ok >= minP95 && after.ok >= minP95 && before.p95 !== null && after.p95 !== null && before.p95 > 0) {
    d95 = pct(before.p95, after.p95);
    why.push(`p95 ${before.p95} → ${after.p95} ms (${fmt(d95)})`);
  } else why.push(`p95 not judged (ok rows under ${minP95})`);
  const errBefore = before.total ? before.not_ok / before.total : 0;
  const errAfter = after.total ? after.not_ok / after.total : 0;
  why.push(`not ok ${before.not_ok}/${before.total} → ${after.not_ok}/${after.total}`);
  why.push(`n ok ${before.ok} → ${after.ok}`);
  const worse = d50 >= LOOP_CHANGE || (d95 !== null && d95 >= LOOP_CHANGE) || errAfter - errBefore >= LOOP_ERROR_RISE;
  const better = d50 <= -LOOP_CHANGE || (d95 !== null && d95 <= -LOOP_CHANGE);
  return { ...base, verdict: worse ? "worse" : better ? "better" : "stable", why: why.join("; ") };
}

/** The newest build and the one before it (by first row), and the verdict of each flow between them. */
export function judgeLatestDeploy(builds: RumBuildRow[], byBuild: RumQuantileRow[], min = LOOP_MIN_OK) {
  const after = builds.at(-1)?.build ?? null;
  const before = builds.at(-2)?.build ?? null;
  const side = (b: string | null, flow: string): Side | null => {
    const r = b === null ? undefined : byBuild.find((x) => x.build === b && x.flow === flow);
    return r ? { build: r.build, total: r.total, not_ok: r.not_ok, ok: r.ok, p50: r.p50, p95: r.p95 } : null;
  };
  const flows = [...new Set(byBuild.map((r) => r.flow))].sort();
  return { before, after, flows: flows.map((f) => judgeFlow(f, side(before, f), side(after, f), min)) };
}

/** One SELECT on D1 through wrangler (read only). `wrangler d1 execute --command` takes no bound parameters, so the
 *  two times go in as literals. */
function d1<T>(sql: string, from: number, to: number, remote: boolean): T[] {
  const text = sql.replace("?1", String(Math.floor(from))).replace("?2", String(Math.floor(to))).replace(/\s+/g, " ");
  const run = Bun.spawnSync(["bunx", "wrangler", "d1", "execute", "editor-rum", remote ? "--remote" : "--local", "--json", "--command", text], {
    cwd: new URL("..", import.meta.url).pathname,
    stderr: "pipe",
  });
  if (run.exitCode !== 0) throw new Error(`wrangler d1 execute failed: ${run.stderr.toString().slice(0, 500)}`);
  return (JSON.parse(run.stdout.toString()) as Array<{ results: T[] }>)[0]?.results ?? [];
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const remote = args.includes("--remote");
  const min = Number(args.includes("--min") ? args[args.indexOf("--min") + 1] : LOOP_MIN_OK);
  if (!Number.isInteger(min) || min < 1) throw new Error("--min must be a positive integer");
  const now = Date.now();
  const windows = Object.fromEntries(
    Object.entries(LOOP_WINDOWS).map(([k, span]) => [k, d1<RumQuantileRow>(rumQuantilesSql(true), now - span, now, remote)]),
  );
  const week = now - LOOP_WINDOWS["7d"];
  const builds = d1<RumBuildRow>(RUM_BUILDS_SQL, week, now, remote);
  const deploy = judgeLatestDeploy(builds, d1<RumQuantileRow>(rumQuantilesSql(), week, now, remote), min);
  const out = { at: new Date(now).toISOString(), remote, min, windows, builds, deploy };
  if (args.includes("--json")) console.log(JSON.stringify(out, null, 2));
  else {
    console.log(`editor RUM at ${out.at} (${remote ? "production" : "local"}), ok flows, ms`);
    for (const [k, rows] of Object.entries(windows)) {
      console.log(`\n${k}: flow\ttotal\tnot ok\tok\tp50\tp95`);
      if (!rows.length) console.log("  (no rows)");
      for (const r of rows) console.log(`  ${[r.flow, r.total, r.not_ok, r.ok, r.p50 ?? "-", r.p95 ?? "-"].join("\t")}`);
    }
    console.log("\nbuilds, 7d (oldest first): build\tfirst\tlast\trows");
    for (const b of builds) console.log(`  ${[b.build, new Date(b.first_ts).toISOString(), new Date(b.last_ts).toISOString(), b.total].join("\t")}`);
    console.log(`\nnewest build ${deploy.after ?? "-"} against ${deploy.before ?? "-"} (min ${min} ok rows each side):`);
    if (!deploy.flows.length) console.log("  not enough data: no rows");
    for (const j of deploy.flows) console.log(`  ${j.flow}: ${j.verdict} (${j.why})`);
  }
}
