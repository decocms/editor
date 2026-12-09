import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { bucketRange, filterEvents, levelBars, LOGS_VISIBLE_STEP, LogsHistogram, revealMore, tickLabel, timeTicks } from "../web/editor/monitor-viz";

const ev = (id: string, level: string, kind = "log") => ({ id, level, kind });

describe("logs severity filter", () => {
  test("only the selected levels and kinds are listed", () => {
    const list = [ev("a", "error"), ev("b", "warn"), ev("c", "info"), ev("d", "error", "span"), ev("e", "ok", "span")];
    expect(filterEvents(list, ["error"], ["log"]).map((e) => e.id)).toEqual(["a"]);
    expect(filterEvents(list, ["error"], ["log", "span"]).map((e) => e.id)).toEqual(["a", "d"]);
    expect(filterEvents(list, ["warn", "info"], ["log"]).map((e) => e.id)).toEqual(["b", "c"]);
  });
  test("an empty selection means every level, as on the server", () => {
    expect(filterEvents([ev("a", "debug")], [], [])).toHaveLength(1);
  });
});

describe("logs histogram", () => {
  const hist = [
    { t: "2026-12-09T10:00:00.000Z", error: 2, warn: 5, info: 7, ok: 0, debug: 1 },
    { t: "2026-12-09T10:15:00.000Z", error: 0, warn: 3, info: 0, ok: 0, debug: 0 },
  ];
  test("counts only the selected severities, in level order", () => {
    const bars = levelBars(hist, ["error"]);
    expect(bars.map((b) => b.total)).toEqual([2, 0]);
    expect(bars[0]!.counts).toEqual([{ level: "error", n: 2 }]);
    expect(levelBars(hist, ["info", "error"])[0]!.counts.map((c) => c.level)).toEqual(["error", "info"]);
    expect(levelBars(hist, ["error", "warn", "info"]).map((b) => b.total)).toEqual([14, 3]);
    expect(bars[0]!.t).toBe(Date.parse("2026-12-09T10:00:00.000Z"));
  });
  test("ticks sit on local clock boundaries inside the window, at most 8", () => {
    const t0 = new Date(2026, 11, 9, 10, 7).getTime();
    const day = timeTicks(t0, t0 + 24 * 3600_000);
    expect(day.length).toBeGreaterThan(3);
    expect(day.length).toBeLessThanOrEqual(8);
    for (const t of day) {
      const d = new Date(t);
      expect(d.getMinutes()).toBe(0);
      expect(t).toBeGreaterThanOrEqual(t0);
    }
    const hour = timeTicks(t0, t0 + 3600_000);
    expect(hour.every((t) => new Date(t).getMinutes() % 10 === 0)).toBe(true);
    expect(timeTicks(t0, t0 + 7 * 86400_000).every((t) => new Date(t).getHours() === 0)).toBe(true);
    expect(timeTicks(t0, t0)).toEqual([]);
  });
  test("labels: hours, the date at midnight, the bucket range on hover", () => {
    const noon = new Date(2026, 11, 9, 12, 0).getTime();
    expect(tickLabel(noon, 86400_000)).toMatch(/12/);
    expect(tickLabel(new Date(2026, 11, 9).getTime(), 86400_000)).toMatch(/9/);
    expect(bucketRange(noon, 15 * 60_000)).toMatch(/12.00.* – 12.15/);
  });
  test("renders stacked segments for the selected levels and an axis", () => {
    const html = renderToStaticMarkup(<LogsHistogram hist={hist} levels={["error"]} fmtN={String} />);
    expect(html).toContain("bg-destructive");
    expect(html).not.toContain("bg-warning");
    expect(html).toContain("Events over time: 2 total");
  });
});

describe("logs client-side paging", () => {
  test("reveals loaded rows first, without a request", () => {
    expect(revealMore(25, 100, true)).toEqual({ shown: 50, fetch: false });
    expect(revealMore(75, 100, true)).toEqual({ shown: 100, fetch: false });
  });
  test("fetches the next Studio page only once the loaded rows are used up", () => {
    expect(revealMore(100, 100, true)).toEqual({ shown: 125, fetch: true });
    expect(revealMore(25, 40, true)).toEqual({ shown: 50, fetch: true });
  });
  test("never fetches without a cursor", () => {
    expect(revealMore(25, 40, false)).toEqual({ shown: 50, fetch: false });
  });
  test("pages are 25 rows", () => {
    expect(LOGS_VISIBLE_STEP).toBe(25);
  });
});
