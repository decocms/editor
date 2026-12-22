// The loop's read of the editor's RUM (src/rum.ts): p50 / p95 of each flow by editor build over a window, from D1.
//   bun scripts/rum-report.ts [--days 7] [--remote] [--json]
// Without --remote it reads the local D1 of `wrangler dev` (.wrangler/state). --remote reads the production database:
// read-only, but it needs the database to exist (docs/workflow.md, "RUM").
import { RUM_QUANTILES_SQL, type RumQuantileRow } from "../src/rum";

const args = process.argv.slice(2);
const days = Number(args.includes("--days") ? args[args.indexOf("--days") + 1] : 7);
if (!Number.isFinite(days) || days <= 0 || days > 30) throw new Error("--days must be 1 to 30");
const to = Date.now();
const from = to - days * 86_400_000;
// wrangler d1 execute --command takes no bound parameters: the two numbers go in as literals.
const sql = RUM_QUANTILES_SQL.replace("?1", String(Math.floor(from))).replace("?2", String(Math.floor(to))).replace(/\s+/g, " ");
const run = Bun.spawnSync(["bunx", "wrangler", "d1", "execute", "editor-rum", args.includes("--remote") ? "--remote" : "--local", "--json", "--command", sql], {
  cwd: new URL("..", import.meta.url).pathname,
  stderr: "pipe",
});
if (run.exitCode !== 0) throw new Error(`wrangler d1 execute failed: ${run.stderr.toString().slice(0, 500)}`);
const rows = (JSON.parse(run.stdout.toString()) as Array<{ results: RumQuantileRow[] }>)[0]?.results ?? [];
if (args.includes("--json")) console.log(JSON.stringify(rows, null, 2));
else {
  console.log(`editor RUM, last ${days} day(s): p50 / p95 of ok flows, ms`);
  console.log(["flow", "build", "total", "not ok", "ok", "p50", "p95"].join("\t"));
  for (const r of rows) console.log([r.flow, r.build, r.total, r.not_ok, r.ok, r.p50 ?? "-", r.p95 ?? "-"].join("\t"));
}
