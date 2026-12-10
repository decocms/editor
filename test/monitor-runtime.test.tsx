import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { heapSql, INSTANCES_NOW_MS, loopSql, siteRuntime, summarize, toHeap, toInstances, toLoop } from "../src/monitor-runtime";
import { RUNTIME, RuntimeSkeleton } from "../web/editor/monitor";
import { fmtBytes, hasRuntimeData, runtimeHints } from "../web/editor/runtime-health";

const CH = { CLICKHOUSE_ANALYTICS_ADDRESS: "https://ch.example", CLICKHOUSE_ANALYTICS_PASSWORD: "x" };

describe("monitor runtime: queries", () => {
  it("reads only the gauge table, scoped to the site, bounded and bucketed", () => {
    for (const sql of [loopSql, heapSql]) {
      expect(sql).toContain("default.otel_metrics_gauge");
      expect(sql).toContain("ServiceName = {slug:String}");
      expect(sql).toContain("ResourceAttributes['deco.site'] = {slug:String}");
      expect(sql).toContain("fromUnixTimestamp64Milli({start:Int64})");
      expect(sql).toContain("INTERVAL {step:UInt32} SECOND");
      expect(sql).toMatch(/LIMIT 500$/);
    }
    expect(loopSql).toContain("'nodejs.eventloop.delay.p99'");
    expect(loopSql).toContain("'nodejs.eventloop.utilization'");
    // Heap: summed over spaces per process and minute, then the worst process.
    expect(heapSql).toContain("Attributes['service.instance.id'] AS inst");
    expect(heapSql).toContain("GROUP BY b, m, inst");
    expect(heapSql).toContain("max(used / lim) AS ratio");
  });

  it("sends the range's window and step, lowercases the site, and answers the shaped data", async () => {
    const calls: Array<Record<string, string>> = [];
    const f = (async (u: URL, init: RequestInit) => {
      calls.push(Object.fromEntries(u.searchParams));
      const body = String(init.body);
      if (body.includes("uniqExact") && !body.includes("GROUP BY")) return new Response(`${JSON.stringify({ n: "2" })}\n`);
      if (body.includes("uniqExact")) return new Response(`${JSON.stringify({ t: 1000, n: 2 })}\n${JSON.stringify({ t: 2000, n: "3" })}\n`);
      if (body.includes("nodejs.eventloop")) return new Response(`${JSON.stringify({ t: 1000, p99: 0.02, max: 1.2, elu: 0.5 })}\n${JSON.stringify({ t: 2000, p99: null, max: null, elu: null })}\n`);
      return new Response(`${JSON.stringify({ t: 1000, ratio: 0.9, used_bytes: 900, limit_bytes: 1000 })}\n`);
    }) as unknown as typeof fetch;
    const now = 1e12;
    const res = await siteRuntime(CH, "Site", "?range=1h", { fetch: f, now });
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(4);
    for (const c of calls) {
      expect(c.param_slug).toBe("site");
      expect([now - 3600_000, now - INSTANCES_NOW_MS]).toContain(Number(c.param_start));
      expect(c.param_step).toBe("60");
    }
    const { data } = (await res.json()) as { data: { loop: unknown[]; heap: unknown[]; summary: { maxDelayMs: number; heapPeak: { ratio: number }; instancesPeak: number; instancesNow: number } } };
    expect(data.summary.instancesPeak).toBe(3);
    expect(data.summary.instancesNow).toBe(2);
    expect(data.loop).toHaveLength(1);
    expect(data.summary.maxDelayMs).toBe(1200);
    expect(data.summary.heapPeak.ratio).toBe(0.9);
  });

  it("answers empty without a collector, 400 on a bad range, 502 when the warehouse fails", async () => {
    const off = await siteRuntime({}, "s", "?range=24h");
    expect(((await off.json()) as { reason: string }).reason).toBe("collector_unconfigured");
    expect((await siteRuntime(CH, "s", "?range=30d")).status).toBe(400);
    const bad = (async () => new Response("boom", { status: 500 })) as unknown as typeof fetch;
    expect((await siteRuntime(CH, "s", "?range=7d", { fetch: bad })).status).toBe(502);
  });
});

describe("monitor runtime: shaping", () => {
  it("converts seconds to ms, clamps utilization and drops empty buckets", () => {
    expect(toLoop([{ t: "60000", p99: "0.0123", max: 0.5, elu: 1.4 }, { t: 1, p99: null, max: "", elu: null }])).toEqual([{ t: 60000, p99Ms: 12.3, maxMs: 500, utilization: 1 }]);
  });
  it("keeps heap rows with a positive limit", () => {
    expect(toHeap([{ t: 1, ratio: 0.5, used_bytes: 50, limit_bytes: 100 }, { t: 2, ratio: null, used_bytes: 1, limit_bytes: 0 }])).toEqual([{ t: 1, ratio: 0.5, usedBytes: 50, limitBytes: 100 }]);
  });
  it("summarizes the worst delay, the peak heap and the mean utilization", () => {
    const s = summarize(
      [
        { t: 1, p99Ms: 10, maxMs: 40, utilization: 0.2 },
        { t: 2, p99Ms: 30, maxMs: null, utilization: 0.6 },
      ],
      [
        { t: 1, ratio: 0.4, usedBytes: 4, limitBytes: 10 },
        { t: 2, ratio: 0.8, usedBytes: 8, limitBytes: 10 },
      ],
    );
    expect(s).toEqual({ maxDelayMs: 40, p99Ms: 30, utilization: 0.4, heapPeak: { t: 2, ratio: 0.8, usedBytes: 8, limitBytes: 10 }, instancesPeak: null, instancesNow: null });
    expect(summarize([], [])).toEqual({ maxDelayMs: null, p99Ms: null, utilization: null, heapPeak: null, instancesPeak: null, instancesNow: null });
    expect(summarize([], [], toInstances([{ t: 1, n: 4 }, { t: 2, n: 2 }, { t: 3, n: 0 }]))).toMatchObject({ instancesPeak: 4, instancesNow: 2 });
  });
});

describe("monitor runtime: hints and card", () => {
  const calm = { maxDelayMs: 20, p99Ms: 5, utilization: 0.2, heapPeak: { t: 1, ratio: 0.3, usedBytes: 3e8, limitBytes: 1e9 } };
  it("says the event loop was blocked, in plain words", () => {
    const h = runtimeHints({ ...calm, maxDelayMs: 1234 });
    expect(h[0]).toEqual({ tone: "warn", text: "Event loop blocked up to 1.2s — a request handler is doing synchronous work." });
  });
  it("warns above 85% of the heap limit", () => {
    const h = runtimeHints({ ...calm, heapPeak: { t: 1, ratio: 0.92, usedBytes: 1.9e9, limitBytes: 2 * 1024 ** 3 } });
    expect(h[0]!.tone).toBe("warn");
    expect(h[0]!.text).toContain("92% of its 2.0 GB limit");
  });
  it("gives one all-clear hint when nothing stands out", () => {
    expect(runtimeHints(calm)).toEqual([{ tone: "ok", text: "No event-loop stalls or memory pressure in this period." }]);
  });
  it("hides the card without points (Workers sites, older blocks)", () => {
    const summary = summarize([], []);
    expect(hasRuntimeData({ loop: [], heap: [], summary })).toBe(false);
    expect(hasRuntimeData(null)).toBe(false);
    expect(hasRuntimeData({ loop: [], heap: [{ t: 1, ratio: 0.1, usedBytes: 1, limitBytes: 10 }], summary })).toBe(true);
  });
  it("formats bytes", () => {
    expect(fmtBytes(512 * 1024)).toBe("512 KB");
    expect(fmtBytes(300 * 1024 ** 2)).toBe("300 MB");
  });
  it("skeleton shares the loaded layout", () => {
    const html = renderToStaticMarkup(<RuntimeSkeleton />);
    expect(html).toContain(`class="${RUNTIME.grid}"`);
    expect(html).toContain("Instances (now)");
    expect(html).not.toContain("gauge");
  });
});
