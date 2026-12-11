// The Calendar page's month grid (ported from Studio's Variant Calendar): weeks, bars per week, lanes.
import { describe, expect, test } from "bun:test";
import { buildMonthWeeks, calendarCampaigns, campaignColors, placeWeekSegments, type CalendarCampaign } from "../web/editor/campaign-calendar";

const c = (name: string, start: Date, end: Date): CalendarCampaign => ({ name, start, end, openStart: false, openEnd: false });
// December 2027 starts on a Wednesday; the grid starts Sunday Nov 28.
const dec = new Date(2027, 11, 1);

describe("buildMonthWeeks", () => {
  test("Sunday-start weeks covering the month, no all-next-month trailing week", () => {
    const weeks = buildMonthWeeks(dec);
    expect(weeks.length).toBe(5);
    expect(weeks[0]![0]!.getDate()).toBe(28);
    expect(weeks[0]![0]!.getDay()).toBe(0);
    expect(weeks.at(-1)!.at(-1)!.getDate()).toBe(1); // Jan 1, 2028
    expect(buildMonthWeeks(new Date(2026, 1, 1)).length).toBe(4); // Feb 2026: Sun 1 → Sat 28
  });
});

describe("placeWeekSegments", () => {
  const week = buildMonthWeeks(dec)[3]!; // Sun Dec 19 → Sat Dec 25
  test("hour-precise bar inside a week", () => {
    const [seg] = placeWeekSegments(week, [c("xmas", new Date(2027, 11, 20, 12), new Date(2027, 11, 22, 6))]);
    expect(seg!.startCol).toBe(1);
    expect(seg!.span).toBe(3);
    expect(seg!.leftUnits).toBeCloseTo(1.5);
    expect(seg!.widthUnits).toBeCloseTo(1.75);
  });
  test("a campaign longer than the week is clipped to it", () => {
    const [seg] = placeWeekSegments(week, [c("month", new Date(2027, 11, 1), new Date(2028, 0, 10))]);
    expect([seg!.startCol, seg!.span, seg!.leftUnits, seg!.widthUnits]).toEqual([0, 7, 0, 7]);
  });
  test("outside the week, or ending at its first midnight: no bar", () => {
    expect(placeWeekSegments(week, [c("before", new Date(2027, 11, 1), new Date(2027, 11, 19))])).toEqual([]);
    expect(placeWeekSegments(week, [c("after", new Date(2027, 11, 26), new Date(2027, 11, 27))])).toEqual([]);
  });
  test("overlaps stack in lanes; back-to-back share one", () => {
    const segs = placeWeekSegments(week, [
      c("a", new Date(2027, 11, 19), new Date(2027, 11, 21, 23)),
      c("b", new Date(2027, 11, 20), new Date(2027, 11, 23)),
      c("c", new Date(2027, 11, 22), new Date(2027, 11, 24)),
    ]);
    const lane = Object.fromEntries(segs.map((s) => [s.campaign.name, s.lane]));
    expect(lane).toEqual({ a: 0, b: 1, c: 0 });
  });
});

describe("calendarCampaigns", () => {
  test("reads windows, keeps open bounds, drops bad ones", () => {
    const out = calendarCampaigns({
      bf: { start: "2027-11-26T00:00:00-03:00", end: "2027-11-29T00:00:00-03:00" },
      forever: {},
      backwards: { start: "2027-12-02T00:00:00Z", end: "2027-12-01T00:00:00Z" },
      junk: { start: "soon" },
      launch: { start: "2027-12-20T09:00:00-03:00" },
    });
    expect(out.map((x) => x.name)).toEqual(["forever", "bf", "launch"]);
    expect(out[0]!.openStart && out[0]!.openEnd).toBe(true);
    expect(out[2]!.openEnd).toBe(true);
    const weeks = buildMonthWeeks(dec);
    expect(placeWeekSegments(weeks.at(-1)!, out).map((s) => s.campaign.name)).toEqual(["forever", "launch"]);
  });
  test("colors are stable per name", () => {
    expect(campaignColors(["b", "a"]).get("a")).toBe(campaignColors(["a", "z"]).get("a"));
  });
});
