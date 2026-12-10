import { describe, expect, it } from "bun:test";
import { quantile, sitePaths, toPages, toTop, topSql } from "../src/monitor-paths";

describe("monitor paths", () => {
  it("p95 interpolates inside the bucket", () => {
    expect(quantile([0.1, 1], [0, 100, 0], 2, 0.95)).toBeCloseTo(0.955);
  });
  it("groups requests by deco.page", () => {
    const rows = toPages([
      { page: "pages-pdp", bounds: [0.1, 1], buckets: ["10", "0", "0"], count: "10", max: 0.05, errors: "1" },
      { page: "route:/api/cart", bounds: [0.1, 1], buckets: [0, 30, 0], count: 30, max: 0.5, errors: 0 },
    ]);
    expect(rows.map((r) => r.page)).toEqual(["route:/api/cart", "pages-pdp"]);
    expect(rows[1]!.errorRate).toBe(0.1);
  });
  it("reads the warehouse's merged top paths, over the whole window", () => {
    const top = toTop([
      { path: "/p/2", template: "/p/:id", page: "pages-pdp", count: "1", p95w: 0, p95n: 0, errors: 0 },
      { path: "/p/1", template: "/p/:id", page: "pages-pdp", count: 4, p95w: "400", p95n: "4", errors: "2" },
    ]);
    expect(top).toEqual([
      { path: "/p/1", template: "/p/:id", page: "pages-pdp", count: 4, p95Ms: 100, errors5xx: 2 },
      { path: "/p/2", template: "/p/:id", page: "pages-pdp", count: 1, p95Ms: null, errors5xx: 0 },
    ]);
    expect(topSql).toContain("arrayJoin(JSONExtractArrayRaw(LogAttributes['deco.paths']))");
  });
  it("reads top paths from the range's start, not a 15 min cap", async () => {
    const starts: number[] = [];
    const f = (async (u: URL) => (starts.push(Number(u.searchParams.get("param_start"))), new Response(""))) as unknown as typeof fetch;
    await sitePaths({ CLICKHOUSE_ANALYTICS_ADDRESS: "https://ch.example", CLICKHOUSE_ANALYTICS_PASSWORD: "x" }, "s", "?range=7d", { fetch: f, now: 1e12 });
    expect(starts).toEqual([1e12 - 7 * 86400_000, 1e12 - 7 * 86400_000, 1e12 - 7 * 86400_000]);
  });
  it("answers empty without a collector, and scopes queries by site", async () => {
    const off = await sitePaths({}, "Site", "?range=1h");
    expect(((await off.json()) as { reason: string }).reason).toBe("collector_unconfigured");
    const calls: string[] = [];
    const f = (async (u: URL) => (calls.push(u.searchParams.get("param_slug")!), new Response(""))) as unknown as typeof fetch;
    const res = await sitePaths({ CLICKHOUSE_ANALYTICS_ADDRESS: "https://ch.example", CLICKHOUSE_ANALYTICS_PASSWORD: "x" }, "Site", "?range=1h", { fetch: f, now: 1e12 });
    expect(res.status).toBe(200);
    expect(calls).toEqual(["site", "site", "site"]);
    expect((await sitePaths({}, "s", "?range=9y")).status).toBe(400);
  });
});
