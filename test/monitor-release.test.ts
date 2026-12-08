import { describe, expect, test } from "bun:test";
import { aroundRelease, releaseMetaOf } from "../web/editor/monitor";

const meta = { previous: null, author: "ana", via: "editor", message: "Home banners", publishedAt: "2026-12-01T00:00:00Z" };
const pt = (t: number, requests: number, e5: number, p95: number) => ({ t, requests, "2xx": requests - e5, "3xx": 0, "4xx": 0, "5xx": e5, p95Ms: p95 });

describe("release markers", () => {
  test("meta by the same id, or a prefix of the commit SHA", () => {
    const m = new Map([["abcdef1234567890", meta]]);
    expect(releaseMetaOf(m, "abcdef1234567890")).toBe(meta);
    expect(releaseMetaOf(m, "abcdef1")).toBe(meta);
    expect(releaseMetaOf(m, "abc")).toBeNull();
    expect(releaseMetaOf(m, "ffffffff")).toBeNull();
  });
  test("before and after from the buckets around firstSeenMs", () => {
    const pts = [pt(0, 100, 0, 100), pt(10, 100, 0, 100), pt(20, 200, 10, 300), pt(30, 200, 10, 300)];
    const a = aroundRelease(pts, 20, 20);
    expect(a.before).toEqual({ requests: 200, ok: 200, rate5xx: 0, p95: 100 });
    expect(a.after).toEqual({ requests: 400, ok: 380, rate5xx: 0.05, p95: 300 });
    expect(a.empty).toBe(false);
    expect(aroundRelease(pts, 0, 10).empty).toBe(true);
  });
});
