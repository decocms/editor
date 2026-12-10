import { describe, expect, it } from "bun:test";
import { routeEventsSql, siteErrorKinds, sitePages, siteRouteEvents, toErrorGroups, toErrorKinds, toPageStats, windowOf } from "../src/monitor-pages";
import { withErrorKinds } from "../web/editor/monitor";

const CH = { CLICKHOUSE_ANALYTICS_ADDRESS: "https://ch.example", CLICKHOUSE_ANALYTICS_PASSWORD: "x" };

describe("monitor pages", () => {
  it("uses Studio's windows: the end rounded up to the bucket", () => {
    const w = windowOf("24h", 1_000_000_000_123)!;
    expect(w.stepS).toBe(900);
    expect(w.endMs % 900_000).toBe(0);
    expect(w.endMs - w.startMs).toBe(86400_000);
    expect(windowOf("30d", 0)).toBeNull();
  });

  it("sums a route over bucket-bound groups, with cache hit rate and a full series", () => {
    const w = { startMs: 0, endMs: 3 * 60_000, stepS: 60 };
    const rows = toPageStats(
      [
        { route: "/p/:id", page: "pages-pdp", bounds: [0.1, 1], buckets: [0, 10, 0], count: 10, max: 0.5, e5: 1, e4: 2, hits: 3, cacheable: 4 },
        { route: "/p/:id", page: "", bounds: [0.5], buckets: [5, 0], count: "5", max: 0.2, e5: 0, e4: 0, hits: 1, cacheable: 4 },
        { route: "/api", page: "", bounds: [0.1], buckets: [1, 0], count: 1, max: 0.05, e5: 0, e4: 0, hits: 0, cacheable: 0 },
      ],
      [
        { route: "/p/:id", t: 60, count: 7, e5: 1 },
        { route: "/p/:id", t: 999_999, count: 1, e5: 0 },
      ],
      w,
    );
    expect(rows.map((r) => r.route)).toEqual(["/p/:id", "/api"]);
    const pdp = rows[0]!;
    expect(pdp).toMatchObject({ page: "pages-pdp", requests: 15, errors5xx: 1, errors4xx: 2, cacheHitRate: 0.5 });
    expect(pdp.errorRate).toBeCloseTo(1 / 15);
    expect(pdp.p95Ms).toBeGreaterThan(100);
    expect(pdp.series.map((p) => p.requests)).toEqual([0, 7, 0]);
    expect(rows[1]!.cacheHitRate).toBeNull();
    expect(rows[1]!.series).toHaveLength(3);
  });

  it("splits error logs by kind and groups by message and route", () => {
    expect(toErrorKinds([{ t: 60, kind: "loader", n: "2" }, { t: 60, kind: "section", n: 1 }, { t: 0, kind: "weird", n: 4 }])).toEqual([
      { t: 0, section: 0, loader: 0, other: 4 },
      { t: 60_000, section: 1, loader: 2, other: 0 },
    ]);
    const g = toErrorGroups([{ message: "boom", route: "/s", t: 120, n: 3 }], { startMs: 0, endMs: 180_000, stepS: 60 });
    expect(g).toEqual([{ message: "boom", route: "/s", series: [0, 0, 3] }]);
  });

  it("adds loader and section counts to the timeline's buckets", () => {
    const pts = [0, 60_000].map((t) => ({ t, requests: 1, "2xx": 1, "3xx": 0, "4xx": 0, "5xx": 0, p95Ms: null }));
    const out = withErrorKinds(pts, [{ t: 61_000, section: 2, loader: 1, other: 0 }]);
    expect(out.map((p) => [p.loader, p.section])).toEqual([
      [0, 0],
      [1, 2],
    ]);
  });

  it("scopes every read by site and range, and filters a route's logs on http.route", async () => {
    const calls: Array<Record<string, string>> = [];
    const f = (async (u: URL) => (calls.push(Object.fromEntries(u.searchParams)), new Response(""))) as unknown as typeof fetch;
    expect((await sitePages(CH, "Site", "?range=1h", { fetch: f, now: 1e12 })).status).toBe(200);
    expect((await siteErrorKinds(CH, "Site", "?range=7d", { fetch: f, now: 1e12 })).status).toBe(200);
    const ev = await siteRouteEvents(CH, "Site", "?range=24h&route=/p/:id&levels=error,bogus", { fetch: f, now: 1e12 });
    expect(ev.status).toBe(200);
    expect(calls.every((c) => c.param_slug === "site")).toBe(true);
    expect(calls.at(-1)).toMatchObject({ param_route: "/p/:id", param_levels: "['error']" });
    expect(routeEventsSql).toContain("LogAttributes['http.route'] = {route:String}");
    expect((await siteRouteEvents(CH, "s", "?range=24h", { fetch: f })).status).toBe(400);
    expect((await siteRouteEvents(CH, "s", "?route=/x&cursor=abc", { fetch: f })).status).toBe(400);
    expect(((await (await sitePages({}, "s", "?range=1h")).json()) as { reason: string }).reason).toBe("collector_unconfigured");
    const bad = (async () => new Response("boom", { status: 500 })) as unknown as typeof fetch;
    expect((await sitePages(CH, "s", "?range=24h", { fetch: bad })).status).toBe(502);
  });
});
