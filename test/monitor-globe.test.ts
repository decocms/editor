import { describe, expect, test } from "bun:test";
import { CENTROIDS, countryName, countryStats, dotRadius, project, timelineRequests } from "../web/editor/globe";

describe("live globe data", () => {
  test("audience countries rows → stats sorted by visitors, with shares, names and centroids", () => {
    // Studio's shape: { view: "countries", rows: [{ key: ISO alpha-2, count: visitors }] } (the `data` of the answer).
    const s = countryStats({ view: "countries", rows: [{ key: "US", count: 20 }, { key: "BR", count: 70 }, { key: "pt", count: 10 }] });
    expect(s.map((c) => c.code)).toEqual(["BR", "US", "PT"]);
    expect(s[0]).toMatchObject({ name: "Brazil", visitors: 70, share: 0.7, at: CENTROIDS.BR });
    expect(s.reduce((n, c) => n + c.share, 0)).toBeCloseTo(1);
  });
  test("merges duplicate codes, drops zero and malformed rows, keeps unknown codes without a position", () => {
    const s = countryStats({ rows: [{ key: "br", count: 5 }, { key: "BR ", count: 5 }, { key: "XX", count: 2 }, { key: "", count: 3 }, { key: "DE", count: 0 }, { key: "FR", count: "x" }, null] });
    expect(s.map((c) => [c.code, c.visitors])).toEqual([["BR", 10], ["", 3], ["XX", 2]]);
    expect(s.find((c) => c.code === "XX")?.at).toBeNull();
    expect(s.find((c) => c.code === "")?.name).toBe("Unknown");
  });
  test("no rows, or not the countries shape, is empty", () => {
    expect(countryStats(null)).toEqual([]);
    expect(countryStats({ rows: [] })).toEqual([]);
    expect(countryStats({ points: [] })).toEqual([]);
  });
  test("names fall back to the code", () => {
    expect(countryName("JP")).toBe("Japan");
    expect(countryName("not-a-code")).toBe("not-a-code");
  });
  test("every centroid is a valid lat/long", () => {
    expect(Object.keys(CENTROIDS).length).toBeGreaterThan(100);
    for (const [code, [la, lo]] of Object.entries(CENTROIDS)) {
      expect(code).toMatch(/^[A-Z]{2}$/);
      expect(Math.abs(la)).toBeLessThanOrEqual(90);
      expect(Math.abs(lo)).toBeLessThanOrEqual(180);
    }
  });
  test("requests of the last hour sum the timeline", () => {
    expect(timelineRequests([{ t: 1, requests: 3 }, { t: 2, requests: 4 }, { t: 3 }])).toBe(7);
    expect(timelineRequests(null)).toBe(0);
  });
  test("dots grow with visitors; projection faces the rotation", () => {
    expect(dotRadius(1000, 1000)).toBeCloseTo(7);
    expect(dotRadius(10, 1000)).toBeLessThan(dotRadius(100, 1000));
    const [x, y, z] = project(0, 0, [0, 0], 100, 0, 0);
    expect([x, y, z].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([0, 0, 1]);
    expect(project(0, 180, [0, 0], 100, 0, 0)[2]).toBeLessThan(0);
  });
});

describe("live globe land", () => {
  test("land rings decode to valid long/lat and are culled by their cap", async () => {
    const { landRings } = await import("../web/editor/globe-land");
    const { prepareLand } = await import("../web/editor/globe");
    const rings = landRings();
    expect(rings.length).toBeGreaterThan(50);
    for (const r of rings) for (const [lo, la] of r) expect(Math.abs(lo) <= 180 && Math.abs(la) <= 90).toBe(true);
    const square = prepareLand([[[0, 0], [10, 0], [10, 10], [0, 10]]])[0]!;
    expect(square.center[0]).toBeCloseTo(5, 0);
    expect(square.center[1]).toBeCloseTo(5, 0);
    expect(square.minZ).toBeLessThan(0);
    expect(square.minZ).toBeGreaterThan(-0.2);
  });
});
