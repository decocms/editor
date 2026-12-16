// The month grid of the Calendar page, ported from Studio's Variant Calendar
// (apps/web/src/components/sandbox/content/variant-calendar/date-utils.ts): weeks of a month, and each campaign
// placed as a bar in a week with hour precision, packed in lanes. Pure, in the browser's clock.
import { localeTag, tr } from "@/i18n/use-t.ts";
import type { CampaignWindow } from "@/components/sections-editor/named-rules";

/** The weekdays' short names, Sunday first (Jan 1, 2023 was a Sunday). */
export function weekdays(): string[] {
  const fmt = new Intl.DateTimeFormat(localeTag(), { weekday: "short" });
  return [1, 2, 3, 4, 5, 6, 7].map((d) => fmt.format(new Date(2023, 0, d)));
}

const DAY_MS = 24 * 60 * 60 * 1000;
// Open bounds: the extremes of Date, so they clip to any week without special cases.
const OPEN_START = new Date(-8_640_000_000_000_000);
const OPEN_END = new Date(8_640_000_000_000_000);

/** A campaign on the grid. `openStart`/`openEnd` when the window has no start or no end. */
export type CalendarCampaign = { name: string; start: Date; end: Date; openStart: boolean; openEnd: boolean };

export function startOfDay(d: Date): Date {
  const out = new Date(d);
  out.setHours(0, 0, 0, 0);
  return out;
}
export const startOfMonth = (d: Date): Date => new Date(d.getFullYear(), d.getMonth(), 1);
export const addMonths = (d: Date, n: number): Date => new Date(d.getFullYear(), d.getMonth() + n, 1);
export function addDays(d: Date, n: number): Date {
  const out = new Date(d);
  out.setDate(out.getDate() + n);
  return out;
}
/** Whole days from b to a; rounds so 23h/25h DST days still count as one. */
export const diffInDays = (a: Date, b: Date): number => Math.round((startOfDay(a).getTime() - startOfDay(b).getTime()) / DAY_MS);

const fractionOfDay = (d: Date) => Math.min(Math.max((d.getTime() - startOfDay(d).getTime()) / DAY_MS, 0), 1);
const unitsFromWeekStart = (d: Date, weekStart: Date) => diffInDays(d, weekStart) + fractionOfDay(d);

/** The campaigns of the `campaigns` block that can go on the grid: a window whose end is after its start (or open). */
export function calendarCampaigns(values: Record<string, unknown>): CalendarCampaign[] {
  const out: CalendarCampaign[] = [];
  for (const [name, v] of Object.entries(values)) {
    const w = (v ?? {}) as CampaignWindow;
    const s = w.start ? new Date(w.start) : null;
    const e = w.end ? new Date(w.end) : null;
    if ((s && Number.isNaN(s.getTime())) || (e && Number.isNaN(e.getTime()))) continue;
    if (s && e && e.getTime() <= s.getTime()) continue;
    out.push({ name, start: s ?? OPEN_START, end: e ?? OPEN_END, openStart: !s, openEnd: !e });
  }
  return out.sort((a, b) => a.start.getTime() - b.start.getTime() || a.name.localeCompare(b.name));
}

/** Sun → Sat weeks covering the month, without trailing weeks wholly in the next month. */
export function buildMonthWeeks(monthStart: Date): Date[][] {
  const gridStart = addDays(monthStart, -monthStart.getDay());
  const weeks: Date[][] = [];
  for (let w = 0; w < 6; w++) weeks.push(Array.from({ length: 7 }, (_, d) => addDays(gridStart, w * 7 + d)));
  while (weeks.length > 0 && weeks[weeks.length - 1]!.every((day) => day.getMonth() !== monthStart.getMonth())) weeks.pop();
  return weeks;
}

export type PlacedSegment = {
  campaign: CalendarCampaign;
  /** Column (0 = Sunday) of the first day in this week, and the number of day columns covered. */
  startCol: number;
  span: number;
  /** Row of stacked bars inside the week. */
  lane: number;
  /** Hour-precise left edge and width, in day columns (0..7), clipped to the week. */
  leftUnits: number;
  widthUnits: number;
};

/** The bars of one week: each campaign overlapping it, clipped to Sun..Sat, packed greedily into lanes. */
export function placeWeekSegments(weekDays: Date[], campaigns: CalendarCampaign[]): PlacedSegment[] {
  const weekStart = startOfDay(weekDays[0]!);
  const weekEnd = addDays(weekStart, 7);
  const segments: Omit<PlacedSegment, "lane">[] = [];
  for (const campaign of campaigns) {
    const cStart = startOfDay(campaign.start);
    const cEnd = startOfDay(campaign.end);
    if (cEnd < weekStart || cStart >= weekEnd) continue;
    const segStart = cStart < weekStart ? weekStart : cStart;
    const segEnd = cEnd >= weekEnd ? addDays(weekEnd, -1) : cEnd;
    const startCol = diffInDays(segStart, weekStart);
    const span = diffInDays(segEnd, segStart) + 1;
    if (span <= 0) continue;
    const leftUnits = unitsFromWeekStart(new Date(Math.max(campaign.start.getTime(), weekStart.getTime())), weekStart);
    const widthUnits = Math.max(unitsFromWeekStart(new Date(Math.min(campaign.end.getTime(), weekEnd.getTime())), weekStart) - leftUnits, 0);
    // A campaign ending exactly at this week's first midnight doesn't cover it.
    if (widthUnits <= 0) continue;
    segments.push({ campaign, startCol, span, leftUnits, widthUnits });
  }
  segments.sort((a, b) => a.startCol - b.startCol || b.span - a.span || a.campaign.name.localeCompare(b.campaign.name));
  const laneEnds: number[] = [];
  return segments.map((seg) => {
    let lane = laneEnds.findIndex((end) => end <= seg.startCol);
    if (lane === -1) lane = laneEnds.push(0) - 1;
    laneEnds[lane] = seg.startCol + seg.span;
    return { ...seg, lane };
  });
}

/** A stable color per campaign name (golden-angle hues over the sorted names), as in Studio. */
export function campaignColors(names: Iterable<string>): Map<string, string> {
  const map = new Map<string, string>();
  [...new Set(names)].sort().forEach((n, i) => map.set(n, `oklch(0.62 0.14 ${(i * 137.508) % 360})`));
  return map;
}

/** The groups of the Calendar's list, in order: live now, then scheduled, then ended (and windows that can't run). */
export type CampaignGroup = "live" | "scheduled" | "ended";
export const CAMPAIGN_GROUPS: ReadonlyArray<{ id: CampaignGroup; label: string; open: boolean }> = [
  { id: "live", get label() {
      return tr("calendar.liveNow");
    }, open: true },
  { id: "scheduled", get label() {
      return tr("common.scheduled");
    }, open: true },
  { id: "ended", get label() {
      return tr("common.ended");
    }, open: false },
];

const time = (iso?: string) => {
  const t = iso ? Date.parse(iso) : Number.NaN;
  return Number.isNaN(t) ? null : t;
};

/** The group of a window at `now`. No start and no end is live (always). An end before its start can never run. */
export function campaignGroup(w: CampaignWindow, now = Date.now()): CampaignGroup {
  const s = time(w.start);
  const e = time(w.end);
  if (s !== null && e !== null && e <= s) return "ended";
  if (e !== null && now >= e) return "ended";
  if (s !== null && now < s) return "scheduled";
  return "live";
}

/** Lowercase, without accents: "Promoção" matches "promocao". */
export const foldText = (s: string): string => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** The campaigns whose name contains `query` (accents and case ignored), grouped and sorted: live by the nearest end
 * (no end last), scheduled by the nearest start, ended by the latest end first. Empty groups are left out. */
export function groupCampaigns(values: Record<string, CampaignWindow>, query = "", now = Date.now()): Array<{ id: CampaignGroup; names: string[] }> {
  const q = foldText(query.trim());
  const by: Record<CampaignGroup, string[]> = { live: [], scheduled: [], ended: [] };
  for (const [name, w] of Object.entries(values)) if (!q || foldText(name).includes(q)) by[campaignGroup(w ?? {}, now)].push(name);
  const end = (n: string) => time(values[n]?.end) ?? Infinity;
  const start = (n: string) => time(values[n]?.start) ?? -Infinity;
  const tie = (a: string, b: string) => a.localeCompare(b);
  by.live.sort((a, b) => end(a) - end(b) || tie(a, b));
  by.scheduled.sort((a, b) => start(a) - start(b) || tie(a, b));
  by.ended.sort((a, b) => (time(values[b]?.end) ?? -Infinity) - (time(values[a]?.end) ?? -Infinity) || tie(a, b));
  return CAMPAIGN_GROUPS.map(({ id }) => ({ id, names: by[id] })).filter((g) => g.names.length > 0);
}
