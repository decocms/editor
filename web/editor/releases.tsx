// Releases: the published versions of the site as a timeline. The live release sits at the top, highlighted; the
// others follow grouped by day, newest first. Each one can be made live again (Roll back), after a question: it changes
// the live site at once. On a phone the live release is a card, and a row opens a drawer that has Roll back: away from the
// finger that scrolls.
import { localeTag, tr } from "@/i18n/use-t.ts";
import { toast } from "sonner";
import { Badge } from "@decocms/ui/components/badge.tsx";
import { Button } from "@decocms/ui/components/button.tsx";
import { Skeleton } from "@decocms/ui/components/skeleton.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { ChevronRight } from "@untitledui/icons";
import { useEffect, useRef, useState } from "react";
import type { Release } from "../../src/studio";
import { Empty } from "./empty";
import { useEditor } from "./store";
import { CmsError } from "./cms";
import { Ask, type Question } from "./ui/ask";
import { Settled } from "./ui/settled";
import { SectionBody, SectionHeader } from "./ui/section";
import { BigButton, Facts, Group, Label, PillOver, Row, useFocusBack, usePill } from "./pill";

export type ReleasesPage = { live: string | null; revisions: Release[]; nextCursor: string | null };

/** The day of a release in the viewer's zone (`YYYY-MM-DD`), or null when it has no date. */
const dayOf = (r: Release): string | null => {
  const t = r.meta ? Date.parse(r.meta.publishedAt) : NaN;
  if (Number.isNaN(t)) return null;
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** The timeline: the live release apart, then the other releases grouped by day in the order they came (newest first).
 * Releases without a date share one group at the end. */
export function releaseTimeline(rows: Release[], live: string | null): { live: Release | null; days: Array<{ day: string | null; items: Release[] }> } {
  const top = rows.find((r) => r.id === live) ?? null;
  const days: Array<{ day: string | null; items: Release[] }> = [];
  const undated: Release[] = [];
  for (const r of rows) {
    if (r === top) continue;
    const day = dayOf(r);
    if (day === null) undated.push(r);
    else if (days.at(-1)?.day === day) days.at(-1)!.items.push(r);
    else days.push({ day, items: [r] });
  }
  if (undated.length) days.push({ day: null, items: undated });
  return { live: top, days };
}

function dayLabel(day: string | null): string {
  if (!day) return tr("releases.noDate");
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const date = new Date(y, m - 1, d);
  const today = new Date();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return tr("common.today");
  if (date.toDateString() === yesterday.toDateString()) return tr("releases.yesterday");
  return date.toLocaleDateString(localeTag(), { weekday: "short", day: "numeric", month: "short", year: date.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}

/** How a release was made, for its line. Studio's own editor (this app inside Studio, the Studio agent) calls with a
 * Studio JWT, which Studio records as `studio-agent` (apps/api/src/hosted/via.ts); to a person both are "studio". */
export function viaLabel(via: string): string {
  return via === "studio-agent" ? "studio" : via;
}

/** The page after a rollback or publish made `live` the live release: a listing that still names the old one (read
 * before the write showed) keeps `live`. */
export function withLive(page: ReleasesPage, live: string | null): ReleasesPage {
  return live && page.live !== live && page.revisions.some((r) => r.id === live) ? { ...page, live } : page;
}

const titleOf = (r: Release) => r.meta?.message || (r.status === "unreadable" ? tr("releases.unreadableRelease") : tr("releases.noMessage"));
const timeOf = (r: Release) => (r.meta ? new Date(r.meta.publishedAt).toLocaleTimeString(localeTag(), { hour: "2-digit", minute: "2-digit" }) : null);

/** `canRollback`: the person has the right to change the live release. A phone says so; the server decides. */
export function Releases({ load: fetchPage, canRollback = true }: { load(cursor: string | null): Promise<ReleasesPage>; canRollback?: boolean }) {
  const ed = useEditor();
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  /** The release the person asked to roll back to, until they answer. */
  const [asked, setAsked] = useState<Release | null>(null);
  const phone = usePill() !== null;
  /** On a phone: the release in the drawer. */
  const [opened, setOpened] = useState<Release | null>(null);
  const [state, setState] = useState<{ live: string | null; rows: Release[]; next: string | null; error?: string; loading: boolean }>({ live: null, rows: [], next: null, loading: true });
  const seq = useRef(0);
  /** `expect`: the release a rollback or publish just made live; until a listing names it, refetch a few times. */
  const load = (cursor: string | null, expect: string | null = null, tries = 0) => {
    const mine = cursor ? seq.current : ++seq.current;
    setState((s) => ({ ...s, ...(expect ? { live: expect } : {}), loading: true, error: undefined }));
    fetchPage(cursor).then(
      (raw) => {
        if (mine !== seq.current) return;
        const page = withLive(raw, expect);
        setState((s) => ({ live: page.live, rows: cursor ? [...s.rows, ...page.revisions] : page.revisions, next: page.nextCursor, loading: false }));
        if (expect && raw.live !== expect && tries < 3) setTimeout(() => mine === seq.current && load(null, expect, tries + 1), 1000 * (tries + 1));
      },
      (e: Error) => {
        if (mine !== seq.current) return;
        setState((s) => ({ ...s, loading: false, error: e.message }));
        // With releases on screen, a failed page is a toast; with none, the section shows the error with Retry.
        if (cursor) toast.error(tr("releases.couldntLoadMoreReleases"), { id: "releases-more", description: e.message });
      },
    );
  };
  useEffect(() => load(null), [fetchPage]);
  // A publish elsewhere in the editor (the draft bar) made a release: show it.
  const tick = useRef(ed.releasesTick);
  useEffect(() => {
    if (tick.current === ed.releasesTick) return;
    tick.current = ed.releasesTick;
    load(null);
  }, [ed.releasesTick]);
  const rollback = async (id: string) => {
    setBusy(id);
    setNote(null);
    try {
      const r = await ed.client.rollback(id, tr("releases.rolledBackTo", { id: id.slice(0, 10) }));
      const done = r.result === "published" ? tr("releases.releaseIsLiveAgain", { id: id.slice(0, 10) }) : tr("releases.thatReleaseIsAlreadyLive");
      setNote(r.purge?.ok === false ? `${done} ${tr("store.purgeWarning")}` : done);
      // The listing may still name the old release for a moment: show the new one live at once, and refetch until it agrees.
      if (r.result === "published") tick.current = ed.releasesTick + 1;
      load(null, r.revision ?? id);
      if (r.result === "published") {
        ed.releasesChanged();
        void ed.refresh().catch(() => {});
      }
    } catch (e) {
      const description = e instanceof Error ? e.message : String(e);
      // Interrupted (nobody can tell whether it went live): not a failure. Show what is live now.
      if (e instanceof CmsError && e.code === "publish_unknown") {
        toast.warning(tr("releases.mayBeLive"), { description });
        load(null);
      } else toast.error(tr("releases.couldNotRollBack"), { description });
    } finally {
      setBusy(null);
    }
  };
  const t = releaseTimeline(state.rows, state.live);
  // A release that went live in the meantime needs no answer, and the question must not come back when another one does.
  const moot = !!asked && asked.id === state.live;
  useEffect(() => {
    if (moot) setAsked(null);
  }, [moot]);
  const openedIsLive = !!opened && opened.id === state.live;
  useEffect(() => {
    if (openedIsLive) setOpened(null);
  }, [openedIsLive]);
  const question: Question | null =
    asked && !moot
      ? {
          title: tr("releases.askTitle"),
          text: tr("releases.askText", { title: asked.meta?.message || asked.id.slice(0, 10), when: asked.meta ? `${dayLabel(dayOf(asked))}, ${timeOf(asked)}` : tr("releases.noDate") }),
          action: tr("releases.rollBack"),
        }
      : null;
  const item = (r: Release, isLive: boolean) => (
    <Item key={r.id} release={r} live={isLive} busy={busy} onRollback={() => setAsked(r)} />
  );
  return (
    <>
      <SectionHeader
        title={tr("editor.releases")}
        description={tr("releases.description")}
        actions={note && <span className="max-w-sm truncate text-xs text-muted-foreground">{note}</span>}
        phone={{ note }}
      />
      <SectionBody
        error={state.rows.length === 0 ? state.error : undefined}
        errorTitle={tr("releases.couldntLoadReleases")}
        onRetry={() => load(null)}
        loading={state.loading && state.rows.length === 0}
        skeleton={<TimelineSkeleton />}
        empty={state.rows.length === 0 && <Empty kind="none" title={tr("releases.noReleasesYet")} body={tr("releases.publishADraftToMakeThe")} />}
      >
        {phone ? (
          <div className="px-4 pt-1 pb-4">
            {state.live && <LiveCard id={state.live} release={t.live} />}
            {t.days.map((g) => (
              <section key={g.day ?? "none"} aria-label={dayLabel(g.day)} className="pt-3">
                <Label>{dayLabel(g.day)}</Label>
                <Group>
                  {g.items.map((r) => (
                    <Row key={r.id} whole onClick={() => setOpened(r)} sub={busy === r.id ? tr("releases.rollingBack") : lineOf(r)} end={<ChevronRight size={18} className="shrink-0 text-muted-foreground" />}>
                      {titleOf(r)}
                    </Row>
                  ))}
                </Group>
              </section>
            ))}
            {state.next && (
              <BigButton quiet disabled={state.loading} onClick={() => load(state.next)} className="mt-4">
                {state.loading ? tr("common.loading") : tr("common.loadMore")}
              </BigButton>
            )}
          </div>
        ) : (
          <div className="px-4 py-4">
            {t.live && <ol aria-label={tr("releases.liveRelease")}>{item(t.live, true)}</ol>}
            {t.days.map((g) => (
              <section key={g.day ?? "none"} aria-label={dayLabel(g.day)}>
                <h2 className="relative py-2 pl-7 text-xs font-medium text-muted-foreground">
                  <span aria-hidden className="absolute top-0 bottom-0 left-[7px] w-px bg-border" />
                  {dayLabel(g.day)}
                </h2>
                <ol>{g.items.map((r) => item(r, false))}</ol>
              </section>
            ))}
            {state.next && (
              <div className="pt-2 pl-7">
                <Button variant="outline" size="sm" disabled={state.loading} onClick={() => load(state.next)}>
                  {state.loading ? tr("common.loading") : tr("common.loadMore")}
                </Button>
              </div>
            )}
          </div>
        )}
      </SectionBody>
      {phone && <ReleaseDrawer release={openedIsLive ? null : opened} live={t.live ? titleOf(t.live) : state.live?.slice(0, 10)} canRollback={canRollback} asked={!!question} busy={busy !== null} onClose={() => setOpened(null)} onRollback={setAsked} />}
      <Ask
        question={question}
        onClose={() => setAsked(null)}
        onYes={() => {
          setOpened(null);
          if (asked) void rollback(asked.id);
        }}
      />
    </>
  );
}

/** "14:40 · via web". `day`: with its day before it. */
const lineOf = (r: Release, day = false) => (r.meta ? tr("releases.via", { day: day ? dayLabel(dayOf(r)) + ", " : "", time: timeOf(r)!, via: viaLabel(r.meta.via) }) : r.id);

const LIVE_CARD = "flex min-h-26 flex-col items-start justify-center gap-0.5 rounded-[18px] p-4";

/** What visitors see now, on a phone. `release` null: it is not in the part of the list that is loaded. */
function LiveCard({ id, release: r }: { id: string; release: Release | null }) {
  return (
    <section aria-label={tr("releases.liveRelease")} className={cn(LIVE_CARD, "bg-success/10")}>
      <Badge size="sm" variant="success" className="mb-1">
        {tr("common.live")}
      </Badge>
      <b className="text-[19px] leading-6 font-semibold [overflow-wrap:anywhere]">{r ? titleOf(r) : id.slice(0, 10)}</b>
      <span className="text-[15px] leading-5 text-foreground/75">{r ? lineOf(r, true) : tr("releases.identifier")}</span>
    </section>
  );
}

/** One release on a phone: what is known about it, and Roll back, which asks first. */
function ReleaseDrawer({ release: r, live, canRollback, asked, busy, onClose, onRollback }: { release: Release | null; live: string | undefined; canRollback: boolean; asked: boolean; busy: boolean; onClose(): void; onRollback(r: Release): void }) {
  useFocusBack(!!r);
  return (
    <PillOver open={!!r} onClose={onClose} title={r ? titleOf(r) : ""} subtitle={r?.meta ? lineOf(r, true) : undefined} size="fit">
      {r && (
        <>
          <Facts
            items={[
              [tr("releases.identifier"), <code key="id" className="font-mono text-[15px]">{r.id.slice(0, 10)}</code>],
              ...(live ? ([[tr("calendar.liveNow"), live]] as [string, string][]) : []),
            ]}
          />
          {r.status === "unreadable" || !canRollback ? (
            <p className="px-1 pt-3 pb-1 text-[15px] leading-[21px] text-muted-foreground">{tr(r.status === "unreadable" ? "releases.unreadableNoRollBack" : "releases.noRightToRollBack")}</p>
          ) : (
            // The question opens and closes over this button, under the same finger.
            <Settled at={`${r.id} ${asked}`}>
              <BigButton disabled={busy} onClick={() => onRollback(r)}>
                {tr("releases.rollBack")}
              </BigButton>
            </Settled>
          )}
        </>
      )}
    </PillOver>
  );
}

/** One release on the line: a dot, title over "time · via studio", the short id, and Roll back. Roll back shows on
 * hover or focus; it stays in the tab order, so the keyboard always reaches it (and touch screens always show it). */
function Item({ release: r, live, busy, onRollback }: { release: Release; live: boolean; busy: string | null; onRollback(): void }) {
  const canRollback = !live && r.status !== "unreadable";
  return (
    <li className={cn("group relative flex min-h-14 items-center gap-3 py-2.5 pl-7", live && "mb-1 rounded-lg bg-success/5 pr-3")}>
      <span aria-hidden className={cn("absolute left-[7px] w-px bg-border", live ? "top-1/2 bottom-0" : "top-0 bottom-0")} />
      <span
        aria-hidden
        className={cn(
          "absolute top-1/2 left-[3px] size-[9px] -translate-y-1/2 rounded-full border-2 border-background",
          live ? "bg-success ring-4 ring-success/15" : "bg-muted-foreground/40",
        )}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm font-medium text-foreground">{titleOf(r)}</span>
          {live && <Badge size="sm" variant="success">{tr("common.live")}</Badge>}
        </span>
        <span className="truncate text-xs text-muted-foreground">{lineOf(r, live)}</span>
      </div>
      <code className="hidden shrink-0 font-mono text-xs text-muted-foreground sm:block">{r.id.slice(0, 10)}</code>
      {canRollback && (
        <Button
          variant="outline"
          size="xs"
          disabled={busy !== null}
          className={cn(
            "shrink-0 transition-opacity [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-focus-within:opacity-100 [@media(hover:hover)]:focus-visible:opacity-100",
            busy === r.id && "opacity-100",
          )}
          aria-label={tr("releases.rollBackTo", { title: titleOf(r) })}
          onClick={onRollback}
        >
          {busy === r.id ? tr("releases.rollingBack") : tr("releases.rollBack")}
        </Button>
      )}
    </li>
  );
}

/** The loading timeline, in the boxes of the loaded one: the live release, then a day heading and its releases. */
function TimelineSkeleton() {
  if (usePill() !== null)
    return (
      <div aria-busy="true" aria-label={tr("releases.loading")} className="px-4 pt-1 pb-4">
        <div className={cn(LIVE_CARD, "gap-2.5 bg-muted/60")}>
          <Skeleton className="h-4 w-14 rounded-full" />
          <Skeleton className="h-4 w-44 max-w-full" />
          <Skeleton className="h-3 w-32" />
        </div>
        <Label>
          <Skeleton className="my-[3px] h-[12px] w-20" />
        </Label>
        <Group>
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="flex h-13 flex-col justify-center gap-2 px-3.5">
              <Skeleton className="h-3.5 w-2/5" />
              <Skeleton className="h-3 w-24" />
            </div>
          ))}
        </Group>
      </div>
    );
  const row = (i: number, live: boolean) => (
    <div key={i} className={cn("relative flex min-h-14 items-center gap-3 py-2.5 pl-7", live && "mb-1 rounded-lg bg-muted/50 pr-3")}>
      <span aria-hidden className={cn("absolute left-[7px] w-px bg-border", live ? "top-1/2 bottom-0" : "top-0 bottom-0")} />
      <Skeleton className="absolute top-1/2 left-[3px] size-[9px] -translate-y-1/2 rounded-full" />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <Skeleton className="h-3.5" style={{ width: `${64 + ((i * 37) % 60)}px` }} />
        <Skeleton className="h-3 w-28" />
      </div>
      <Skeleton className="hidden h-3 w-8 sm:block" />
      {!live && <span className="hidden w-[76px] shrink-0 sm:block" />}
    </div>
  );
  return (
    <div aria-busy="true" aria-label={tr("releases.loading")} className="px-4 py-4">
      {row(0, true)}
      <div className="relative flex h-8 items-center pl-7">
        <span aria-hidden className="absolute top-0 bottom-0 left-[7px] w-px bg-border" />
        <Skeleton className="h-3 w-16" />
      </div>
      {[1, 2, 3, 4].map((i) => row(i, false))}
    </div>
  );
}

/** Releases before the site opens: its header and the loading timeline. */
export function ReleasesSkeleton() {
  return (
    <>
      <SectionHeader title={tr("editor.releases")} description={tr("releases.description")} />
      <SectionBody loading skeleton={<TimelineSkeleton />} />
    </>
  );
}
