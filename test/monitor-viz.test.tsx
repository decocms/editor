import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { flagOf, sourceKind } from "../web/editor/monitor";
import { authorOf, initialsOf } from "../web/editor/people";
import { bandOf, CountUp, deltaOf, flagClusters, splitUnit, TimelineChart } from "../web/editor/monitor-viz";

const SHA = "8f2c41aa77e0c1d2e3f4";
const meta = { previous: null, author: "marina", via: "editor", message: "PDP loader to v2 API", publishedAt: "2026-12-01T00:00:00Z" };
const time = (ms: number) => new Date(ms).toISOString().slice(11, 16);

describe("release flags", () => {
  test("a flag shows the message and the author's initial, never the commit hash", () => {
    const f = flagOf({ release: SHA, firstSeenMs: 0 }, meta, time);
    expect(f).toMatchObject({ label: "PDP loader to v2 API", author: null, initial: "·", hash: SHA.slice(0, 7) });
    const unknown = flagOf({ release: SHA, firstSeenMs: 0 }, null, time);
    expect(unknown.label).toBe("Release · 00:00");
    expect(JSON.stringify({ ...unknown, id: "", hash: "" })).not.toContain(SHA.slice(0, 7));
  });
  test("the rendered timeline has no commit hash", () => {
    const pts = Array.from({ length: 10 }, (_, i) => ({ t: i * 1000, requests: 100 + i, "2xx": 95, "5xx": i % 3, p95Ms: 300 }));
    const flag = flagOf({ release: SHA, firstSeenMs: 4000 }, meta, time);
    const html = renderToStaticMarkup(<TimelineChart points={pts} flags={[flag]} spanMs={2000} time={time} fmtN={String} fmtMs={String} card={() => null} />);
    expect(html).toContain("PDP loader to v2 API");
    expect(html).not.toContain(SHA.slice(0, 7));
  });
  test("the author is the member behind the Studio user id, with avatar; unknown ids never show", () => {
    const people = new Map([["u_1", { name: "Marina Souza", email: "marina@deco.cx", image: "https://img/m.png" }]]);
    const f = flagOf({ release: SHA, firstSeenMs: 0 }, { ...meta, author: "u_1" }, time, people);
    expect(f).toMatchObject({ author: "Marina Souza", initial: "MS", image: "https://img/m.png", hash: "8f2c41a" });
    expect(flagOf({ release: SHA, firstSeenMs: 0 }, { ...meta, author: "u_unknown" }, time, people).author).toBeNull();
    expect(authorOf("marina@deco.cx", people)?.name).toBe("Marina Souza");
    expect(authorOf("other@x.com", people)).toEqual({ name: null, email: "other@x.com", image: null });
    expect(initialsOf("ana@x.com")).toBe("A");
    const html = renderToStaticMarkup(<TimelineChart points={[]} flags={[f]} spanMs={2000} time={time} fmtN={String} fmtMs={String} card={() => null} />);
    expect(html).not.toContain("u_1");
  });
  test("close flags cluster, far ones stay alone", () => {
    expect(flagClusters([0.1, 0.12, 0.15, 0.5, 0.6])).toEqual([[0, 1, 2], [3], [4]]);
  });
  test("overlapping markers render as a +N cluster; each marker is avatar + changes", () => {
    const pts = Array.from({ length: 10 }, (_, i) => ({ t: i * 1000, requests: 100, "2xx": 95, "5xx": 0, p95Ms: 300 }));
    const a = { ...flagOf({ release: "a".repeat(20), firstSeenMs: 4000 }, meta, time), changes: 3 };
    const b = flagOf({ release: "b".repeat(20), firstSeenMs: 4100 }, { ...meta, message: "Other" }, time);
    const html = renderToStaticMarkup(<TimelineChart points={pts} flags={[a, b]} spanMs={2000} time={time} fmtN={String} fmtMs={String} card={() => null} />);
    expect(html).toContain('data-cluster="2"');
    expect(html).toContain("+1");
    const one = renderToStaticMarkup(<TimelineChart points={pts} flags={[a]} spanMs={2000} time={time} fmtN={String} fmtMs={String} card={() => null} />);
    expect(one).toContain("3 changes");
    expect(one).toContain(">3<");
  });
});

describe("hero numbers and gauges", () => {
  test("delta chips: relative or points, green when better", () => {
    expect(deltaOf(110, 100, "rel")).toEqual({ tone: "good", text: "▲ 10%" });
    expect(deltaOf(0.011, 0.004, "pts", true)?.tone).toBe("bad");
    expect(deltaOf(100, 100, "rel")?.tone).toBe("flat");
    expect(deltaOf(1, 0, "rel")).toBeNull();
  });
  test("web vitals bands", () => {
    expect(bandOf(2500, 2500, 4000)).toBe("good");
    expect(bandOf(2600, 2500, 4000)).toBe("needs work");
    expect(bandOf(0.3, 0.1, 0.25)).toBe("poor");
  });
  test("static render shows final values (no animation without a window)", () => {
    expect(splitUnit("648k")).toEqual(["648", "k"]);
    expect(splitUnit("1.21 s")).toEqual(["1.21", "s"]);
    expect(renderToStaticMarkup(<CountUp value={648200} format={(v) => `${Math.round(v / 1000)}k`} />)).toContain(">648<");
  });
  test("error sources are sections or loaders", () => {
    expect(sourceKind("site/sections/Shelf.tsx")).toBe("section");
    expect(sourceKind("site/loaders/product.ts")).toBe("loader");
    expect(sourceKind(null)).toBeNull();
  });
});

describe("chart smoothing", () => {
  test("bucketAvg averages into at most n buckets and keeps short series", async () => {
    const { bucketAvg } = await import("../web/editor/monitor-viz");
    expect(bucketAvg([1, 2, 3], 5)).toEqual([1, 2, 3]);
    expect(bucketAvg([1, 3, 5, 7], 2)).toEqual([2, 6]);
    expect(bucketAvg(Array.from({ length: 300 }, (_, i) => i), 56)).toHaveLength(56);
  });
  test("smooth3 is a centred 3-point average", async () => {
    const { smooth3 } = await import("../web/editor/monitor-viz");
    expect(smooth3([0, 3, 0, 3])).toEqual([1.5, 1, 2, 1.5]);
    expect(smooth3([5])).toEqual([5]);
  });
  test("monotonePath draws cubic curves that never overshoot the data", async () => {
    const { monotonePath } = await import("../web/editor/monitor-viz");
    const d = monotonePath([[0, 10], [10, 0], [20, 0], [30, 10]]);
    expect(d.startsWith("M0,10C")).toBe(true);
    const ys = [...d.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)].map((m) => Number(m[2]));
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...ys)).toBeLessThanOrEqual(10);
    expect(monotonePath([[0, 1], [1, 2]])).toBe("M0,1L1,2");
  });
});
