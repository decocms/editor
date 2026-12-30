// The top-right of the editor: a split "Review N changes | ▾" button (V4) with the save state. The main segment opens the publish
// dialog (with no changes it shows the draft's name and opens the draft selector instead); the ▾ segment opens the draft selector.
import { tr } from "@/i18n/use-t.ts";
import { PublishDialog } from "./publish-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@decocms/ui/components/dropdown-menu.tsx";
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
import { cn } from "@decocms/ui/lib/utils.ts";
import { ChevronDown, DotsVertical, Eye, Edit01, LinkExternal01, Plus, Rocket01, SearchMd, Trash01 } from "@untitledui/icons";
import { Tooltip, TooltipContent, TooltipTrigger } from "@decocms/ui/components/tooltip.tsx";
import { pillView, type PillSlot } from "./draft-pill";
import type { DraftRow } from "./cms";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { displayDrafts, dotClass, draftMatches } from "./draft-names";
import { editCycleRunning, NotSavedError, useEditor } from "./store";
import { useFocus } from "./focus";
import { Empty } from "./empty";
import { DraftPeople, RowPeople } from "./presence-ui";
import { useMonitorTransport } from "./monitor";
import { authorLabel, usePeople, type Person } from "./people";
import { useReleasesLink } from "./settings-link";

/** A split button in one 32px pill (the height of the top bar's other controls). Main segment "Review N changes": brand lime when the
 * draft has changes and opens the publish dialog; with none it shows the current draft's name (truncated), neutral, as a plain
 * label (not clickable: only ▾ opens the drafts menu); a spinner while loading or saving; the draft's
 * name and details in its tooltip. The ▾ segment opens the drafts menu: search, Production, the current draft, the other drafts
 * (newest first; ⋮ on each row, click-only, to rename or delete), New draft. A failed save or a conflict shows as a toast with
 * Retry / Reload (one per error, dismissed once it is resolved). */
export function DraftBar() {
  const canWrite = useEditor().canWrite;
  // On a phone the draft, Publish and the save errors are the pill's (web/editor/focus.tsx).
  if (useFocus().on) return null;
  return (
    <>
      <DraftPeople />
      {canWrite ? <WritableDraftBar /> : <ViewOnlyPill />}
    </>
  );
}

/** Why nothing can be changed: the person may only read the site, or a link opened another person's draft. */
const useWhyReadOnly = () => tr(useEditor().linked?.canEdit ? "linked.readOnly" : "draftBar.viewOnlyDetail");

/** For a person who may only read the site (no editor:draft.write), or the draft: no publish, no drafts menu, and why. */
export function ViewOnlyPill() {
  const why = useWhyReadOnly();
  return (
    <div className={BAR}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span className={cn(SPLIT, NEUTRAL, "cursor-default gap-1.5 pr-3 pl-3")} tabIndex={0} data-testid="view-only">
            <Eye size={14} className="shrink-0 text-muted-foreground" />
            {tr("draftBar.viewOnly")}
          </span>
        </TooltipTrigger>
        <TooltipContent side="bottom" className="max-w-64">
          <span className="block font-semibold">{tr("draftBar.viewOnly")}</span>
          <span className="block opacity-70">{why}</span>
        </TooltipContent>
      </Tooltip>
    </div>
  );
}

/** Above a form or a page's sections, for a person who may only read: why nothing there can be changed. */
export function ViewOnlyNotice({ className }: { className?: string }) {
  const why = useWhyReadOnly();
  const phone = useFocus().on;
  // A phone has little room, and the strip over the screen says it (linked-draft.tsx).
  if (useEditor().linked && phone) return null;
  return (
    <p role="note" className={cn("flex items-start gap-2 rounded-md border border-border bg-muted px-3 py-2 text-xs text-muted-foreground", className)}>
      <Eye size={14} className="mt-px shrink-0" />
      <span>{why}</span>
    </p>
  );
}

/** In place of a section's content, for a person who may only read a site that has no draft: nothing can be read
 * without one (every read goes through a draft), and they cannot start one. */
export function ViewOnlyNoDraft() {
  return <Empty kind="none" title={tr("draftBar.viewOnlyNoDraft")} body={tr("draftBar.viewOnlyNoDraftDetail")} className="h-full" />;
}

/** A new draft that did not open: the open one stays. */
export const sayNotNew = (e: unknown) => void toast.error(tr(e instanceof NotSavedError ? "linked.notSavedYet" : "linked.newNotOpened"), { description: errText(e) });

/** In place of a section's content when the person's draft could not be created. The store tried some times (`ensureDraft`). */
export function DraftFailed({ size = "page" }: { size?: "page" | "inline" }) {
  const { draftFailed, ensureDraft } = useEditor();
  return <Empty kind="error" size={size} title={tr("draftBar.draftFailed")} body={draftFailed} actions={[{ label: tr("form.tryAgain"), primary: true, onClick: () => void ensureDraft().catch(() => {}) }]} className={size === "page" ? "h-full" : undefined} />;
}

/** A failed save or a conflict: one toast (fixed id), updated in place while it lasts, dismissed once the save state moves on.
 * The frame of the sections has it (focus.tsx), so it stays in a section with no DraftBar. `on`: not on a phone, where the
 * pill says it (`SaveProblem`). */
export function useSaveErrorToast(on: boolean) {
  const ed = useEditor();
  const { save } = ed;
  const saveError = on && save.kind === "error" ? save : null;
  const retrySave = ed.retrySave;
  const reloadDraft = ed.reloadDraft;
  // The site closed.
  useEffect(() => () => void toast.dismiss(SAVE_TOAST), []);
  useEffect(() => {
    if (!saveError) return void toast.dismiss(SAVE_TOAST);
    const conflict = !!saveError.conflict;
    const run = conflict ? reloadDraft : retrySave;
    (conflict ? toast.warning : toast.error)(conflict ? tr("draftBar.conflict") : tr("draftBar.notSaved"), {
      id: SAVE_TOAST,
      description: saveError.message,
      duration: Number.POSITIVE_INFINITY,
      action: { label: conflict ? tr("draftBar.reload") : tr("common.retry"), onClick: () => void run().catch((err) => toast.error(conflict ? tr("draftBar.couldNotReloadTheDraft") : tr("draftBar.couldNotSave"), { description: errText(err) })) },
    });
  }, [saveError?.message, saveError?.conflict, retrySave, reloadDraft]);
}

const WAS_IN_TOAST = "was-in-draft";
/** Says once that the draft that opened here before is another person's, with a way back to it (store.tsx `wasIn`). */
export function WasInNotice() {
  const ed = useEditor();
  const { wasIn, selectDraft } = ed;
  const monitor = useMonitorTransport();
  const people = usePeople(wasIn ? monitor : null);
  const name = wasIn && authorLabel(wasIn.createdBy, people);
  // The person opened it again.
  const back = ed.draft?.name === wasIn?.name;
  const open = useRef(selectDraft);
  open.current = selectDraft;
  // Said once: not again when they leave that draft later.
  const over = useRef<typeof wasIn>(null);
  useEffect(() => {
    if (back) over.current = wasIn;
    if (!wasIn || over.current === wasIn) return;
    toast.info(name ? tr("draftBar.wasInDraftOf", { name }) : tr("draftBar.wasInDraftOfSomeone"), {
      id: WAS_IN_TOAST,
      description: tr("draftBar.wasInDetail"),
      duration: 30_000,
      action: { label: tr("draftBar.wasInOpen"), onClick: () => open.current(wasIn.name) },
    });
  }, [wasIn, name, back]);
  useEffect(() => () => void toast.dismiss(WAS_IN_TOAST), []);
  return null;
}

function WritableDraftBar() {
  const ed = useEditor();
  const count = ed.changes ? Object.keys(ed.changes).length : 0;
  const publishing = useFocus().publishing !== null;
  const [open, setOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  // Who made each draft: the org's members, read only while the menu is open (shared and kept for 5 minutes).
  const monitor = useMonitorTransport();
  const people = usePeople(menuOpen ? monitor : null);
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState<{ name: string; value: string } | null>(null);
  // The draft whose ⋮ menu is open.
  const [actionsFor, setActionsFor] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<DraftRow | null>(null);
  // Releases from here too: inside Studio the page has no section navigation.
  const releases = useReleasesLink();
  const save = ed.save;
  const list = ed.drafts ?? [];
  const shown = useMemo(() => displayDrafts(ed.draft && !list.some((d) => d.name === ed.draft!.name) ? [...list, ed.draft] : list, ed.labels), [list, ed.draft, ed.labels]);
  const show = (name: string) => shown.get(name) ?? { label: name, dot: dotClass(undefined, name), stored: false };
  const needle = q.trim();
  const match = (d: DraftRow) => draftMatches(needle, show(d.name).label, d.name, authorLabel(d.createdBy, people));
  const newest = (a: DraftRow, b: DraftRow) => b.createdAt.localeCompare(a.createdAt);
  const mineAll = list.filter(ed.isMine);
  const matching = list.filter(match).sort(newest);
  const others = matching.filter((d) => d.name !== ed.draft?.name);
  const currentRow = ed.draft && match(ed.draft) ? ed.draft : null;
  // The live page as published: the preview origin with `__draft=off`, so the site skips any draft pointer (a cookie or a default draft).
  const live = ed.draft?.previewUrl ? `${new URL(ed.draft.previewUrl).origin}/?__draft=off` : null;
  const pick = (d: DraftRow) => d.name !== ed.draft?.name && ed.selectDraft(d.name);
  const current = ed.draft ? show(ed.draft.name) : null;
  const view = pillView({
    status: ed.draftStatus,
    label: current?.label ?? null,
    count,
    saving: editCycleRunning(save, ed.previewCycle),
  });
  const saveRename = () => {
    const e = editing;
    setEditing(null);
    if (!e || !e.value.trim() || e.value.trim() === show(e.name).label) return;
    ed.renameDraft(e.name, e.value).catch((err) => toast.error(tr("draftBar.couldNotRenameTheDraft"), { description: errText(err) }));
  };
  const confirmDelete = () => {
    const d = pendingDelete;
    setPendingDelete(null);
    if (!d) return;
    ed.deleteDraft(d.name).catch((err) => toast.error(tr("draftBar.couldNotDeleteTheDraft"), { description: errText(err) }));
  };
  const row = (d: DraftRow, sub: string, chip: number | null = null) => {
    const me = ed.isMine(d);
    const { label, dot } = show(d.name);
    const selected = d.name === ed.draft?.name;
    if (editing?.name === d.name) {
      return (
        <div key={d.name} className="flex min-h-11 items-center gap-2 px-2 py-1">
          <span className={cn("size-2.5 shrink-0 rounded-full", dot)} />
          <Input
            // Focused after the ⋮ submenu has closed and handed focus back to the menu.
            ref={(el) => {
              if (el && !el.dataset.focused) {
                el.dataset.focused = "1";
                setTimeout(() => {
                  el.focus();
                  el.select();
                }, 0);
              }
            }}
            aria-label={tr("draftBar.renameDraft")}
            className="h-8"
            value={editing.value}
            onChange={(e) => setEditing({ name: d.name, value: e.target.value })}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") saveRename();
              if (e.key === "Escape") {
                e.preventDefault();
                setEditing(null);
              }
            }}
          />
        </div>
      );
    }
    // The last of the person's drafts stays, as in Studio: there would be nothing to edit in.
    const deleteBlocked = me && mineAll.length <= 1;
    return (
      // One hover region: the row carries the highlight, so the ⋮ button sits inside the item's rounded background.
      <div
        key={d.name}
        className={cn(
          "group flex min-h-11 items-center rounded-lg hover:bg-accent has-[[data-highlighted]]:bg-accent has-[[data-state=open]]:bg-accent",
          selected && "bg-accent/60",
        )}
      >
        <DropdownMenuItem onSelect={() => pick(d)} className="min-w-0 flex-1 self-stretch py-2 focus:bg-transparent data-[highlighted]:bg-transparent">
          <span className={cn("size-2.5 shrink-0 rounded-full", dot)} />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="min-w-0 truncate">{label}</span>
            {sub && <span className="truncate text-xs text-muted-foreground">{sub}</span>}
          </span>
          <RowPeople draft={d.name} />
          {chip !== null && (
            <span className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-muted px-1.5 text-[10.5px] font-medium text-muted-foreground tabular-nums">{chip}</span>
          )}
        </DropdownMenuItem>
        {/* Radix opens a sub menu when the pointer rests on its trigger; this one opens only on click, Enter or Space. */}
        <DropdownMenuSub open={actionsFor === d.name} onOpenChange={(v) => !v && setActionsFor((n) => (n === d.name ? null : n))}>
          <DropdownMenuSubTrigger
            aria-label={tr("draftBar.moreActions")}
            onClick={() => setActionsFor(d.name)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") setActionsFor(d.name);
            }}
            className="mr-1 size-7 shrink-0 cursor-pointer justify-center rounded-md p-0 opacity-0 ring-border hover:bg-transparent hover:ring-1 focus:bg-transparent focus-visible:ring-1 data-[state=open]:ring-1 data-[highlighted]:bg-transparent data-[state=open]:bg-transparent group-hover:opacity-100 focus:opacity-100 data-[state=open]:opacity-100 [&>svg:last-child]:hidden"
          >
            <DotsVertical size={16} />
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <DropdownMenuItem
              onSelect={(e) => {
                e.preventDefault();
                setEditing({ name: d.name, value: label });
              }}
            >
              <Edit01 size={14} /> {tr("draftBar.rename")}
            </DropdownMenuItem>
            {!deleteBlocked && (
              <DropdownMenuItem variant="destructive" onSelect={() => setPendingDelete(d)}>
                <Trash01 size={14} /> {tr("common.delete")}
              </DropdownMenuItem>
            )}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      </div>
    );
  };
  return (
    <div className={BAR}>
      <DropdownMenu
        onOpenChange={(v) => {
          setMenuOpen(v);
          if (!v) {
            setQ("");
            setEditing(null);
          }
        }}
      >
        <div className={cn(SPLIT, view.lime ? LIME : NEUTRAL)} data-slot-state={view.slot}>
          <Tooltip>
            <TooltipTrigger asChild>
              {/* A disabled button gets no pointer events; the span keeps the tooltip working. */}
              <span className="flex h-full">
                {view.showsDraft ? (
                  // Nothing to publish: the draft's name is a plain label; only ▾ opens the drafts menu.
                  <span className={cn(SEGMENT, "cursor-default rounded-l-full pr-2.5 pl-3")}>
                    <PillSlotIcon slot={view.slot} lime={view.lime} />
                    <span className={cn("min-w-0 truncate", LABEL_MAX)}>
                      <span className="sr-only">{tr("draftBar.currentDraft")} </span>
                      {view.text}
                    </span>
                  </span>
                ) : (
                  <button
                    type="button"
                    disabled={!view.canPublish}
                    onClick={() => setOpen(true)}
                    aria-label={[view.text, view.tipTitle, view.tipDetail].filter(Boolean).join(" · ")}
                    className={cn(SEGMENT, "rounded-l-full pr-2.5 pl-3", view.lime ? LIME_HOVER : NEUTRAL_HOVER)}
                  >
                    <PillSlotIcon slot={view.slot} lime={view.lime} />
                    <span className="min-w-0 truncate">{view.text}</span>
                  </button>
                )}
              </span>
            </TooltipTrigger>
            <TooltipContent side="bottom" className="max-w-60">
              <span className="block font-semibold">{view.tipTitle}</span>
              {view.tipDetail && <span className="block opacity-70">{view.tipDetail}</span>}
            </TooltipContent>
          </Tooltip>
          <span aria-hidden className={cn("h-4 w-px shrink-0", view.lime ? "bg-brand-foreground/25" : "bg-border")} />
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              disabled={!ed.draft}
              aria-label={current ? tr("draftBar.draftsCurrent", { label: current.label }) : tr("common.drafts")}
              className={cn(SEGMENT, "rounded-r-full pr-2.5 pl-2", view.lime ? LIME_HOVER : NEUTRAL_HOVER)}
            >
              <ChevronDown size={14} className={cn("shrink-0", view.lime ? "opacity-80" : "text-muted-foreground")} />
            </button>
          </DropdownMenuTrigger>
        </div>
        <DropdownMenuContent align="end" className="max-h-[70vh] w-80 overflow-auto">
          {list.length > 8 && (
            <div className="relative p-1">
              <SearchMd size={14} className="absolute top-1/2 left-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                className="h-8 pl-8"
                placeholder={tr("common.searchDrafts")}
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => e.key !== "Escape" && e.stopPropagation()}
              />
            </div>
          )}
          {live && !needle && (
            <>
              <DropdownMenuItem asChild>
                <a href={live} target="_blank" rel="noreferrer">
                  <span className="size-2 shrink-0 rounded-full bg-success" />
                  <span className="flex-1">
                    {tr("common.production")} <span className="ml-1 text-xs text-muted-foreground">{tr("draftBar.live")}</span>
                  </span>
                  <LinkExternal01 size={14} className="text-muted-foreground" />
                </a>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}
          {currentRow && (
            <>
              <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{tr("draftBar.currentDraft2")}</DropdownMenuLabel>
              {row(currentRow, draftLine(currentRow, people, view.slot === "saving" ? tr("common.saving") : null), view.chip)}
            </>
          )}
          <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{currentRow ? tr("draftBar.otherDrafts") : tr("common.drafts")}</DropdownMenuLabel>
          {others.length === 0 && <p className="px-2 py-1 text-xs text-muted-foreground">{needle ? tr("common.noneMatch") : tr("draftBar.noneYet")}</p>}
          {others.map((d) => row(d, draftLine(d, people)))}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => void ed.newDraft().catch(sayNotNew)}>
            <Plus size={14} /> {tr("common.newDraft")}
          </DropdownMenuItem>
          {releases && !needle && (
            <DropdownMenuItem onSelect={releases.open}>
              <Rocket01 size={14} /> {tr("editor.releases")}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {/* Also over a publish that the pill started before the panel got wider: it is this dialog's wait. */}
      <PublishDialog open={open || publishing} onOpenChange={setOpen} />
      <AlertDialog open={pendingDelete !== null} onOpenChange={(v) => !v && setPendingDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{tr("draftBar.deleteDraft", { name: pendingDelete ? show(pendingDelete.name).label : tr("draftBar.draft") })}</AlertDialogTitle>
            <AlertDialogDescription>{tr("draftBar.itsUnpublishedChangesAreLostThe")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{tr("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={confirmDelete}>
              {tr("common.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

const SAVE_TOAST = "draft-save-error";
export const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

const VIA: Record<string, string> = { editor: "Editor", studio: "Studio", cli: "CLI", token: "API", "studio-agent": "Studio" };

/** When a draft was made: "today", "yesterday", "2 days ago". */
function draftWhen(d: DraftRow): string {
  const days = Math.floor((Date.now() - Date.parse(d.createdAt)) / 86_400_000);
  return Number.isNaN(days) ? "" : days <= 0 ? tr("draftBar.today") : days === 1 ? tr("draftBar.yesterday") : tr("draftBar.daysAgo", { days });
}

/** How and when a draft was made: "Studio · 2 days ago". */
export function draftNote(d: DraftRow): string {
  return [VIA[d.via] ?? d.via, draftWhen(d)].filter(Boolean).join(" · ");
}

/** A draft's line in the drafts menu: who made it (an org member's name; nothing when unknown, as for some older
 * drafts), how and when, its own preview host, then `extra`: "Ana Souza · Editor · today · pr-12.deco.site". */
export function draftLine(d: DraftRow, people: Map<string, Person>, ...extra: (string | null)[]): string {
  return [authorLabel(d.createdBy, people), draftNote(d), previewHostOf(d), ...extra].filter(Boolean).join(" · ");
}

/** The button's status slot: a spinner while loading or saving, a pulse while creating, nothing when idle. */
function PillSlotIcon({ slot, lime }: { slot: PillSlot; lime: boolean }) {
  switch (slot) {
    case "loading":
    case "saving":
      return <span aria-hidden className={cn("size-2.5 shrink-0 animate-spin rounded-full border-[1.5px]", lime ? "border-brand-foreground/25 border-t-brand-foreground" : "border-border border-t-muted-foreground")} />;
    case "creating":
      return <span aria-hidden className="size-2 shrink-0 animate-pulse rounded-full bg-muted-foreground/50" />;
    default:
      return null;
  }
}

const BAR = "flex h-8 min-w-0 items-center gap-1.5";
const SPLIT = "flex h-8 shrink-0 items-center overflow-hidden rounded-full text-xs font-semibold whitespace-nowrap";
/** The host of a draft's own preview address (a pull request's deploy preview), shown muted in its row; null on the site's. */
export function previewHostOf(d: Pick<DraftRow, "previewServerUrl">): string | null {
  if (!d.previewServerUrl) return null;
  try {
    return new URL(d.previewServerUrl).host;
  } catch {
    return null;
  }
}

const SEGMENT = "flex h-full items-center gap-1.5 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset disabled:cursor-default";
/** A long draft name is cut with an ellipsis so the button keeps the top bar's layout. */
const LABEL_MAX = "max-w-40";
const LIME = "bg-brand text-brand-foreground";
const NEUTRAL = "border border-border bg-card";
const LIME_HOVER = "hover:bg-black/10 data-[state=open]:bg-black/10";
const NEUTRAL_HOVER = "hover:bg-accent disabled:text-muted-foreground disabled:hover:bg-transparent data-[state=open]:bg-accent";

/** The split "Review changes | ▾" while the editor loads, in the same box as DraftBar's (neutral, as before the count is known; DraftBar
 * also shows "Review changes" while its draft loads, then the count or the draft's name). */
export function DraftBarSkeleton() {
  if (useFocus().on) return null; // As DraftBar.
  return (
    <div className={BAR} aria-hidden>
      <span className={cn(SPLIT, NEUTRAL, "pointer-events-none")}>
        <span className={cn(SEGMENT, "pr-2.5 pl-3 text-muted-foreground")}>{tr("common.reviewChanges")}</span>
        <span className="h-4 w-px shrink-0 bg-border" />
        <span className={cn(SEGMENT, "pr-2.5 pl-2")}>
          <ChevronDown size={14} className="shrink-0 text-muted-foreground" />
        </span>
      </span>
    </div>
  );
}
