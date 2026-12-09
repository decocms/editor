import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { flagOf, sourceKind } from "../web/editor/monitor";
import { bandOf, CountUp, deltaOf, flagRows, Gauge, needleDeg, splitUnit, TimelineChart } from "../web/editor/monitor-viz";

const SHA = "8f2c41aa77e0c1d2e3f4";
const meta = { previous: null, author: "marina", via: "editor", message: "PDP loader to v2 API", publishedAt: "2026-12-01T00:00:00Z" };
const time = (ms: number) => new Date(ms).toISOString().slice(11, 16);

describe("release flags", () => {
  test("a flag shows the message and the author's initial, never the commit hash", () => {
    const f = flagOf({ release: SHA, firstSeenMs: 0 }, meta, time);
    expect(f).toMatchObject({ label: "PDP loader to v2 API", initial: "M", author: "marina" });
    const unknown = flagOf({ release: SHA, firstSeenMs: 0 }, null, time);
    expect(unknown.label).toBe("Release · 00:00");
    expect(JSON.stringify({ ...unknown, id: "" })).not.toContain(SHA.slice(0, 7));
  });
  test("the rendered timeline has no commit hash", () => {
    const pts = Array.from({ length: 10 }, (_, i) => ({ t: i * 1000, requests: 100 + i, "2xx": 95, "5xx": i % 3, p95Ms: 300 }));
    const flag = flagOf({ release: SHA, firstSeenMs: 4000 }, meta, time);
    const html = renderToStaticMarkup(<TimelineChart points={pts} flags={[flag]} spanMs={2000} time={time} fmtN={String} fmtMs={String} card={() => null} />);
    expect(html).toContain("PDP loader to v2 API");
    expect(html).not.toContain(SHA.slice(0, 7));
  });
  test("close flags go to a second row", () => {
    expect(flagRows([0.1, 0.15, 0.5, 0.55])).toEqual([0, 1, 0, 1]);
  });
});

describe("hero numbers and gauges", () => {
  test("delta chips: relative or points, green when better", () => {
    expect(deltaOf(110, 100, "rel")).toEqual({ tone: "good", text: "▲ 10%" });
    expect(deltaOf(0.011, 0.004, "pts", true)?.tone).toBe("bad");
    expect(deltaOf(100, 100, "rel")?.tone).toBe("flat");
    expect(deltaOf(1, 0, "rel")).toBeNull();
  });
  test("web vitals bands and needle", () => {
    expect(bandOf(2500, 2500, 4000)).toBe("good");
    expect(bandOf(2600, 2500, 4000)).toBe("needs work");
    expect(bandOf(0.3, 0.1, 0.25)).toBe("poor");
    expect(needleDeg(0, 10)).toBe(-90);
    expect(needleDeg(20, 10)).toBe(90);
  });
  test("static render shows final values (no animation without a window)", () => {
    expect(splitUnit("648k")).toEqual(["648", "k"]);
    expect(splitUnit("1.21 s")).toEqual(["1.21", "s"]);
    expect(renderToStaticMarkup(<CountUp value={648200} format={(v) => `${Math.round(v / 1000)}k`} />)).toContain(">648<");
    const g = renderToStaticMarkup(<Gauge label="LCP" value={2600} good={2500} poor={4000} format={(v) => `${v}`} tick={String} />);
    expect(g).toContain("needs work");
    expect(g).toContain(">2600<");
  });
  test("error sources are sections or loaders", () => {
    expect(sourceKind("site/sections/Shelf.tsx")).toBe("section");
    expect(sourceKind("site/loaders/product.ts")).toBe("loader");
    expect(sourceKind(null)).toBeNull();
  });
});
