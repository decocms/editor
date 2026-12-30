// Experiments and Calendar on a phone (web/editor/rules.tsx has their data and the wide screens): whole names in a list, and
// a drawer for the one that is open. The month and the list of the campaigns are one screen.
import { localeTag, tr } from "@/i18n/use-t.ts";
import { experimentStatus, type CampaignWindow } from "@/components/sections-editor/named-rules";
import { isoToLocalInput, localInputToIso } from "@/components/sections-editor/named-rule-picker";
import { Badge } from "@decocms/ui/components/badge.tsx";
import { Skeleton } from "@decocms/ui/components/skeleton.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { ChevronLeft, ChevronRight, Trash01 } from "@untitledui/icons";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { addMonths, buildMonthWeeks, calendarCampaigns, CAMPAIGN_GROUPS, campaignColors, groupCampaigns, placeWeekSegments, startOfDay, startOfMonth, weekdays, type CalendarCampaign } from "./campaign-calendar";
import { Empty } from "./empty";
import { BigButton, Group, Label, PillOver, Row, SearchField, useFocusBack } from "./pill";
import { Gauge, ShareRing } from "./ui/gauge";
import { Settled } from "./ui/settled";

/** Lists with more rows than this have a search, as the pages do. */
const SEARCH_OVER = 8;

export interface PhoneRulesProps<T> {
  values: Record<string, T>;
  /** The name of the open one; null: none. */
  open: string | null;
  onOpen(name: string | null): void;
  onChange(name: string, v: T): void;
  onDelete(name: string): void;
  canWrite: boolean;
}

const chevron = <ChevronRight size={18} className="shrink-0 text-muted-foreground" />;

/** The drawer of one experiment or campaign. It closes if someone else deletes it. */
function OpenDrawer({ name, exists, onClose, onDelete, canWrite, children }: { name: string | null; exists: boolean; onClose(): void; onDelete(name: string): void; canWrite: boolean; children: ReactNode }) {
  const gone = name !== null && !exists;
  useEffect(() => {
    if (gone) onClose();
  }, [gone]); // eslint-disable-line react-hooks/exhaustive-deps
  const on = name !== null && exists;
  // It can open with a button under the finger that opened it: the second tap of a double tap must not change the share.
  const opened = useRef({ on: false, times: 0 });
  if (opened.current.on !== on) opened.current = { on, times: opened.current.times + (on ? 1 : 0) };
  useFocusBack(on);
  return (
    <PillOver open={on} onClose={onClose} title={name ?? ""} subtitle={tr(canWrite ? "pill.savedAsYouGo" : "draftBar.viewOnly")} end={{ label: tr("common.done"), go: onClose }} size="fit">
      <Settled at={String(opened.current.times)}>
        {children}
        {canWrite && (
          <BigButton quiet onClick={() => name && onDelete(name)} className="mt-2 bg-transparent text-destructive-text">
            <Trash01 size={18} /> {tr("common.delete")}
          </BigButton>
        )}
      </Settled>
    </PillOver>
  );
}

export function PhoneExperiments({ values, open, onOpen, onChange, onDelete, canWrite }: PhoneRulesProps<number>) {
  return (
    <div className="px-4 pt-1 pb-4">
      <Group>
        {Object.entries(values).map(([name, share]) => {
          const status = experimentStatus(share);
          return (
            <Row
              key={name}
              whole
              onClick={() => onOpen(name)}
              sub={
                <Badge size="sm" variant={status === "running" ? "success" : status === "everyone" ? "info" : "secondary"} className="my-0.5">
                  {tr(status === "running" ? "rules.running" : status === "everyone" ? "rules.everyone" : "rules.off")}
                </Badge>
              }
              end={
                <>
                  <ShareRing value={share} />
                  <span className="w-14 shrink-0 text-right text-xl font-semibold tabular-nums">{share}%</span>
                  {chevron}
                </>
              }
            >
              {name}
            </Row>
          );
        })}
      </Group>
      <OpenDrawer name={open} exists={open !== null && Object.hasOwn(values, open)} onClose={() => onOpen(null)} onDelete={onDelete} canWrite={canWrite}>
        {open !== null && Object.hasOwn(values, open) && <Gauge key={open} value={values[open]!} disabled={!canWrite} onChange={(v) => onChange(open, v)} label={tr("rules.shareOfVisitorsFor", { name: open })} />}
      </OpenDrawer>
    </div>
  );
}

/** "20 de dez.", with the year when it is not this one or `year`. */
function dayText(iso: string | undefined, now = new Date()): string {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return "…";
  const near = Math.abs(d.getTime() - now.getTime()) < 183 * 24 * 60 * 60 * 1000;
  return d.toLocaleDateString(localeTag(), { day: "numeric", month: "short", ...(near ? {} : { year: "numeric" }) });
}
const backwards = (w: CampaignWindow) => !!w.start && !!w.end && Date.parse(w.end) <= Date.parse(w.start);

export function PhoneCampaigns({ values, open, onOpen, onChange, onDelete, canWrite }: PhoneRulesProps<CampaignWindow>) {
  const [query, setQuery] = useState("");
  const names = Object.keys(values);
  const long = names.length > SEARCH_OVER;
  const q = long ? query : "";
  const groups = groupCampaigns(values, q);
  const colors = campaignColors(names);
  const w = open !== null ? values[open] : undefined;
  return (
    <div className="px-4 pt-1 pb-4">
      {long && <SearchField value={query} onChange={setQuery} placeholder={tr("rules.searchCampaigns")} />}
      {/* What the search found is what matters then, and the keyboard takes half the screen. */}
      {!q.trim() && <PhoneMonth campaigns={calendarCampaigns(values)} colors={colors} />}
      {groups.length === 0 && <Empty kind="none" title={tr("rules.noCampaignMatches")} body={tr("rules.noCampaignNameContains", { query: q.trim() })} />}
      {groups.map(({ id, names: inside }) => {
        const title = CAMPAIGN_GROUPS.find((g) => g.id === id)!.label;
        return (
          <section key={id} aria-label={title} className="pt-3">
            <Label>{title}</Label>
            <Group>
              {inside.map((name) => {
                const v = values[name] ?? {};
                return (
                  <Row
                    key={name}
                    whole
                    onClick={() => onOpen(name)}
                    lead={<span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: colors.get(name) }} />}
                    sub={backwards(v) ? <span className="text-destructive-text">{tr("rules.endsBeforeItStarts")}</span> : v.start || v.end ? `${dayText(v.start)} → ${dayText(v.end)}` : tr("rules.noStartOrEnd")}
                    end={chevron}
                  >
                    {name}
                  </Row>
                );
              })}
            </Group>
          </section>
        );
      })}
      <OpenDrawer name={open} exists={!!w} onClose={() => onOpen(null)} onDelete={onDelete} canWrite={canWrite}>
        {open !== null && w && (
          <div key={open} className="flex flex-col gap-3 px-1 pt-1">
            {(["start", "end"] as const).map((bound) => (
              <When
                key={bound}
                label={tr(bound === "start" ? "rules.start" : "rules.end")}
                value={isoToLocalInput(w[bound])}
                disabled={!canWrite}
                invalid={bound === "end" && backwards(w)}
                onChange={(text) => {
                  const next = { ...w, [bound]: localInputToIso(text) ?? undefined };
                  if (!next[bound]) delete next[bound];
                  onChange(open, next);
                }}
              />
            ))}
            {backwards(w) && (
              <p role="alert" className="text-[15px] leading-[21px] text-destructive-text">
                {tr("rules.theEndMustBeAfterThe")}
              </p>
            )}
          </div>
        )}
      </OpenDrawer>
    </div>
  );
}

/** The phone's own date and time picker. It saves a whole date only: a field that is half typed reads as empty, or as the
 * year 2 on the way to 2026. Only a field left empty clears the date. */
function When({ label, value, disabled, invalid, onChange }: { label: string; value: string; disabled: boolean; invalid: boolean; onChange(v: string): void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <label className="flex flex-col gap-1.5 text-[15px] font-medium">
      {label}
      <input
        type="datetime-local"
        max="9999-12-31T23:59"
        value={text}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        onChange={(e) => {
          setText(e.target.value);
          if (localInputToIso(e.target.value)) onChange(e.target.value);
        }}
        onBlur={(e) => {
          const left = e.target.value;
          if (localInputToIso(left)) return;
          if (left || e.target.validity?.badInput) {
            setText(value);
            // The parts a person typed stay in the field when its value does not change.
            e.target.value = value;
          } else if (value) onChange("");
        }}
        className={cn("h-12 w-full min-w-0 appearance-none rounded-xl bg-background px-3.5 text-base font-normal shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--foreground)_18%,transparent)] focus-ring disabled:opacity-60 dark:[color-scheme:dark]", invalid && "shadow-[inset_0_0_0_1.5px_var(--destructive)]")}
      />
    </label>
  );
}

const LANE_TOP = 32;
const LANE = 7;
const WEEK = 52;
/** In days: where the last bar of a week can start, so that a short one is not drawn out of the month. */
const LAST_BAR = 6.8;

/** The month in the width of the phone: a thin bar for each campaign, in the colour it has in the list below. The list is
 * what a person taps and what a screen reader reads. */
function PhoneMonth({ campaigns, colors }: { campaigns: CalendarCampaign[]; colors: Map<string, string> }) {
  const [cursor, setCursor] = useState(() => startOfMonth(new Date()));
  const today = startOfDay(new Date()).getTime();
  const arrow = (by: number, label: string, Icon: typeof ChevronLeft) => (
    <button type="button" aria-label={label} onClick={() => setCursor((c) => addMonths(c, by))} className="flex size-11 items-center justify-center rounded-[14px] active:bg-foreground/6 focus-ring">
      <Icon size={20} />
    </button>
  );
  return (
    <section aria-label={tr("calendar.campaignsByMonth")} className="rounded-[18px] bg-card px-2 pt-1 pb-2.5 shadow-[0_0_0_1px_var(--border)]">
      <div className="flex items-center gap-0.5">
        <h2 aria-live="polite" className="min-w-0 flex-1 truncate pl-2 text-base font-semibold">
          <span className="max-[359px]:hidden">{cursor.toLocaleDateString(localeTag(), { month: "long", year: "numeric" })}</span>
          <span className="hidden max-[359px]:inline">{`${cursor.toLocaleDateString(localeTag(), { month: "short" })} ${cursor.getFullYear()}`}</span>
        </h2>
        <button type="button" onClick={() => setCursor(startOfMonth(new Date()))} className="h-11 rounded-[14px] px-3 text-[15px] active:bg-foreground/6 focus-ring">
          {tr("common.today")}
        </button>
        {arrow(-1, tr("calendar.previousMonth"), ChevronLeft)}
        {arrow(1, tr("calendar.nextMonth"), ChevronRight)}
      </div>
      <div aria-hidden>
        <div className="grid h-6.5 grid-cols-7 items-center text-center text-xs text-muted-foreground">
          {weekdays().map((d) => (
            <span key={d}>{d}</span>
          ))}
        </div>
        {buildMonthWeeks(cursor).map((week) => {
          const segments = placeWeekSegments(week, campaigns);
          const lanes = segments.reduce((m, s) => Math.max(m, s.lane + 1), 0);
          return (
            <div key={week[0]!.getTime()} className="relative grid grid-cols-7 border-t border-border" style={{ height: Math.max(WEEK, LANE_TOP + lanes * LANE + 7) }}>
              {week.map((day) => (
                <span key={day.getTime()} className={cn("pt-0.5 text-center text-sm leading-6.5 tabular-nums", day.getMonth() !== cursor.getMonth() && "text-muted-foreground")}>
                  <span className={cn(day.getTime() === today && "inline-block w-6.5 rounded-full bg-foreground font-semibold text-background")}>{day.getDate()}</span>
                </span>
              ))}
              {segments.map((s) => (
                <span
                  key={s.campaign.name}
                  data-bar={s.campaign.name}
                  className="absolute h-[5px] rounded-full"
                  style={{ top: LANE_TOP + s.lane * LANE, left: `calc(${(Math.min(s.leftUnits, LAST_BAR) / 7) * 100}% + 2px)`, width: `calc(${(s.widthUnits / 7) * 100}% - 4px)`, minWidth: 5, background: colors.get(s.campaign.name) }}
                />
              ))}
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** The two screens while they load, in the boxes of what comes. */
export function PhoneRulesSkeleton({ campaigns }: { campaigns: boolean }) {
  const rows = (n: number) => (
    <Group>
      {Array.from({ length: n }, (_, i) => (
        <div key={i} className={"flex h-13 items-center gap-3 px-3.5"}>
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <Skeleton className="h-3.5 w-2/5" />
            <Skeleton className="h-3 w-24" />
          </div>
          {!campaigns && <Skeleton className="size-8 rounded-full" />}
        </div>
      ))}
    </Group>
  );
  return (
    <div inert aria-busy="true" className="px-4 pt-1 pb-4">
      {campaigns && (
        <>
          <PhoneMonth campaigns={[]} colors={new Map()} />
          <Label>
            <Skeleton className="my-[3px] h-[12px] w-20" />
          </Label>
        </>
      )}
      {rows(campaigns ? 1 : 3)}
    </div>
  );
}
