import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ERROR_ROW, ErrorsSkeleton, MonitorTabs, PagesSkeleton } from "../web/editor/monitor";
import { TIMELINE, TimelineChart, TimelineSkeleton } from "../web/editor/monitor-viz";

describe("monitor skeletons share the loaded layout", () => {
  test("timeline: chart and legend at the chart's sizes; release pills sit inside the chart", () => {
    const pts = [0, 1, 2].map((i) => ({ t: i * 60_000, requests: 10, "2xx": 9, "5xx": 1, "4xx": 2, loader: 1, section: 0, p95Ms: 100 }));
    const loaded = renderToStaticMarkup(
      <TimelineChart points={pts} flags={[{ id: "a", atMs: 60_000, label: "x", initial: "A", author: null, image: null, hash: "abc" }]} spanMs={1} time={String} fmtN={String} fmtMs={String} card={() => null} kinds={["5xx", "4xx", "loader", "section"]} />,
    );
    const skel = renderToStaticMarkup(<TimelineSkeleton />);
    for (const c of [TIMELINE.chart, TIMELINE.legend]) {
      expect(loaded).toContain(c);
      expect(skel).toContain(c);
    }
    expect(loaded).toContain("top:40%");
    for (const k of ["5xx", "4xx", "loader", "section"]) expect(loaded).toContain(k);
    expect(loaded).not.toContain("errors stacked, own scale");
  });

  test("a chart without loader / section data leaves them out of the legend", () => {
    const pts = [0, 1].map((i) => ({ t: i * 60_000, requests: 10, "2xx": 9, "5xx": 1, p95Ms: 100 }));
    const html = renderToStaticMarkup(<TimelineChart points={pts} flags={[]} spanMs={1} time={String} fmtN={String} fmtMs={String} card={() => null} kinds={["5xx", "4xx"]} />);
    expect(html).not.toContain("loader");
    expect(html).not.toContain("section");
  });

  test("errors and pages skeletons use the loaded rows' classes", () => {
    const errors = renderToStaticMarkup(<ErrorsSkeleton rows={5} />);
    expect(errors).toContain(`class="${ERROR_ROW.list}"`);
    expect(errors.split(`class="${ERROR_ROW.item}"`).length - 1).toBe(5);
    expect(renderToStaticMarkup(<PagesSkeleton />)).toContain('data-skeleton="pages"');
  });

  test("the initial skeleton has every Overview block, and no KPI row", () => {
    const html = renderToStaticMarkup(<MonitorTabs pending />);
    for (const k of ["timeline", "pages", "runtime"]) expect(html).toContain(`data-skeleton="${k}"`);
    expect(html).not.toContain('data-skeleton="kpi"');
  });
});
