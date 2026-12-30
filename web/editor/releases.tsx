// Releases: the published versions of the site as one table (Release, Who and when, Status), newest first, the design
// of Studio's Releases tab (decocms/studio#8550). The live release has a green dot and the Live badge. A row opens in
// place to its note, who published it and when. Every other readable release has Roll back as a button on its row,
// after a question: it changes the live site at once. On a phone the live release is a card, and a row opens a drawer
// that has Roll back: away from the finger that scrolls.
import { localeTag, tr } from "@/i18n/use-t.ts";
import { toast } from "sonner";
import { Badge } from "@decocms/ui/components/badge.tsx";
import { Button } from "@decocms/ui/components/button.tsx";
import { Skeleton } from "@decocms/ui/components/skeleton.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { Card } from "@decocms/ui/components/card.tsx";
import { ArrowLeft, ChevronRight, File02 } from "@untitledui/icons";
import { useEffect, useRef, useState } from "react";
import type { Release } from "../../src/studio";
import { Empty } from "./empty";
import { useEditor } from "./store";
import { CmsError } from "./cms";
import { Ask, type Question } from "./ui/ask";
import { Settled } from "./ui/settled";
import { SectionBody, SectionHeader } from "./ui/section";
import { BigButton, Facts, Group, Label, PillOver, Row, usePill } from "./pill";
import { timeAgo } from "./hosting-data";
import { useMonitorTransport } from "./monitor";
import { authorLabel, usePeople, type Person } from "./people";
import { useReleasesLink } from "./settings-link";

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

/** A release's title: the first line of its message (the rest is its note). */
const titleOf = (r: Release) => r.meta?.message?.split("\n")[0]?.trim() || (r.status === "unreadable" ? tr("releases.unreadableRelease") : tr("releases.noMessage"));

/** The lines of a release's message after its title: what a publish wrote about the change, one per line. */
export function noteLines(message: string | null | undefined): string[] {
  return (message ?? "")
    .split("\n")
    .slice(1)
    .map((line) => line.replace(/^\s*[-*•]\s*/, "").trim())
    .filter(Boolean);
}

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
  /** On a desktop: the row open in place. */
  const [openId, setOpenId] = useState<string | null>(null);
  // Who published each release: the org's members (shared and kept for 5 minutes).
  const people = usePeople(useMonitorTransport());
  const link = useReleasesLink();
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
  const showRow = (id: string) => {
    setOpenId(id);
    requestAnimationFrame(() => document.getElementById(`release-${id}`)?.scrollIntoView?.({ block: "nearest", behavior: "smooth" }));
  };
  return (
    <>
      <SectionHeader
        title={tr("editor.releases")}
        description={tr("releases.description")}
        actions={
          (note || link?.back) && (
            <>
              {note && <span className="max-w-sm truncate text-xs text-muted-foreground">{note}</span>}
              {link?.back && (
                <Button variant="outline" size="sm" onClick={link.back}>
                  <ArrowLeft size={14} /> {tr("common.back")}
                </Button>
              )}
            </>
          )
        }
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
          <div className="flex flex-col gap-3 px-4 py-4">
            {/* The live release is further back than the part of the list that is loaded: say which one it is. */}
            {state.live && !t.live && (
              <p aria-label={tr("releases.liveRelease")} className="flex items-center gap-2 text-xs text-muted-foreground">
                <span aria-hidden className="size-2 shrink-0 rounded-full bg-success" />
                {tr("calendar.liveNow")}: <code className="font-mono">{state.live.slice(0, 10)}</code>
              </p>
            )}
            <Card size="flush" className="gap-0 overflow-hidden">
              <div aria-hidden className={cn(ROW_GRID, "border-b border-border px-4 py-2 text-[11px] font-medium tracking-wide text-muted-foreground uppercase")}>
                <span className="pl-6">{tr("releases.colRelease")}</span>
                <span>{tr("releases.colWho")}</span>
                <span>{tr("releases.colStatus")}</span>
                <span />
              </div>
              <ul aria-label={tr("editor.releases")} className="divide-y divide-border">
                {state.rows.map((r) => (
                  <TableRow
                    key={r.id}
                    release={r}
                    live={r.id === state.live}
                    open={openId === r.id}
                    busy={busy}
                    canRollback={canRollback}
                    people={people}
                    original={reapplyOf(r) ? (state.rows.find((o) => o.id === reapplyOf(r)) ?? null) : null}
                    onToggle={() => setOpenId((o) => (o === r.id ? null : r.id))}
                    onShow={showRow}
                    onRollback={() => setAsked(r)}
                  />
                ))}
              </ul>
            </Card>
            {state.next && (
              <div className="flex justify-center pt-1">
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

/** Release, who and when, status, action: the table's columns. */
const ROW_GRID = "grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)_5.5rem_7.5rem] items-center gap-4";

/** The release a release was made from (a roll-forward copies another one's content), if its record says. */
const reapplyOf = (r: Release): string | null => r.meta?.reapplyOf ?? null;

/** One release in the table: a dot and its title (the whole row opens it in place), who published it and when, the
 * Live badge, and Roll back, which asks first. Open: its note, and who published it with the full date. */
function TableRow({
  release: r,
  live,
  open,
  busy,
  canRollback,
  people,
  original,
  onToggle,
  onShow,
  onRollback,
}: {
  release: Release;
  live: boolean;
  open: boolean;
  busy: string | null;
  canRollback: boolean;
  people: Map<string, Person>;
  original: Release | null;
  onToggle(): void;
  onShow(id: string): void;
  onRollback(): void;
}) {
  if (r.status === "unreadable" || !r.meta)
    return (
      <li id={`release-${r.id}`} data-release={r.id} className={cn(ROW_GRID, "px-4 py-3")} title={tr("releases.unreadableNoRollBack")}>
        <span className="flex min-w-0 items-center gap-2 pl-[22px]">
          <span aria-hidden className="size-2 shrink-0 rounded-full bg-muted-foreground/30" />
          <span className="truncate text-sm text-muted-foreground">{titleOf(r)}</span>
        </span>
      </li>
    );
  const author = authorLabel(r.meta.author, people);
  const who = [author, timeAgo(r.meta.publishedAt)].filter(Boolean).join(" · ");
  const by = [author, lineOf(r, true)].filter(Boolean).join(" · ");
  const sameAs = original?.meta ? tr("releases.sameContentAs", { when: `${dayLabel(dayOf(original))}, ${timeOf(original)}` }) : null;
  const body = noteLines(r.meta.message);
  const rollable = !live && canRollback;
  return (
    <li id={`release-${r.id}`} data-release={r.id} data-live={live || undefined}>
      <div className={cn(ROW_GRID, "relative px-4 py-3 transition-colors hover:bg-muted/50", open && "bg-muted/30", live && "bg-success/5")}>
        {/* The id is developer detail: a tooltip, never on screen. */}
        <div className="flex min-w-0 items-center gap-2" title={r.id.slice(0, 10)}>
          <ChevronRight size={14} aria-hidden className={cn("shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
          <span aria-hidden className={cn("size-2 shrink-0 rounded-full", live ? "bg-success ring-4 ring-success/15" : "bg-muted-foreground/40")} />
          <div className="min-w-0">
            {/* The whole row is this button (its ::after covers the row); Roll back sits above it. */}
            <button
              type="button"
              aria-expanded={open}
              onClick={onToggle}
              className="block max-w-full truncate text-left text-sm font-medium text-foreground after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
            >
              {titleOf(r)}
            </button>
            {sameAs && <p className="truncate text-xs text-muted-foreground">{sameAs}</p>}
          </div>
        </div>
        <span className="truncate text-xs text-muted-foreground">{who}</span>
        <span>
          {live && (
            <Badge size="sm" variant="success">
              {tr("common.live")}
            </Badge>
          )}
        </span>
        <span className="flex justify-end">
          {rollable && (
            <Button variant="outline" size="sm" className="relative" disabled={busy !== null} aria-label={tr("releases.rollBackTo", { title: titleOf(r) })} onClick={onRollback}>
              {busy === r.id ? tr("releases.rollingBack") : tr("releases.rollBack")}
            </Button>
          )}
        </span>
      </div>
      {open && (
        <div data-release-details className="grid gap-6 border-t border-border bg-muted/30 px-4 py-4 pl-12 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <section className="flex min-w-0 flex-col gap-2">
            <h3 className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">{tr("releases.note")}</h3>
            {body.length > 0 ? (
              <ul className="flex flex-col gap-1.5">
                {body.map((line, i) => (
                  // Note lines can repeat; their order is their identity.
                  <li key={i} className="flex items-center gap-2 rounded-lg border border-border bg-background px-3 py-2 text-sm">
                    <File02 size={14} className="shrink-0 text-muted-foreground" />
                    <span className="min-w-0 truncate">{line}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">{tr("releases.noNote")}</p>
            )}
            {sameAs && original && (
              <button type="button" className="w-fit text-left text-xs text-muted-foreground underline-offset-2 hover:underline" onClick={() => onShow(original.id)}>
                {sameAs}
              </button>
            )}
          </section>
          <section className="flex min-w-0 flex-col gap-2">
            <h3 className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">{tr("releases.publishedBy")}</h3>
            <p className="text-sm">{by}</p>
            {!live && !canRollback && <p className="text-xs text-muted-foreground">{tr("releases.noRightToRollBack")}</p>}
          </section>
        </div>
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
  return (
    <div aria-busy="true" aria-label={tr("releases.loading")} className="px-4 py-4">
      <Card size="flush" className="gap-0 overflow-hidden">
        <div className={cn(ROW_GRID, "border-b border-border px-4 py-2.5")}>
          <Skeleton className="ml-6 h-2.5 w-14" />
          <Skeleton className="h-2.5 w-20" />
          <Skeleton className="h-2.5 w-12" />
          <span />
        </div>
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className={cn(ROW_GRID, "border-b border-border px-4 py-3 last:border-b-0")}>
            <div className="flex min-w-0 items-center gap-2">
              <span className="w-3.5 shrink-0" />
              <Skeleton className="size-2 shrink-0 rounded-full" />
              <Skeleton className="h-3.5" style={{ width: `${96 + ((i * 37) % 80)}px` }} />
            </div>
            <Skeleton className="h-3 w-28" />
            <span>{i === 0 && <Skeleton className="h-5 w-10 rounded-full" />}</span>
            <span className="flex justify-end">{i > 0 && <Skeleton className="h-8 w-20 rounded-md" />}</span>
          </div>
        ))}
      </Card>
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
