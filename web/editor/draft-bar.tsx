// The top-right of the editor: one "Publish ▾" button (V4) with the save state; its menu is the draft selector and Review & publish.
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
import { ChevronDown, DotsVertical, Edit01, LinkExternal01, Plus, SearchMd, Trash01 } from "@untitledui/icons";
import { Tooltip, TooltipContent, TooltipTrigger } from "@decocms/ui/components/tooltip.tsx";
import { pillView, type PillSlot } from "./draft-pill";
import type { DraftRow } from "./cms";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { displayDrafts, dotClass } from "./draft-names";
import { editCycleRunning, useEditor } from "./store";

/** "Publish ▾" (32px, the height of the top bar's other controls): brand lime with the change count when the draft has changes,
 * neutral when not, a spinner while loading or saving; details in its tooltip. A failed save or a conflict shows as a toast with
 * Retry / Reload (one per error, dismissed once it is resolved). Clicking always opens the menu: search, Production, the current
 * draft, the other drafts (newest first; ⋮ on each row to rename or delete), New draft, and Review & publish (the brand lime). */
export function DraftBar() {
  const ed = useEditor();
  const count = ed.changes ? Object.keys(ed.changes).length : 0;
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState<{ name: string; value: string } | null>(null);
  // The draft whose ⋮ menu is open.
  const [actionsFor, setActionsFor] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<DraftRow | null>(null);
  const save = ed.save;
  const list = ed.drafts ?? [];
  const shown = useMemo(() => displayDrafts(ed.draft && !list.some((d) => d.name === ed.draft!.name) ? [...list, ed.draft] : list, ed.labels), [list, ed.draft, ed.labels]);
  const show = (name: string) => shown.get(name) ?? { label: name, dot: dotClass(undefined, name), stored: false };
  const isMine = (d: DraftRow) => d.name.startsWith(`${ed.prefix}-`);
  const needle = q.trim().toLowerCase();
  const match = (d: DraftRow) => !needle || `${show(d.name).label} ${d.name}`.toLowerCase().includes(needle);
  const newest = (a: DraftRow, b: DraftRow) => b.createdAt.localeCompare(a.createdAt);
  const mineAll = list.filter(isMine);
  const matching = list.filter(match).sort(newest);
  const others = matching.filter((d) => d.name !== ed.draft?.name);
  const currentRow = ed.draft && match(ed.draft) ? ed.draft : null;
  const live = ed.draft?.previewUrl ? new URL(ed.draft.previewUrl).origin : null;
  const pick = (d: DraftRow) => d.name !== ed.draft?.name && ed.selectDraft(d.name);
  const current = ed.draft ? show(ed.draft.name) : null;
  const view = pillView({
    status: ed.draftStatus,
    label: current?.label ?? null,
    count,
    saving: editCycleRunning(save, ed.previewCycle),
  });
  // A failed save or a conflict: one toast (fixed id), updated in place while it lasts, dismissed once the save state moves on.
  const saveError = save.kind === "error" ? save : null;
  const retrySave = ed.retrySave;
  const reloadDraft = ed.reloadDraft;
  useEffect(() => {
    if (!saveError) return void toast.dismiss(SAVE_TOAST);
    const conflict = !!saveError.conflict;
    const run = conflict ? reloadDraft : retrySave;
    (conflict ? toast.warning : toast.error)(conflict ? "Conflict" : "Not saved", {
      id: SAVE_TOAST,
      description: saveError.message,
      duration: Number.POSITIVE_INFINITY,
      action: { label: conflict ? "Reload" : "Retry", onClick: () => void run().catch((err) => toast.error(conflict ? "Could not reload the draft" : "Could not save", { description: errText(err) })) },
    });
  }, [saveError?.message, saveError?.conflict, retrySave, reloadDraft]);
  const saveRename = () => {
    const e = editing;
    setEditing(null);
    if (!e || !e.value.trim() || e.value.trim() === show(e.name).label) return;
    ed.renameDraft(e.name, e.value).catch((err) => toast.error("Could not rename the draft", { description: errText(err) }));
  };
  const confirmDelete = () => {
    const d = pendingDelete;
    setPendingDelete(null);
    if (!d) return;
    ed.deleteDraft(d.name).catch((err) => toast.error("Could not delete the draft", { description: errText(err) }));
  };
  const row = (d: DraftRow, sub: string, chip: number | null = null) => {
    const me = isMine(d);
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
            aria-label="Rename draft"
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
          {chip !== null && (
            <span className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-muted px-1.5 text-[10.5px] font-medium text-muted-foreground tabular-nums">{chip}</span>
          )}
        </DropdownMenuItem>
        {/* Radix opens a sub menu when the pointer rests on its trigger; this one opens only on click, Enter or Space. */}
        <DropdownMenuSub open={actionsFor === d.name} onOpenChange={(v) => !v && setActionsFor((n) => (n === d.name ? null : n))}>
          <DropdownMenuSubTrigger
            aria-label="More actions"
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
              <Edit01 size={14} /> Rename
            </DropdownMenuItem>
            {!deleteBlocked && (
              <DropdownMenuItem variant="destructive" onSelect={() => setPendingDelete(d)}>
                <Trash01 size={14} /> Delete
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
          if (!v) {
            setQ("");
            setEditing(null);
          }
        }}
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                disabled={!ed.draft}
                aria-label={[view.text, view.tipTitle, view.tipDetail].filter(Boolean).join(" · ")}
                data-slot-state={view.slot}
                className={cn(
                  BUTTON, view.lime ? LIME : NEUTRAL,
                )}
              >
                <PillSlotIcon slot={view.slot} lime={view.lime} />
                {view.text}
                {view.chip !== null && (
                  <span
                    className={cn(
                      "inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full px-1.5 text-[10.5px] font-medium tabular-nums",
                      view.lime ? "bg-brand-foreground/15" : "bg-muted text-muted-foreground",
                    )}
                  >
                    {view.chip}
                  </span>
                )}
                <ChevronDown size={14} className={cn("shrink-0", view.lime ? "opacity-80" : "text-muted-foreground")} />
              </button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent side="bottom" className="max-w-60">
            <span className="block font-semibold">{view.tipTitle}</span>
            {view.tipDetail && <span className="block opacity-70">{view.tipDetail}</span>}
          </TooltipContent>
        </Tooltip>
        <DropdownMenuContent align="end" className="max-h-[70vh] w-80 overflow-auto">
          {list.length > 8 && (
            <div className="relative p-1">
              <SearchMd size={14} className="absolute top-1/2 left-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                className="h-8 pl-8"
                placeholder="Search drafts"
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
                    Production <span className="ml-1 text-xs text-muted-foreground">live</span>
                  </span>
                  <LinkExternal01 size={14} className="text-muted-foreground" />
                </a>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}
          {currentRow && (
            <>
              <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Current draft</DropdownMenuLabel>
              {row(currentRow, [draftNote(currentRow), view.slot === "saving" ? "Saving…" : null].filter(Boolean).join(" · "), view.chip)}
            </>
          )}
          <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{currentRow ? "Other drafts" : "Drafts"}</DropdownMenuLabel>
          {others.length === 0 && <p className="px-2 py-1 text-xs text-muted-foreground">{needle ? "None match" : "None yet"}</p>}
          {others.map((d) => row(d, draftNote(d)))}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => void ed.newDraft()}>
            <Plus size={14} /> New draft
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            disabled={!view.canPublish}
            onSelect={() => setOpen(true)}
            className="justify-center bg-brand font-semibold text-brand-foreground focus:bg-brand/85 focus:text-brand-foreground data-[disabled]:bg-muted data-[disabled]:text-muted-foreground data-[disabled]:opacity-100"
          >
            Review &amp; publish{view.canPublish && view.chip !== null ? ` · ${view.chip}` : ""}
          </DropdownMenuItem>
          {view.publishNote && <p className="px-2 pt-1 pb-0.5 text-center text-xs text-muted-foreground">{view.publishNote}</p>}
        </DropdownMenuContent>
      </DropdownMenu>
      <PublishDialog open={open} onOpenChange={setOpen} />
      <AlertDialog open={pendingDelete !== null} onOpenChange={(v) => !v && setPendingDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {pendingDelete ? show(pendingDelete.name).label : "draft"}?</AlertDialogTitle>
            <AlertDialogDescription>Its unpublished changes are lost. The live site does not change.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={confirmDelete}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

const SAVE_TOAST = "draft-save-error";
const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

const VIA: Record<string, string> = { studio: "Studio", cli: "CLI", token: "API", "studio-agent": "Studio" };

/** When a draft was made: "today", "yesterday", "2 days ago". */
function draftWhen(d: DraftRow): string {
  const days = Math.floor((Date.now() - Date.parse(d.createdAt)) / 86_400_000);
  return Number.isNaN(days) ? "" : days <= 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;
}

/** How and when a draft was made: "Studio · 2 days ago". */
function draftNote(d: DraftRow): string {
  return [VIA[d.via] ?? d.via, draftWhen(d)].filter(Boolean).join(" · ");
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
const BUTTON = "flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-xs font-semibold whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-default";
const LIME = "bg-brand text-brand-foreground hover:bg-brand/85";
const NEUTRAL = "border border-border bg-card hover:bg-accent disabled:hover:bg-card";

/** "Publish ▾" while the editor loads, in the same box as DraftBar's button (neutral, as before the count is known). */
export function DraftBarSkeleton() {
  return (
    <div className={BAR} aria-hidden>
      <span className={cn(BUTTON, NEUTRAL, "pointer-events-none")}>
        Publish
        <ChevronDown size={14} className="shrink-0 text-muted-foreground" />
      </span>
    </div>
  );
}
