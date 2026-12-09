import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AudienceSkeleton, ERROR_ROW, ErrorsSkeleton, KPI, KpiSkeleton, MonitorTabs, RANKS, VITALS_GRID, RoutesSkeleton, VitalsSkeleton } from "../web/editor/monitor";
import { GAUGE, Gauge, GaugeSkeleton, TIMELINE, TimelineChart, TimelineSkeleton } from "../web/editor/monitor-viz";

describe("monitor skeletons share the loaded layout", () => {
  test("KPI tile: same frame, a 2.5rem value, the delta row and the sparkline height", () => {
    const html = renderToStaticMarkup(<KpiSkeleton label="Requests" spark />);
    expect(html).toContain(`class="${KPI.tile}"`);
    expect(html).toContain(`${KPI.value} flex h-10`);
    expect(html).toContain(`class="${KPI.delta}"`);
    expect(html).toContain("mt-2 h-9 w-full");
    expect(renderToStaticMarkup(<KpiSkeleton label="Visitors" spark={false} />)).not.toContain("h-9 w-full");
  });

  test("gauge placeholder: the gauge's viewBox and classes", () => {
    const loaded = renderToStaticMarkup(<Gauge label="LCP" value={2600} good={2500} poor={4000} format={String} tick={String} />);
    const skel = renderToStaticMarkup(<GaugeSkeleton />);
    for (const h of [loaded, skel]) {
      expect(h).toContain(`viewBox="${GAUGE.viewBox}"`);
      expect(h).toContain(GAUGE.label);
    }
    expect(renderToStaticMarkup(<VitalsSkeleton />)).toContain(`class="${VITALS_GRID}"`);
  });

  test("timeline: flag row, chart, 5xx strip and legend at the chart's sizes", () => {
    const pts = [0, 1, 2].map((i) => ({ t: i * 60_000, requests: 10, "2xx": 9, "5xx": 1, p95Ms: 100 }));
    const loaded = renderToStaticMarkup(
      <TimelineChart points={pts} flags={[{ id: "a", atMs: 60_000, label: "x", initial: "A", author: null }]} spanMs={1} time={String} fmtN={String} fmtMs={String} card={() => null} />,
    );
    const skel = renderToStaticMarkup(<TimelineSkeleton />);
    for (const c of [TIMELINE.chart, TIMELINE.strip, "5xx (own scale)", `height:${TIMELINE.flagRow + TIMELINE.flagPad}px`]) {
      expect(loaded).toContain(c);
      expect(skel).toContain(c);
    }
  });

  test("errors, routes and ranked bars use the loaded rows' classes", () => {
    const errors = renderToStaticMarkup(<ErrorsSkeleton rows={5} />);
    expect(errors).toContain(`class="${ERROR_ROW.list}"`);
    expect(errors.split(`class="${ERROR_ROW.item}"`).length - 1).toBe(5);
    const routes = renderToStaticMarkup(<RoutesSkeleton />);
    for (const h of ["Route", "CMS page", "Requests", "p95", "Errors", "A route matches a page"]) expect(routes).toContain(h);
    const aud = renderToStaticMarkup(<AudienceSkeleton />);
    expect(aud).toContain(RANKS.row);
    expect(aud).toContain(RANKS.caption);
  });

  test("the initial skeleton has every Overview block", () => {
    const html = renderToStaticMarkup(<MonitorTabs pending />);
    for (const k of ["kpi", "timeline", "vitals", "errors", "routes", "audience"]) expect(html).toContain(`data-skeleton="${k}"`);
  });
});
