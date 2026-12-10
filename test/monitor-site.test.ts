import { describe, expect, it } from "bun:test";
import {
  decodeSiteEventsCursor,
  encodeSiteEventsCursor,
  eventsPageQuery,
  paramValue,
  parseSiteEventFilters,
  quantileOf,
  resolveSiteWindow,
  SITE_VIEWS,
  siteData,
  siteEvents,
  siteViewQuery,
  toEvent,
  toRoutes,
  toSummary,
  toTimeline,
} from "../src/monitor-site";
import { heapSql } from "../src/monitor-runtime";
import { withSource } from "../src/studio";
import { answeredBy } from "../web/editor/monitor";

const CH = { CLICKHOUSE_ANALYTICS_ADDRESS: "https://ch.example", CLICKHOUSE_ANALYTICS_PASSWORD: "x" };
const NOW = 1_700_000_000_123;

function fake(answer: (sql: string) => string = () => "") {
  const calls: Array<{ sql: string; params: Record<string, string> }> = [];
  const f = (async (u: URL, init: RequestInit) => {
    calls.push({ sql: String(init.body), params: Object.fromEntries(u.searchParams) });
    return new Response(answer(String(init.body)));
  }) as unknown as typeof fetch;
  return { f, calls };
}

describe("monitor site/data and site/events (Studio parity)", () => {
  it("scopes every view by ServiceName and deco.site, lowercased, in production", () => {
    const w = resolveSiteWindow("24h", NOW)!;
    for (const view of SITE_VIEWS) {
      const q = siteViewQuery(view, "shop", w);
      expect(q.query).toContain("ServiceName = {slug:String}");
      expect(q.query).toContain("ResourceAttributes['deco.site'] = {slug:String}");
      expect(q.query).toContain("deployment.environment.name");
      expect(q.params.slug).toBe("shop");
    }
    expect(siteViewQuery("upstreams", "s", w).params.metric).toBe("http.client.request.duration");
    expect(() => siteViewQuery("nope", "s", w)).toThrow();
  });

  it("uses Studio's windows", () => {
    const w = resolveSiteWindow("1h", NOW)!;
    expect(w.endMs % 60_000).toBe(0);
    expect(w.endMs - w.startMs).toBe(3600_000);
    expect(w.startMs - w.prevStartMs).toBe(3600_000);
    expect(resolveSiteWindow("30d", NOW)).toBeNull();
  });

  it("merges histograms with different bounds for quantiles", () => {
    expect(quantileOf([], 0.5)).toBeNull();
    expect(quantileOf([{ bounds: [1], buckets: [10, 0] }], 0.5)).toBeCloseTo(0.5);
    expect(quantileOf([{ bounds: [1], buckets: [5, 0] }, { bounds: [2], buckets: [0, 5], max: 4 }], 1)).toBe(4);
  });

  it("maps rows to Studio's summary, timeline and routes", () => {
    const w = { range: "1h" as const, startMs: 0, endMs: 120_000, prevStartMs: -120_000, stepS: 60 };
    const s = toSummary(
      [
        { current: 1, bounds: [0.1], buckets: ["4", 0], count: "4", max: 0.05, errors: 1, hits: 1, cacheable: 2 },
        { current: 0, bounds: [0.1], buckets: [2, 0], count: 2, max: 0.05, errors: 0, hits: 0, cacheable: 0 },
      ],
      w,
    );
    expect(s.current).toMatchObject({ requests: 4, errors5xx: 1, errorRate: 0.25, cacheHitRate: 0.5 });
    expect(s.previous.cacheHitRate).toBeNull();
    expect(s.perSecond).toBeCloseTo(4 / 120);
    const t = toTimeline([{ t: 60, status_class: "1xx", bounds: [], buckets: [1], count: 1, max: 0 }], w);
    expect(t.map((p) => [p.t, p.requests, p["2xx"]])).toEqual([
      [0, 0, 0],
      [60_000, 1, 1],
    ]);
    expect(toRoutes([{ route: "", bounds: [1], buckets: [1, 0], count: 1, max: 0.5, errors: 0 }])[0]).toMatchObject({ route: "unmatched", requests: 1, errorRate: 0 });
  });

  it("answers an empty request view with the probe's reason, in Studio's envelope", async () => {
    const { f, calls } = fake((sql) => (sql.includes("DISTINCT MetricName") ? `${JSON.stringify({ metric: "http.client.request.duration" })}\n` : ""));
    const res = await siteData(CH, "Shop", "?view=summary&range=7d", { now: NOW, fetch: f });
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ available: true, view: "summary", range: "7d", data: null, reason: "server_metric_missing" });
    expect(Object.keys(body.window as object)).toEqual(["startMs", "endMs", "stepS"]);
    expect(calls.every((c) => c.params.param_slug === "shop")).toBe(true);
    expect((await siteData(CH, "s", "?view=bogus", { fetch: f })).status).toBe(400);
  });

  it("tags warehouse failures as ClickHouse's", async () => {
    const f = (async () => new Response("Code: 60. Unknown table", { status: 404 })) as unknown as typeof fetch;
    const res = await siteData(CH, "s", "?view=errors&range=1h", { fetch: f });
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ source: "clickhouse", code: "collector_failed" });
  });

  it("parses Logs filters and cursors like Studio", () => {
    expect(parseSiteEventFilters({ kinds: "log,log", levels: "error", services: "a,b", q: " x " })).toEqual({ kinds: ["log"], levels: ["error"], services: ["a", "b"], q: "x" });
    expect(() => parseSiteEventFilters({ levels: "fatal" })).toThrow();
    const c = { t: "1700000000000000000", id: "lABC" };
    expect(decodeSiteEventsCursor(encodeSiteEventsCursor(c))).toEqual(c);
    expect(() => decodeSiteEventsCursor("garbage")).toThrow();
    const q = eventsPageQuery("s", resolveSiteWindow("1h", NOW)!, parseSiteEventFilters({ levels: "error" }), c);
    expect(q.query).toContain("(ts, id) < ({cursor_t:Int64}, {cursor_id:String})");
    expect(q.query.match(/ServiceName = \{slug:String\}/g)).toHaveLength(2);
  });

  it("escapes array parameters", () => {
    expect(paramValue(["a", "b'c\\"])).toBe("['a','b\\'c\\\\']");
    expect(paramValue(3)).toBe(3);
  });

  it("maps a Logs page: ISO timestamps, histogram over the window, counts on the first page", async () => {
    const row = { kind: "log", ts: "1700000000123456789", id: "l1", level: "error", service: "s", message: "boom", duration_ms: null, trace_id: "", span_id: "", attributes: null };
    expect(toEvent(row as never)).toMatchObject({ timestamp: "2023-11-14T22:13:20.123Z", traceId: null, attributes: {} });
    const { f, calls } = fake((sql) => (sql.includes("GROUP BY t, level") ? `${JSON.stringify({ t: 0, level: "error", count: "2" })}\n` : sql.includes("AS name") ? `${JSON.stringify({ name: "s", count: 2 })}\n` : `${JSON.stringify(row)}\n`));
    const res = await siteEvents(CH, "s", "?range=1h&levels=error&services=s", { now: NOW, fetch: f });
    const body = (await res.json()) as { total: number; histogram: unknown[]; facets: { services: unknown[] }; events: unknown[]; nextCursor: null };
    expect(calls).toHaveLength(3);
    expect(calls[0]!.params.param_levels).toBe("['error']");
    expect(body.histogram).toHaveLength(60);
    expect(body.facets.services).toEqual([{ name: "s", count: 2 }]);
    expect(body.events).toHaveLength(1);
    expect(body.nextCursor).toBeNull();
    expect((await siteEvents(CH, "s", "?cursor=x", { fetch: f })).status).toBe(400);
  });
});

describe("error attribution", () => {
  it("tags Studio's failures and names the source in the UI", async () => {
    const r = await withSource(Response.json({ error: "x" }, { status: 502 }), "studio");
    expect(await r.json()).toEqual({ error: "x", source: "studio" });
    const t = await withSource(new Response("bad gateway", { status: 502 }), "studio");
    expect(await t.json()).toEqual({ error: "bad gateway", source: "studio" });
    expect(answeredBy("clickhouse")).toBe("ClickHouse");
    expect(answeredBy(undefined)).toBe("Studio");
  });

  it("runtime heap SQL does not alias an aggregate over its own input column (ILLEGAL_AGGREGATION)", () => {
    expect(heapSql.split("FROM (")[0]).not.toMatch(/ AS (used|lim)\b/);
    expect(heapSql).toContain("AS used_bytes");
  });
});
