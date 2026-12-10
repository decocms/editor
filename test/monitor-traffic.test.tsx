import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { audienceKpis, AudienceView, deviceSplit, vitalsShown, type AudienceData } from "../web/editor/monitor";
import { gaugeShare, RingGauge } from "../web/editor/monitor-viz";

const lake = { visitors: 12400, pageviews: 40100, sessions: null, bounceRate: null, visitDurationS: null };
const od = { visitors: 12400, pageviews: 40100, sessions: 15000, bounceRate: 41.5, visitDurationS: 154 };
const points = [
  { t: "2026-12-01", visitors: 1000, pageviews: 3000 },
  { t: "2026-12-02", visitors: 1400, pageviews: 4100 },
];
const base: AudienceData = { aud: lake, prev: null, points: [], vitals: null, sources: null, devices: null, countries: null };

describe("Tráfego audience (layout B)", () => {
  test("bounce and visit duration show only when the source reports them", () => {
    expect(audienceKpis(lake, null, []).map((k) => k.key)).toEqual(["pageviews"]);
    expect(audienceKpis(od, od, points).map((k) => k.key)).toEqual(["pageviews", "bounce", "duration"]);
    expect(audienceKpis(od, null, points)[0]!.spark).toEqual([3000, 4100]);
    expect(audienceKpis(od, null, points.slice(0, 1))[0]!.spark).toBeNull();
    expect(audienceKpis(od, null, [])[1]).toMatchObject({ before: null, invert: true });
  });
  test("vitals: missing ones are hidden, the green count covers the shown ones", () => {
    const v = vitalsShown({ lcp_p75: 2100, inp_p75: 320, cls_p75: null, fcp_p75: 1500, ttfb_p75: null });
    expect(v.shown.map((m) => m.label)).toEqual(["LCP", "INP", "FCP"]);
    expect(v.green).toBe(2);
    expect(vitalsShown(null).shown).toEqual([]);
  });
  test("devices split into shares of one bar", () => {
    const d = deviceSplit([{ key: "mobile", count: 75 }, { key: "desktop", count: 25 }, { key: "tablet", count: 0 }]);
    expect(d.map((p) => [p.key, p.pct])).toEqual([["mobile", 75], ["desktop", 25]]);
    expect(deviceSplit([])).toEqual([]);
  });
  test("gauge share puts poor at 2/3 and caps", () => {
    expect(gaugeShare(4000, 4000)).toBeCloseTo(2 / 3);
    expect(gaugeShare(1e9, 4000)).toBe(1);
    expect(renderToStaticMarkup(<RingGauge value={2100} good={2500} poor={4000} format={(v) => `${Math.round(v)} ms`} />)).toContain("var(--success)");
  });
  test("static render: no chip without a previous period, no vitals card without vitals", () => {
    const html = renderToStaticMarkup(<AudienceView d={base} />);
    expect(html).toContain("12k");
    expect(html).not.toContain("▲");
    expect(html).not.toContain("Core Web Vitals");
    expect(html).not.toContain('data-kpi="bounce"');
  });
  test("static render with everything", () => {
    const d: AudienceData = {
      aud: od,
      prev: { ...od, visitors: 10000 },
      points,
      vitals: { lcp_p75: 2100, inp_p75: 320, cls_p75: 0.05, fcp_p75: null, ttfb_p75: null },
      sources: { rows: [{ key: "google", count: 70 }, { key: "", count: 30 }] },
      devices: { rows: [{ key: "mobile", count: 3 }, { key: "desktop", count: 1 }] },
      countries: { rows: [{ key: "BR", count: 9 }] },
    };
    const html = renderToStaticMarkup(<AudienceView d={d} />);
    expect(html).toContain("▲ 24%");
    expect(html).toContain('data-kpi="duration"');
    expect(html).toContain("2/3");
    expect(html).toContain("(direct)");
    expect(html).toContain("mobile");
  });
});
