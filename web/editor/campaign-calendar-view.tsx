// The Calendar page's month view, ported from Studio's Variant Calendar (variant-calendar.tsx, CalendarView): a
// Sun → Sat month grid with each campaign as a bar from its start to its end. A bar opens the campaign's dates.
import { localeTag, tr } from "@/i18n/use-t.ts";
import { Button } from "@decocms/ui/components/button.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "@decocms/ui/components/popover.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { ChevronLeft, ChevronRight } from "@untitledui/icons";
import { useState, type ReactNode } from "react";
import { addMonths, buildMonthWeeks, campaignColors, placeWeekSegments, startOfDay, startOfMonth, weekdays, type CalendarCampaign } from "./campaign-calendar";

const LANE_HEIGHT = 20;
const LANE_GAP = 2;
const HEADER_HEIGHT = 28;
const MIN_ROW = 72;
const FADE = 16;

function fadeMask(start: boolean, end: boolean): string | undefined {
  if (!start && !end) return undefined;
  return `linear-gradient(to right, ${start ? "transparent" : "#000 0"}, #000 ${FADE}px, #000 calc(100% - ${FADE}px), ${end ? "transparent" : "#000 100%"})`;
}

const when = (d: Date) => d.toLocaleString(localeTag(), { dateStyle: "medium", timeStyle: "short" });
const rangeText = (c: CalendarCampaign) => `${c.openStart ? tr("common.always") : when(c.start)} → ${c.openEnd ? tr("calendar.noEnd") : when(c.end)}`;

export function CampaignMonth({ campaigns, editor }: { campaigns: CalendarCampaign[]; editor(name: string): ReactNode }) {
  const [cursor, setCursor] = useState(() => startOfMonth(new Date()));
  const weeks = buildMonthWeeks(cursor);
  const today = startOfDay(new Date()).getTime();
  const colors = campaignColors(campaigns.map((c) => c.name));
  return (
    <section aria-label={tr("calendar.campaignsByMonth")} className="border-b border-border">
      <div className="flex h-12 items-center gap-2 px-4">
        <Button variant="outline" size="sm" onClick={() => setCursor(startOfMonth(new Date()))}>
          {tr("common.today")}
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label={tr("calendar.previousMonth")} onClick={() => setCursor((c) => addMonths(c, -1))}>
          <ChevronLeft size={16} />
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label={tr("calendar.nextMonth")} onClick={() => setCursor((c) => addMonths(c, 1))}>
          <ChevronRight size={16} />
        </Button>
        <h2 className="ml-1 text-sm font-semibold" aria-live="polite">
          {cursor.toLocaleDateString(localeTag(), { month: "long", year: "numeric" })}
        </h2>
      </div>
      <div className="overflow-x-auto">
        <div className="min-w-[700px]">
          <div className="grid grid-cols-7 border-y border-border text-xs text-muted-foreground">
            {weekdays().map((wd) => (
              <div key={wd} className="px-2 py-1.5 text-center">
                {wd}
              </div>
            ))}
          </div>
          {weeks.map((week, wi) => {
            const segments = placeWeekSegments(week, campaigns);
            const lanes = segments.reduce((m, s) => Math.max(m, s.lane + 1), 0);
            const height = Math.max(MIN_ROW, HEADER_HEIGHT + lanes * (LANE_HEIGHT + LANE_GAP) + 8);
            return (
              <div key={wi} className="relative grid grid-cols-7 border-b border-border last:border-b-0" style={{ height }}>
                {week.map((day, di) => (
                  <div key={di} className={cn("border-r border-border px-2 pt-1.5 text-xs last:border-r-0", day.getMonth() !== cursor.getMonth() && "bg-muted/30 text-muted-foreground")}>
                    <span className={cn("inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1", day.getTime() === today && "bg-primary font-semibold text-primary-foreground")}>{day.getDate()}</span>
                  </div>
                ))}
                {segments.map((seg) => {
                  const c = seg.campaign;
                  const fadeStart = c.openStart && wi === 0;
                  const fadeEnd = c.openEnd && wi === weeks.length - 1;
                  const mask = fadeMask(fadeStart, fadeEnd);
                  return (
                    <Popover key={c.name}>
                      <PopoverTrigger asChild>
                        <button
                          type="button"
                          title={`${c.name}: ${rangeText(c)}`}
                          aria-label={tr("calendar.editDates", { name: c.name, range: rangeText(c) })}
                          className="focus-ring absolute flex items-center truncate rounded px-2 text-left text-2xs font-medium text-white"
                          style={{
                            top: HEADER_HEIGHT + seg.lane * (LANE_HEIGHT + LANE_GAP),
                            left: `calc(${(seg.leftUnits / 7) * 100}% + 2px)`,
                            width: `calc(${(seg.widthUnits / 7) * 100}% - 4px)`,
                            minWidth: 6,
                            height: LANE_HEIGHT,
                            background: colors.get(c.name),
                            ...(mask && { maskImage: mask, WebkitMaskImage: mask }),
                          }}
                        >
                          <span className="truncate">{c.name}</span>
                        </button>
                      </PopoverTrigger>
                      <PopoverContent align="start" className="w-auto">
                        <p className="mb-2 text-sm font-medium">{c.name}</p>
                        {editor(c.name)}
                      </PopoverContent>
                    </Popover>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
