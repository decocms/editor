// The Publish dialog, as Studio's (apps/web/src/components/thread/repository/publish-dialog.tsx and
// cms-publish-{frame,change-card,compare}.tsx): the selected change compared live vs draft on the left (side by side,
// before, after, code), the change list with discards, the release note and Publish on the right.
import { localeTag, tr, trn } from "@/i18n/use-t.ts";
import { Button, buttonVariants } from "@decocms/ui/components/button.tsx";
import { Dialog, DialogContent, DialogTitle } from "@decocms/ui/components/dialog.tsx";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@decocms/ui/components/alert-dialog.tsx";
import { Input } from "@decocms/ui/components/input.tsx";
import { Spinner } from "@decocms/ui/components/spinner.tsx";
import { Tabs, TabsList, TabsTrigger } from "@decocms/ui/components/tabs.tsx";
import { Textarea } from "@decocms/ui/components/textarea.tsx";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@decocms/ui/components/tooltip.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { CheckCircle, Eye, File06, Globe01, LayoutAlt01, LinkExternal01, Monitor01, Phone01, Plus, Trash01 } from "@untitledui/icons";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import type { LiveMeta } from "@/components/sections-editor/resolve-schema";
import { blockLabel, CmsError, type Change, type ChangesGetResult, type ContentIndex } from "./cms";
import { EDITOR_BACKEND, editorFlowError, reportEditorFlow } from "./perf";
import { useMonitorTransport } from "./monitor";
import { authorLabel, usePeople } from "./people";
import { useFocus, type PublishEnd } from "./focus";
import { useEditor } from "./store";

/** Studio's MAX_TITLE_LENGTH for the release note. */
export const MAX_NOTE = 200;

export type ChangeStatus = "new" | "edited" | "removed";

export interface PublishChange {
  name: string;
  label: string;
  kind: "page" | "block";
  status: ChangeStatus;
  /** A page's path (`/`, `/p/:slug`), from the index. */
  pagePath: string | null;
}

/** The draft's changes as Studio's cards: pages first (by path), then blocks. The index has no entry for a block the
 * draft deletes: its type, path and name come from its live body (`sides`), once that is read. */
export function publishChanges(changes: Record<string, Change>, index: ContentIndex | null, meta: LiveMeta | null, sides: Record<string, Sides> = {}): { pages: PublishChange[]; blocks: PublishChange[] } {
  const pageTypes = new Set(Object.keys(meta?.manifest?.blocks?.pages ?? {}));
  if (pageTypes.size === 0) pageTypes.add("page");
  const pages: PublishChange[] = [];
  const blocks: PublishChange[] = [];
  for (const [name, c] of Object.entries(changes)) {
    const before = c.kind === "delete" ? sides[name]?.before : null;
    const text = (v: unknown) => (typeof v === "string" ? v : undefined);
    const m = index?.entries[name]?.meta ?? (before ? { type: text(before.__resolveType), path: text(before.path) } : undefined);
    const isPage = (!!m?.type && pageTypes.has(m.type)) || (!m?.type && name.startsWith("pages-"));
    const status: ChangeStatus = c.kind === "delete" ? "removed" : c.baseVersion ? "edited" : "new";
    const change: PublishChange = { name, label: blockLabel(name, before ?? undefined), kind: isPage ? "page" : "block", status, pagePath: isPage ? (m?.path ?? null) : null };
    (isPage ? pages : blocks).push(change);
  }
  pages.sort((a, b) => (a.pagePath === "/" ? -1 : b.pagePath === "/" ? 1 : (a.pagePath ?? "").localeCompare(b.pagePath ?? "")));
  blocks.sort((a, b) => a.label.localeCompare(b.label));
  return { pages, blocks };
}

function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return tr("publishDialog.and", { first: names.slice(0, -1).join(", "), last: names[names.length - 1] });
}
function listNames(names: string[]): string {
  return names.length <= 3 ? joinNames(names) : tr("publishDialog.andMore", { names: names.slice(0, 3).join(", "), count: names.length - 3 });
}

/** Studio's buildAutoNote: "Updated Home, added the Sale page and changed Footer". */
export function autoNote({ pages, blocks }: { pages: PublishChange[]; blocks: PublishChange[] }): string {
  const seg: string[] = [];
  const by = (s: ChangeStatus) => pages.filter((p) => p.status === s).map((p) => p.label);
  const edited = by("edited");
  const added = by("new");
  const removed = by("removed");
  if (edited.length) seg.push(tr("publishDialog.updated", { names: listNames(edited) }));
  if (added.length) seg.push(trn("publishDialog.addedPages", added.length, { names: listNames(added) }));
  if (removed.length) seg.push(trn("publishDialog.removedPages", removed.length, { names: listNames(removed) }));
  if (blocks.length) seg.push(tr("publishDialog.changed", { names: listNames(blocks.map((b) => b.label)) }));
  if (!seg.length) return "";
  const note = joinNames(seg);
  return (note.charAt(0).toUpperCase() + note.slice(1)).slice(0, MAX_NOTE);
}

type Sides = ChangesGetResult["entries"][string];

/** How much changed, as counts (Studio's publishChangeDigest): sections that differ and other fields that differ. */
export function changeDigest(change: PublishChange, sides: Sides | undefined): string[] {
  if (!sides) return [];
  const before = sides.before ?? {};
  const after = sides.after ?? {};
  const sectionsOf = (b: Record<string, unknown>) => (Array.isArray(b.sections) ? (b.sections as unknown[]) : null);
  if (change.status === "new" && change.kind === "page") {
    const n = sectionsOf(after)?.length ?? 0;
    return [n === 1 ? tr("publishDialog.newPageWith1Section") : tr("publishDialog.newPageWithSections", { count: n })];
  }
  if (change.status !== "edited") return [];
  const lines: string[] = [];
  const bs = sectionsOf(before);
  const as = sectionsOf(after);
  if (bs || as) {
    const a = as ?? [];
    const b = bs ?? [];
    let n = 0;
    for (let i = 0; i < Math.max(a.length, b.length); i++) if (JSON.stringify(a[i]) !== JSON.stringify(b[i])) n++;
    if (n) lines.push(n === 1 ? tr("publishDialog.1SectionChanged") : tr("publishDialog.sectionsChanged", { count: n }));
  }
  let fields = 0;
  let settings = false;
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (k === "sections" || JSON.stringify(before[k]) === JSON.stringify(after[k])) continue;
    if (change.kind === "page") settings = true;
    else fields++;
  }
  if (fields) lines.push(fields === 1 ? tr("publishDialog.1FieldChanged") : tr("publishDialog.fieldsChanged", { count: fields }));
  if (settings) lines.push(tr("publishDialog.pageSettingsChanged"));
  return lines;
}

/** Whether the site's settings name a preview address (preview server, else the legacy production address). Without
 * one the editor previews on the live release, which can't show a before/after, so Publish lists the changes alone. */
export function previewFromSettings(s: { previewServerUrl?: string | null; productionUrl?: string | null } | null | undefined): boolean {
  return !!(s?.previewServerUrl?.trim() || s?.productionUrl?.trim());
}

export function PublishDialog({ open, onOpenChange }: { open: boolean; onOpenChange(v: boolean): void }) {
  const lock = useRef(false);
  return (
    <Dialog open={open} onOpenChange={(v) => (v || !lock.current) && onOpenChange(v)}>
      <DialogContent
        data-fs-editor-publish=""
        aria-describedby={undefined}
        className="flex h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-none md:h-[calc(100dvh-6rem)] md:w-[calc(100vw-6rem)] md:flex-row"
        closeButtonClassName="top-3.5 right-3.5"
      >
        <DialogTitle className="sr-only">{tr("common.publish")}</DialogTitle>
        {open && <PublishBody lock={lock} onOpenChange={onOpenChange} />}
      </DialogContent>
    </Dialog>
  );
}

const REVIEW_PANE = "flex h-[45%] min-h-0 min-w-0 shrink-0 md:h-auto md:flex-1";

/** The draft's changes and what a person does with them: read, discard, name, publish. The dialog and the phone's panels
 * (web/editor/phone-review.tsx) show the same. `lock`: true while a publish runs. */
export function usePublish(lock: RefObject<boolean>) {
  const ed = useEditor();
  const shared = useFocus();
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => void (here.current = false);
  }, []);
  const draftName = ed.draft?.name ?? null;
  const [sides, setSides] = useState<Record<string, Sides>>({});
  const summary = publishChanges(ed.changes ?? {}, ed.index, ed.meta, sides);
  const changes = [...summary.pages, ...summary.blocks];
  const count = changes.length;
  const [sidesPending, setSidesPending] = useState(true);
  const [discarding, setDiscarding] = useState(false);
  const [own, setPublishing] = useState(false);
  const publishing = own || shared.publishing !== null;
  const [failure, setFailure] = useState<{ message: string } | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [lastPublished, setLastPublished] = useState<{ when: string; author: string } | null>(null);
  const people = usePeople(useMonitorTransport());
  const namesKey = changes.map((c) => `${c.name}@${ed.changes?.[c.name]?.version}`).join("|");
  // Another try after a failure keeps the note, also when the phone was turned meanwhile; other changes, or another
  // draft, start with their own.
  const of = `${draftName}#${namesKey}`;
  const tried = shared.outcome?.kind !== "done" && shared.outcome?.of === of ? shared.outcome.note : null;
  const [editedNote, setEditedNote] = useState<string | null>(null);
  const note = editedNote ?? tried ?? autoNote(summary);
  // The changes as the draft has them now (also other people's): nothing reads them on a timer.
  useEffect(() => {
    void ed.refresh().catch(() => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Both sides of every change (changes.get, 20 names a call), for the sub-lines and the Code tab.
  useEffect(() => {
    if (!draftName || !changes.length) return setSidesPending(false);
    let live = true;
    setSidesPending(true);
    const names = changes.map((c) => c.name);
    const chunks: string[][] = [];
    for (let i = 0; i < names.length; i += 20) chunks.push(names.slice(i, i + 20));
    Promise.all(chunks.map((n) => ed.client.changesGet(draftName, n)))
      .then((rs) => live && setSides(Object.assign({}, ...rs.map((r) => r.entries))))
      .catch(() => {})
      .finally(() => live && setSidesPending(false));
    return () => {
      live = false;
    };
  }, [draftName, namesKey]);

  useEffect(() => {
    let live = true;
    ed.client.releases(null).then(
      (r) => {
        const m = r.revisions.find((x) => x.id === r.live)?.meta ?? r.revisions[0]?.meta;
        if (live && m) setLastPublished({ when: relativeTime(m.publishedAt), author: m.author });
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [ed.client]);

  const discard = async (names: string[]) => {
    setDiscarding(true);
    try {
      await ed.discardChanges(names);
    } catch (e) {
      setFailure({ message: e instanceof Error ? e.message : String(e) });
    } finally {
      setDiscarding(false);
    }
  };
  const publish = async (): Promise<void> => {
    // One at a time, whichever layout started it (web/editor/focus.tsx).
    if (lock.current || !shared.beginPublish(count)) return;
    const sent = note.trim();
    let end: PublishEnd = { kind: "failed", message: "", note: sent, of };
    // The `publish` flow (perf.ts): the click until it settled.
    const startedAt = performance.now();
    const flowProps = { mode: "hosted", backend: EDITOR_BACKEND };
    setPublishing(true);
    lock.current = true;
    setFailure(null);
    try {
      const { revision, purgeFailed, timing } = await ed.publish(sent || autoNote(summary) || tr("common.publish"));
      reportEditorFlow("publish", "ok", startedAt, { ...flowProps, ...timing, published: !!revision });
      const message = `${revision ? tr("publishDialog.publishedRelease", { revision: revision.slice(0, 10) }) : tr("publishDialog.nothingNewToPublish")}${purgeFailed ? ` ${tr("store.purgeWarning")}` : ""}`;
      setDone(message);
      end = { kind: "done", message, note: "", of };
    } catch (e) {
      // A publish refused over blocks live changed asks the person about each one (the conflict dialog).
      const asks = e instanceof CmsError && e.code === "publish_conflict";
      reportEditorFlow("publish", asks ? "needs_input" : "error", startedAt, { ...flowProps, ...(asks ? {} : editorFlowError(e)) });
      const message = e instanceof Error ? e.message : String(e);
      setFailure({ message });
      // Cut off, or the answer never arrived (publish_unknown): it may be live.
      end = asks ? { kind: "conflict" } : { kind: e instanceof CmsError && e.code === "publish_unknown" ? "unsure" : "failed", message, note: sent, of };
    } finally {
      lock.current = false;
      setPublishing(false);
      shared.endPublish(end, here.current);
    }
  };

  const title = count === 0 ? tr("common.publish") : count === 1 ? tr("publishDialog.publish1Change") : tr("publishDialog.publishChanges", { count });
  const lastBy = lastPublished ? authorLabel(lastPublished.author, people) : null;
  const subLine = lastPublished ? (lastBy ? tr("publishDialog.lastPublishedBy", { when: lastPublished.when, name: lastBy }) : tr("publishDialog.lastPublished", { when: lastPublished.when })) : null;
  const busy = publishing || discarding;
  return { ed, summary, changes, count, sides, sidesPending, discard, note, setEditedNote, publish, publishing, busy, discarding, failure, done, title, subLine };
}

function PublishBody({ lock, onOpenChange }: { lock: RefObject<boolean>; onOpenChange(v: boolean): void }) {
  const { ed, summary, changes, count, sides, sidesPending, discard, note, setEditedNote, publish, publishing, busy, discarding, failure, done, title, subLine } = usePublish(lock);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [discardAll, setDiscardAll] = useState(false);
  const selected = changes.find((c) => c.name === activeId) ?? changes[0] ?? null;

  const group = (label: string, list: PublishChange[]) =>
    list.length === 0 ? null : (
      <div className="space-y-1.5">
        <div className="px-0.5 text-2xs font-medium text-muted-foreground">{label}</div>
        {list.map((c) => (
          <ChangeCard
            key={c.name}
            change={c}
            subLines={changeDigest(c, sides[c.name])}
            bodyPending={sidesPending}
            selected={selected?.name === c.name}
            onSelect={() => setActiveId(c.name)}
            confirming={confirmingId === c.name}
            onConfirmingChange={(v) => setConfirmingId(v ? c.name : null)}
            onDiscard={() => void discard([c.name])}
            busy={busy}
          />
        ))}
      </div>
    );

  const body = done ? (
    <div className="flex flex-col items-center gap-1 px-4 py-10 text-center">
      <CheckCircle className="mb-1 size-5 text-success" />
      <p className="text-sm font-medium">{tr("common.published")}</p>
      <p className="text-xs text-muted-foreground">{done}</p>
    </div>
  ) : count === 0 ? (
    <div className="flex flex-col items-center gap-1 py-10 text-center">
      <CheckCircle className="mb-1 size-5 text-success" />
      <p className="text-sm font-medium">{tr("publishDialog.everythingIsPublished")}</p>
      <p className="text-xs text-muted-foreground">{tr("publishDialog.yourLatestChangesAreAlreadyLive")}</p>
    </div>
  ) : (
    <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 pt-3 pb-2 [scrollbar-width:thin]">
      {group(tr("publishDialog.pages"), summary.pages)}
      {group(tr("publishDialog.blocks"), summary.blocks)}
    </div>
  );

  const pane = !ed.previewFromSettings ? null : selected && !done ? (
    <div className={cn(REVIEW_PANE, "relative")}>
      <div className="absolute inset-0 flex">
        <PublishCompare key={`${selected.name} ${selected.pagePath}`} change={selected} sides={sides[selected.name]} sidesPending={sidesPending} />
      </div>
    </div>
  ) : (
    <div className={cn(REVIEW_PANE, "bg-muted/40")} />
  );

  return (
    <>
      {pane}
      <div className={cn("flex min-h-0 w-full flex-1 flex-col", pane && "max-md:border-t md:w-[380px] md:flex-none md:shrink-0 md:border-l")}>
        <div className="flex min-h-0 flex-1 flex-col" data-publish-state={sidesPending ? "manifest" : "ready"}>
          <div className="space-y-0.5 px-4 py-3 pr-12">
            <div className="flex items-center gap-2 text-sm font-medium">
              <Globe01 className="size-4 shrink-0 text-muted-foreground" />
              <span className="truncate">{title}</span>
              {count > 1 && !done && (
                <button
                  type="button"
                  className="ml-auto shrink-0 text-2xs text-muted-foreground transition-colors hover:text-destructive disabled:opacity-50"
                  onClick={() => setDiscardAll(true)}
                  disabled={busy}
                >
                  {tr("publishDialog.discardAll")}
                </button>
              )}
            </div>
            {subLine && <div className="pl-6 text-xs text-muted-foreground">{subLine}</div>}
          </div>
          <div className="border-t" />
          <div className="flex min-h-0 flex-1 flex-col">
            {body}
            {count > 0 && !done && (
              <div className="space-y-1.5 border-t px-4 py-3">
                <span className="text-sm font-medium">{tr("publishDialog.releaseNote")}</span>
                <Textarea
                  value={note}
                  onChange={(e) => setEditedNote(e.target.value)}
                  placeholder={tr("publishDialog.describeThisUpdate")}
                  rows={2}
                  maxLength={MAX_NOTE}
                  className="resize-none text-sm"
                  disabled={publishing}
                />
              </div>
            )}
          </div>
          <div className="border-t" />
          <div className="space-y-2 px-4 py-3">
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={() => ed.draft?.previewUrl && window.open(ed.draft.previewUrl, "_blank", "noopener,noreferrer")} disabled={!ed.draft?.previewUrl}>
                <Eye className="size-4" />
                {tr("publishDialog.openPreview")}
              </Button>
              {done ? (
                <Button type="button" variant="outline" className="flex-1" onClick={() => onOpenChange(false)}>
                  {tr("common.close")}
                </Button>
              ) : (
                <Button type="button" variant="brand" className="flex-1" onClick={() => void publish()} disabled={busy || count === 0}>
                  {publishing && <Spinner className="size-4 motion-reduce:animate-none" />}
                  {publishing ? tr("publishDialog.publishing") : title}
                </Button>
              )}
            </div>
            {failure && <p className="text-xs text-destructive">{failure.message}</p>}
          </div>
        </div>
      </div>
      <AlertDialog open={discardAll} onOpenChange={setDiscardAll}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{tr("publishDialog.discardAllChanges")}</AlertDialogTitle>
            <AlertDialogDescription>{tr("publishDialog.thisCantBeUndone")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{tr("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void discard(changes.map((c) => c.name))} disabled={discarding} className={cn(buttonVariants({ variant: "destructive" }))}>
              {tr("publishDialog.discardAll")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function relativeTime(iso: string): string {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (Number.isNaN(s)) return "";
  const rtf = new Intl.RelativeTimeFormat(localeTag(), { numeric: "auto" });
  if (s < 60) return rtf.format(-Math.round(s), "second");
  if (s < 3600) return rtf.format(-Math.round(s / 60), "minute");
  if (s < 86400) return rtf.format(-Math.round(s / 3600), "hour");
  return rtf.format(-Math.round(s / 86400), "day");
}

export const STATUS_LABEL: Record<ChangeStatus, string> = { get new() {
      return tr("common.new");
    }, get edited() {
      return tr("publishDialog.edited");
    }, get removed() {
      return tr("publishDialog.removed");
    } };

function ChangeCard({
  change,
  subLines,
  bodyPending,
  selected,
  onSelect,
  confirming,
  onConfirmingChange,
  onDiscard,
  busy,
}: {
  change: PublishChange;
  subLines: string[];
  bodyPending: boolean;
  selected: boolean;
  onSelect(): void;
  confirming: boolean;
  onConfirmingChange(v: boolean): void;
  onDiscard(): void;
  busy: boolean;
}) {
  const Icon = change.kind === "block" ? LayoutAlt01 : File06;
  const detail = change.kind === "page" ? change.pagePath : tr("publishDialog.globalSection");
  return (
    <div
      className={cn("cursor-pointer rounded-lg border bg-card px-3 py-2.5 transition-colors hover:bg-accent", selected && "border-foreground/30 bg-accent")}
      data-change-id={change.name}
      onClick={onSelect}
    >
      <div className="flex items-center gap-2.5">
        <span title={STATUS_LABEL[change.status]} className="flex shrink-0">
          <Icon className={cn("size-4", change.status === "new" && "text-brand", change.status === "edited" && "text-warning", change.status === "removed" && "text-destructive")} />
        </span>
        <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left" aria-pressed={selected}>
          <span className="truncate text-sm font-medium">{change.label}</span>
          {detail && <span className="truncate text-xs text-muted-foreground">{detail}</span>}
        </button>
        {confirming ? (
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              className="text-xs text-muted-foreground hover:text-foreground"
              onClick={(e) => {
                e.stopPropagation();
                onConfirmingChange(false);
              }}
            >
              {tr("common.cancel")}
            </button>
            <button
              type="button"
              className="text-xs font-medium text-destructive disabled:opacity-50"
              disabled={busy}
              onClick={(e) => {
                e.stopPropagation();
                onConfirmingChange(false);
                onDiscard();
              }}
            >
              {tr("publishDialog.discard")}
            </button>
          </div>
        ) : (
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost-destructive"
                  size="icon-xs"
                  aria-label={tr("publishDialog.discard")}
                  className="shrink-0 disabled:pointer-events-auto"
                  disabled={busy}
                  onClick={(e) => {
                    e.stopPropagation();
                    onConfirmingChange(true);
                  }}
                >
                  <Trash01 className="size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{tr("publishDialog.discard")}</TooltipContent>
            </Tooltip>
          </TooltipProvider>
        )}
      </div>
      {subLines.length > 0 ? (
        <div className="mt-1 space-y-0.5 pl-[26px] text-xs text-muted-foreground">
          {subLines.map((l) => (
            <div key={l} className="truncate">
              {l}
            </div>
          ))}
        </div>
      ) : bodyPending && change.status === "edited" ? (
        <div className="mt-1 pl-[26px]">
          <div className="h-4 w-2/3 animate-pulse rounded bg-muted motion-reduce:animate-none" />
        </div>
      ) : null}
    </div>
  );
}

type View = "split" | "before" | "after" | "code";
type Device = "desktop" | "mobile";
const DEVICE_WIDTH: Record<Device, number> = { desktop: 1280, mobile: 412 };

/** Studio's withDeviceHint and `__draft=off` (the live page, as published). */
export function compareUrls(previewOf: (path: string) => string | null, path: string, device: Device): { before: string | null; after: string | null } {
  const trimmed = path.trim();
  if (!trimmed || !trimmed.startsWith("/") || trimmed.startsWith("//") || /(^|\/):/.test(trimmed)) return { before: null, after: null };
  const after = previewOf(trimmed);
  if (!after) return { before: null, after: null };
  const a = new URL(after);
  a.searchParams.set("deviceHint", device);
  const b = new URL(a);
  b.searchParams.set("__draft", "off");
  return { before: b.toString(), after: a.toString() };
}

/** The page a changed block compares on, from the draft's index: a page that uses it (through other blocks too), the
 * home page first, then static pages, then dynamic ones (their pattern, to fill in). A page the draft adds only when no
 * other page uses the block: it has no published side. `/` when no page uses it. Not `/` first: a site root can
 * redirect, and a redirect drops `__draft`, so both sides show the same page. */
export function blockComparePath(name: string, index: ContentIndex | null, changes: Record<string, Change> | null): string {
  const entries = index?.entries ?? {};
  const isPage = (n: string) => typeof entries[n]?.meta?.path === "string";
  const shown = new Set([name]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const [n, e] of Object.entries(entries)) {
      if (shown.has(n) || isPage(n) || !e.meta?.refs?.some((r) => shown.has(r))) continue;
      shown.add(n);
      grew = true;
    }
  }
  const pages = Object.keys(entries).filter(
    (n) => n !== name && isPage(n) && index?.draft[n]?.operation !== "delete" && entries[n]!.meta!.refs?.some((r) => shown.has(r)),
  );
  const published = pages.filter((n) => changes?.[n]?.baseVersion !== null);
  const rank = (path: string) => (path === "/" ? 0 : /(^|\/)[:*]/.test(path) ? 2 : 1);
  const [first] = (published.length > 0 ? published : pages)
    .map((n) => entries[n]!.meta!.path!)
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  return first ?? "/";
}

/** The review pane (Studio's PublishCompare): the change's page as published and with the changes, or its JSON. `phone`:
 * one side at a time, with controls for a finger. */
export function PublishCompare({ change, sides, sidesPending, phone }: { change: PublishChange; sides: Sides | undefined; sidesPending: boolean; phone?: boolean }) {
  const ed = useEditor();
  const canRender = !!ed.draft?.previewUrl;
  const [picked, setView] = useState<View | null>(null);
  const view: View = !canRender ? "code" : (picked ?? (phone ? "after" : "split"));
  const [device, setDevice] = useState<Device>("desktop");
  const [path, setPath] = useState(() =>
    change.kind === "page" ? (change.pagePath && !/(^|\/):/.test(change.pagePath) ? change.pagePath : "") : blockComparePath(change.name, ed.index, ed.changes),
  );
  const { before, after } = compareUrls(ed.previewOf, path, device);
  const hint =
    change.kind !== "page"
      ? tr("publishDialog.globalSectionsCanAppearOnMany")
      : change.pagePath && /(^|\/):/.test(change.pagePath)
        ? tr("publishDialog.isADynamicPageTypeA", { pagePath: change.pagePath })
        : null;
  const missing = tr("publishDialog.typeAPageAddressToCompare");
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-muted/40">
      <div className={cn("flex flex-wrap items-center gap-2 border-b bg-background px-4 py-2.5 max-md:pr-12", phone && "bg-transparent px-4 pt-0 max-md:pr-4")}>
        <Tabs value={view} onValueChange={(v) => setView(v as View)}>
          <TabsList className={cn("h-8 w-auto", phone && "h-11 *:h-9")} variant="pill">
            {canRender && (
              <>
                {!phone && (
                  <TabsTrigger value="split" className="px-3 text-xs">
                    {tr("publishDialog.sideBySide")}
                  </TabsTrigger>
                )}
                <TabsTrigger value="before" className="px-3 text-xs">
                  {tr("common.before")}
                </TabsTrigger>
                <TabsTrigger value="after" className="px-3 text-xs">
                  {tr("common.after")}
                </TabsTrigger>
              </>
            )}
            <TabsTrigger value="code" className="px-3 text-xs">
              {tr("publishDialog.code")}
            </TabsTrigger>
          </TabsList>
        </Tabs>
        {canRender && view !== "code" && (
          <>
            {change.kind === "page" && change.pagePath && !/(^|\/):/.test(change.pagePath) ? (
              <span className="max-w-56 truncate px-1 font-mono text-xs text-muted-foreground">{path}</span>
            ) : (
              <Input value={path} onChange={(e) => setPath(e.target.value)} placeholder={change.pagePath ?? "/"} aria-label={tr("publishDialog.pageAddress")} className="h-8 w-56 font-mono text-xs" />
            )}
            <div className={cn("flex items-center rounded-lg border p-0.5", phone && "*:size-10")}>
              <DeviceButton active={device === "desktop"} label={tr("common.desktop")} onClick={() => setDevice("desktop")}>
                <Monitor01 className="size-3.5" />
              </DeviceButton>
              <DeviceButton active={device === "mobile"} label={tr("common.mobile")} onClick={() => setDevice("mobile")}>
                <Phone01 className="size-3.5" />
              </DeviceButton>
            </div>
            {after && (
              <a href={after} target="_blank" rel="noopener noreferrer" className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground">
                <LinkExternal01 className="size-3.5" />
                {tr("publishDialog.openInNewTab")}
              </a>
            )}
          </>
        )}
      </div>
      {hint && canRender && view !== "code" && <p className="border-b bg-background px-4 py-1.5 text-2xs text-muted-foreground">{hint}</p>}
      {view === "code" && (
        <div className="min-h-0 flex-1 overflow-y-auto bg-background [scrollbar-width:thin]">
          {sides ? (
            <JsonDiff before={change.status === "new" ? null : sides.before} after={change.status === "removed" ? null : sides.after} />
          ) : sidesPending ? (
            <div className="m-4 h-64 animate-pulse rounded bg-muted motion-reduce:animate-none" />
          ) : (
            <p className="px-4 py-6 text-xs text-muted-foreground">{tr("publishDialog.theDetailsOfThisChangeCant")}</p>
          )}
        </div>
      )}
      {canRender && (
        // Hidden, never unmounted: switching tabs must not reload the frames.
        <div className={cn("flex min-h-0 flex-1 gap-3 p-3", view === "code" && "hidden")}>
          <ComparePane label={tr("common.before")} hidden={view === "after"}>
            {change.status === "new" ? (
              <Placeholder icon={<Plus className="size-5 text-brand" />} title={change.kind === "page" ? tr("common.newPage") : tr("publishDialog.newBlock")} description={tr("publishDialog.itIsntOnTheLiveSite")} />
            ) : (
              <CompareFrame url={before} device={device} title={tr("common.before")} missing={missing} />
            )}
          </ComparePane>
          <ComparePane label={tr("common.after")} highlight hidden={view === "before"}>
            {change.status === "removed" ? (
              <Placeholder icon={<Trash01 className="size-5 text-destructive" />} title={change.kind === "page" ? tr("publishDialog.pageRemoved") : tr("publishDialog.blockRemoved")} description={tr("publishDialog.publishingTakesItOffTheLive")} />
            ) : (
              <CompareFrame url={after} device={device} title={tr("common.after")} missing={missing} />
            )}
          </ComparePane>
        </div>
      )}
    </div>
  );
}

function DeviceButton({ active, label, onClick, children }: { active: boolean; label: string; onClick(): void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active}
      title={label}
      onClick={onClick}
      className={cn("flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:text-foreground", active && "bg-accent text-foreground")}
    >
      {children}
    </button>
  );
}

function ComparePane({ label, highlight = false, hidden = false, children }: { label: string; highlight?: boolean; hidden?: boolean; children: ReactNode }) {
  return (
    <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col gap-1.5", hidden && "hidden")}>
      <div className="flex items-center gap-1.5 px-0.5 text-2xs font-medium text-muted-foreground">
        <span className={cn("size-1.5 rounded-full bg-muted-foreground/50", highlight && "bg-brand")} />
        {label}
      </div>
      <div className={cn("relative min-h-0 flex-1 overflow-hidden rounded-lg border bg-background", highlight && "border-brand/60")}>{children}</div>
    </div>
  );
}

function Placeholder({ icon, title, description }: { icon: ReactNode; title: string; description: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-1 px-6 text-center">
      <div className="mb-1">{icon}</div>
      <p className="text-sm font-medium">{title}</p>
      <p className="text-xs text-muted-foreground">{description}</p>
    </div>
  );
}

/** The page at a fixed logical width, scaled to the pane (Studio's CompareFrame): a miniature, not a reflow. */
function CompareFrame({ url, device, title, missing }: { url: string | null; device: Device; title: string; missing: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [loaded, setLoaded] = useState<string | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => e && e.contentRect.width > 0 && setSize({ width: e.contentRect.width, height: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [url]);
  if (!url) return <p className="flex h-full items-center justify-center px-6 text-center text-xs text-muted-foreground">{missing}</p>;
  const w = DEVICE_WIDTH[device];
  const style: CSSProperties = size.width
    ? (() => {
        const scale = Math.min(size.width / w, 1);
        return { left: Math.max((size.width - w * scale) / 2, 0), width: w, height: size.height / scale, transform: `scale(${scale})`, transformOrigin: "top left" };
      })()
    : { visibility: "hidden", width: w };
  return (
    <div ref={ref} className="absolute inset-0">
      {/* Cross-origin site, so `allow-same-origin` keeps ITS origin, not ours. */}
      {/* oxlint-disable-next-line react/iframe-missing-sandbox */}
      <iframe key={url} src={url} title={title} sandbox="allow-scripts allow-same-origin" onLoad={() => setLoaded(url)} className="absolute top-0 border-0 bg-white" style={style} />
      {loaded !== url && (
        <div className="absolute inset-0 flex items-center justify-center bg-background/60">
          <Spinner className="size-5 motion-reduce:animate-none" />
        </div>
      )}
    </div>
  );
}

type DiffRow = { op: " " | "-" | "+"; line: string };

/** A line diff of the two sides as JSON (Studio's Code tab shows the same through its diff editor). The common head and
 *  tail are matched before the LCS, so a small edit in a block of thousands of lines stays under the LCS size cap. */
export function lineDiff(a: string[], b: string[]): DiffRow[] {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const same = (lines: string[]) => lines.map((line) => ({ op: " " as const, line }));
  const x = a.slice(head, a.length - tail);
  const y = b.slice(head, b.length - tail);
  return [...same(a.slice(0, head)), ...middleDiff(x, y), ...same(a.slice(a.length - tail))];
}

function middleDiff(a: string[], b: string[]): DiffRow[] {
  const n = a.length;
  const m = b.length;
  if (n * m > 4_000_000) return [...a.map((line) => ({ op: "-" as const, line })), ...b.map((line) => ({ op: "+" as const, line }))];
  const lcs: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  const out: DiffRow[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ op: " ", line: a[i]! });
      i++;
      j++;
    } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) out.push({ op: "-", line: a[i++]! });
    else out.push({ op: "+", line: b[j++]! });
  }
  while (i < n) out.push({ op: "-", line: a[i++]! });
  while (j < m) out.push({ op: "+", line: b[j++]! });
  return out;
}

export type DiffPart = { kind: "rows"; rows: DiffRow[] } | { kind: "gap"; rows: DiffRow[] };

/** Splits a diff into shown rows and gaps of unchanged rows, keeping `context` unchanged rows next to each change, as
 *  GitHub does. A gap shorter than two rows is shown, because its expand bar would be as tall as the rows. */
export function diffParts(rows: DiffRow[], context = 3): DiffPart[] {
  const shown = rows.map(() => false);
  rows.forEach((r, k) => {
    if (r.op === " ") return;
    for (let d = Math.max(0, k - context); d <= Math.min(rows.length - 1, k + context); d++) shown[d] = true;
  });
  const parts: DiffPart[] = [];
  let k = 0;
  while (k < rows.length) {
    let end = k;
    while (end < rows.length && shown[end] === shown[k]) end++;
    const slice = rows.slice(k, end);
    const last = parts[parts.length - 1];
    if (!shown[k] && slice.length >= 2) parts.push({ kind: "gap", rows: slice });
    else if (last?.kind === "rows") last.rows.push(...slice);
    else parts.push({ kind: "rows", rows: slice });
    k = end;
  }
  return parts;
}

function DiffLines({ rows }: { rows: DiffRow[] }) {
  return rows.map((r, k) => (
    <div key={k} className={cn("px-2", r.op === "+" && "bg-success/15 text-success", r.op === "-" && "bg-destructive/15 text-destructive")}>
      <span className="mr-2 inline-block w-3 select-none text-muted-foreground">{r.op}</span>
      {r.line}
    </div>
  ));
}

function JsonDiff({ before, after }: { before: unknown; after: unknown }) {
  const [opened, setOpened] = useState<ReadonlySet<number>>(new Set());
  const lines = (v: unknown) => (v == null ? [] : JSON.stringify(v, null, 2).split("\n"));
  const parts = diffParts(lineDiff(lines(before), lines(after)));
  return (
    <pre className="min-w-max p-3 font-mono text-xs leading-5">
      {parts.map((part, k) =>
        part.kind === "rows" || opened.has(k) ? (
          <DiffLines key={k} rows={part.rows} />
        ) : (
          <button
            key={k}
            type="button"
            onClick={() => setOpened((s) => new Set(s).add(k))}
            className="my-0.5 block w-full rounded bg-muted px-2 text-left font-sans text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            {tr("publishDialog.unchangedLines", { count: part.rows.length })}
          </button>
        ),
      )}
    </pre>
  );
}
