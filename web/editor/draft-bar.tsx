// The top-right of the editor: the draft pill with the save state, the draft selector and the Publish button.
import { PublishDialog } from "./publish-dialog";
import { Button } from "@decocms/ui/components/button.tsx";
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
import { AlertCircle, ChevronDown, DotsVertical, Edit01, LinkExternal01, Plus, SearchMd, SwitchHorizontal01, Trash01 } from "@untitledui/icons";
import { Tooltip, TooltipContent, TooltipTrigger } from "@decocms/ui/components/tooltip.tsx";
import { pillView, type PillSlot } from "./draft-pill";
import type { DraftRow } from "./cms";
import { useMemo, useState } from "react";
import { displayDrafts, dotClass } from "./draft-names";
import { editCycleRunning, useEditor } from "./store";

/** The draft pill (24px): a status slot (the draft's dot, a spinner while saving, ! on a failed save, ⇄ on a conflict), the display name and a change count; details in its tooltip. Its menu
 * has the error or conflict with Retry / Reload on top, then search, Production, the drafts (newest first), new; ⋮ on each row to rename or delete),
 * and Publish. */
export function DraftBar() {
  const ed = useEditor();
  const count = ed.changes ? Object.keys(ed.changes).length : 0;
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState<{ name: string; value: string } | null>(null);
  // The draft whose ⋮ menu is open.
  const [actionsFor, setActionsFor] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<DraftRow | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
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
  const live = ed.draft?.previewUrl ? new URL(ed.draft.previewUrl).origin : null;
  const pick = (d: DraftRow) => d.name !== ed.draft?.name && ed.selectDraft(d.name);
  const current = ed.draft ? show(ed.draft.name) : null;
  const view = pillView({
    status: ed.draftStatus,
    label: current?.label ?? null,
    count,
    saving: editCycleRunning(save, ed.previewCycle),
    error: save.kind === "error" ? { message: save.message, conflict: !!save.conflict } : null,
  });
  const [busy, setBusy] = useState(false);
  const headAction = (run: () => Promise<void>) => {
    setBusy(true);
    run()
      .catch((err) => setFailure(err instanceof Error ? err.message : String(err)))
      .finally(() => setBusy(false));
  };
  const saveRename = () => {
    const e = editing;
    setEditing(null);
    if (!e || !e.value.trim() || e.value.trim() === show(e.name).label) return;
    ed.renameDraft(e.name, e.value).catch((err) => setFailure(`Could not rename the draft: ${err instanceof Error ? err.message : String(err)}`));
  };
  const confirmDelete = () => {
    const d = pendingDelete;
    setPendingDelete(null);
    if (!d) return;
    ed.deleteDraft(d.name).catch((err) => setFailure(`Could not delete the draft: ${err instanceof Error ? err.message : String(err)}`));
  };
  const row = (d: DraftRow, sub: string) => {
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
    <div className="flex h-8 min-w-0 items-center gap-1.5">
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
                aria-label={[view.tipTitle, view.tipDetail].filter(Boolean).join(" · ")}
                data-slot-state={view.slot}
                className="flex h-6 min-w-0 items-center gap-1.5 rounded-full border border-border bg-card pr-1.5 pl-2 text-xs transition-colors hover:bg-accent disabled:cursor-default disabled:hover:bg-card"
              >
                <PillSlotIcon slot={view.slot} dot={current?.dot} />
                {view.slot === "loading" || view.slot === "creating" ? (
                  <span className="hidden h-2 w-12 animate-pulse rounded bg-muted sm:block" />
                ) : (
                  <span className="hidden max-w-24 min-w-0 truncate font-medium sm:block">{current?.label}</span>
                )}
                {count > 0 && view.slot !== "loading" && view.slot !== "creating" && (
                  <span className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-muted px-1.5 text-[10.5px] font-medium text-muted-foreground tabular-nums">
                    {count}
                  </span>
                )}
                <ChevronDown size={12} className="hidden shrink-0 text-muted-foreground sm:block" />
              </button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent side="bottom" className="max-w-60">
            <span className="block font-semibold">{view.tipTitle}</span>
            {view.tipDetail && <span className="block opacity-70">{view.tipDetail}</span>}
          </TooltipContent>
        </Tooltip>
        <DropdownMenuContent align="end" className="max-h-[70vh] w-80 overflow-auto">
          {view.head && (
            <div
              className={cn(
                "mb-1 flex items-start gap-1.5 border-b border-border px-2 py-1.5 text-xs",
                view.head.tone === "error" ? "text-destructive" : view.head.tone === "warn" ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground",
              )}
            >
              {view.head.tone === "error" && <AlertCircle size={14} className="mt-px shrink-0" />}
              {view.head.tone === "warn" && <SwitchHorizontal01 size={14} className="mt-px shrink-0" />}
              <span className="min-w-0 flex-1">{view.head.text}</span>
              {view.head.action && (
                <button
                  type="button"
                  disabled={busy}
                  className="shrink-0 font-medium underline underline-offset-2 disabled:opacity-50"
                  onClick={() => headAction(view.head!.action === "retry" ? ed.retrySave : ed.reloadDraft)}
                >
                  {view.head.action === "retry" ? "Retry" : "Reload"}
                </button>
              )}
            </div>
          )}
          {failure && <p className="px-2 py-1.5 text-xs text-destructive">{failure}</p>}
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
          <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Drafts</DropdownMenuLabel>
          {matching.length === 0 && <p className="px-2 py-1 text-xs text-muted-foreground">{needle ? "None match" : "None yet"}</p>}
          {matching.map((d) =>
            row(d, [draftNote(d), d.name === ed.draft?.name && count > 0 ? `${count} ${count === 1 ? "change" : "changes"}` : null].filter(Boolean).join(" · ")),
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => void ed.newDraft()}>
            <Plus size={14} /> New draft
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Button size="sm" className="h-7 shrink-0 rounded-full" disabled={!ed.draft || count === 0 || editCycleRunning(save, ed.previewCycle)} onClick={() => setOpen(true)}>
        Publish
      </Button>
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

/** The pill's status slot. */
function PillSlotIcon({ slot, dot }: { slot: PillSlot; dot: string | undefined }) {
  switch (slot) {
    case "loading":
    case "saving":
      return <span aria-hidden className="size-2.5 shrink-0 animate-spin rounded-full border-[1.5px] border-border border-t-muted-foreground" />;
    case "creating":
      return <span aria-hidden className="size-2 shrink-0 animate-pulse rounded-full bg-muted-foreground/50" />;
    case "error":
      return (
        <span aria-hidden className="flex size-3 shrink-0 items-center justify-center rounded-full bg-destructive text-[9px] leading-none font-bold text-white">
          !
        </span>
      );
    case "conflict":
      return (
        <span aria-hidden className="flex size-3 shrink-0 items-center justify-center rounded-full bg-amber-500 text-white">
          <SwitchHorizontal01 size={8} strokeWidth={3} />
        </span>
      );
    default:
      return <span aria-hidden className={cn("size-[7px] shrink-0 rounded-full", dot ?? "bg-muted-foreground")} />;
  }
}
