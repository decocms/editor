// The performance loop's read (scripts/rum-loop.ts): the all-builds and builds queries on the real migration, and the
// verdict rules (minimum sample, p95 only with enough rows, error rate).
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { RUM_BUILDS_SQL, RUM_QUANTILES_SQL, rumQuantilesSql, type RumBuildRow, type RumQuantileRow } from "../src/rum";
import { judgeFlow, judgeLatestDeploy, LOOP_MIN_OK, type Side } from "../scripts/rum-loop";

function db() {
  const d = new Database(":memory:");
  d.exec(readFileSync(new URL("../migrations/0001_rum_editor_flow.sql", import.meta.url), "utf8"));
  const ins = d.query("INSERT INTO rum_editor_flow (ts, sid, org, site, build, flow, outcome, duration_ms, props) VALUES (?, 's', 'o', 'demo-storefront', ?, ?, ?, ?, '{}')");
  return { d, add: (ts: number, build: string, flow: string, outcome: string, ms: number) => ins.run(ts, build, flow, outcome, ms) };
}

const side = (over: Partial<Side>): Side => ({ build: "b", total: 200, not_ok: 0, ok: 200, p50: 1000, p95: 2000, ...over });

describe("rum loop queries", () => {
  test("the default SQL is unchanged by build; allBuilds folds builds into one row per flow", () => {
    const { d, add } = db();
    for (let i = 1; i <= 10; i++) add(1000 + i, "aaa", "save", "ok", i * 100);
    for (let i = 1; i <= 10; i++) add(2000 + i, "bbb", "save", "ok", i * 10);
    add(2100, "bbb", "save", "error", 5);
    const byBuild = d.query(RUM_QUANTILES_SQL).all(0, 10_000) as RumQuantileRow[];
    expect(byBuild.map((r) => [r.build, r.total, r.ok])).toEqual([["aaa", 10, 10], ["bbb", 11, 10]]);
    expect(rumQuantilesSql(false)).toBe(RUM_QUANTILES_SQL);
    const all = d.query(rumQuantilesSql(true)).all(0, 10_000) as RumQuantileRow[];
    expect(all).toEqual([{ flow: "save", build: "*", total: 21, not_ok: 1, ok: 20, p50: 100, p95: 900 }]);
    expect(d.query(rumQuantilesSql(true)).all(1500, 10_000)).toEqual([{ flow: "save", build: "*", total: 11, not_ok: 1, ok: 10, p50: 50, p95: 100 }]);
  });

  test("builds come oldest first by their first row", () => {
    const { d, add } = db();
    add(5000, "new", "save", "ok", 1);
    add(1000, "old", "save", "ok", 1);
    add(9000, "old", "save", "ok", 1);
    const rows = d.query(RUM_BUILDS_SQL).all(0, 10_000) as RumBuildRow[];
    expect(rows).toEqual([
      { build: "old", first_ts: 1000, last_ts: 9000, total: 2 },
      { build: "new", first_ts: 5000, last_ts: 5000, total: 1 },
    ]);
  });
});

describe("judgeFlow", () => {
  test("a side under the minimum is not enough data, never a guess", () => {
    expect(judgeFlow("save", side({ ok: LOOP_MIN_OK - 1 }), side({ p50: 10 })).verdict).toBe("not_enough_data");
    expect(judgeFlow("save", null, side({})).verdict).toBe("not_enough_data");
  });

  test("p50 down 10% or more is better; up 10% or more is worse; less is stable", () => {
    expect(judgeFlow("f", side({}), side({ p50: 900 })).verdict).toBe("better");
    expect(judgeFlow("f", side({}), side({ p50: 1100 })).verdict).toBe("worse");
    expect(judgeFlow("f", side({}), side({ p50: 950 })).verdict).toBe("stable");
  });

  test("p95 counts only with enough rows on each side", () => {
    expect(judgeFlow("f", side({}), side({ p95: 3000 })).verdict).toBe("worse");
    const few = judgeFlow("f", side({ ok: 50, total: 50 }), side({ ok: 50, total: 50, p95: 3000 }));
    expect(few.verdict).toBe("stable");
    expect(few.why).toContain("p95 not judged");
  });

  test("a rise of 5 points in not-ok rows is worse, even with faster ok rows", () => {
    expect(judgeFlow("f", side({ total: 200, not_ok: 0 }), side({ total: 220, not_ok: 20, p50: 500 })).verdict).toBe("worse");
  });
});

test("judgeLatestDeploy compares the newest build with the one before it", () => {
  const builds: RumBuildRow[] = [
    { build: "old", first_ts: 1, last_ts: 9, total: 400 },
    { build: "new", first_ts: 5, last_ts: 9, total: 400 },
  ];
  const row = (build: string, p50: number): RumQuantileRow => ({ flow: "content_change", build, total: 200, not_ok: 0, ok: 200, p50, p95: p50 * 2 });
  const j = judgeLatestDeploy(builds, [row("old", 2000), row("new", 1200)]);
  expect([j.before, j.after]).toEqual(["old", "new"]);
  expect(j.flows.map((f) => f.verdict)).toEqual(["better"]);
  expect(judgeLatestDeploy(builds.slice(1), [row("new", 1200)]).flows[0]?.verdict).toBe("not_enough_data");
});
