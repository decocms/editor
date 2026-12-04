// The top-right of the editor: the draft pill with the save state, the draft selector and the Publish button.
import { Empty } from "./empty";
import { Badge } from "@decocms/ui/components/badge.tsx";
import { Button } from "@decocms/ui/components/button.tsx";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@decocms/ui/components/dialog.tsx";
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
import { Check, ChevronDown, DotsVertical, Edit01, LinkExternal01, Plus, SearchMd, Trash01 } from "@untitledui/icons";
import type { DraftRow } from "./cms";
import { useMemo, useState } from "react";
import { displayDrafts, dotClass, draftAuthor } from "./draft-names";
import { blockLabel } from "./cms";
import { editCycleRunning, PURGE_WARNING, useEditor } from "./store";

const OTHERS_SHOWN = 3;

/** The draft pill: the draft's color and display name with the save state ("2 changes" / "Saved"), its menu (search,
 * Production, your drafts, other people's drafts folded to the latest three, new; ⋮ on each row to rename or delete),
 * and Publish. */
export function DraftBar() {
  const ed = useEditor();
  const count = ed.changes ? Object.keys(ed.changes).length : 0;
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [all, setAll] = useState(false);
  const [editing, setEditing] = useState<{ name: string; value: string } | null>(null);
  const [pendingDelete, setPendingDelete] = useState<DraftRow | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const save = ed.save;
  const state =
    save.kind === "error"
      ? { text: "Not saved", cls: "text-destructive", title: save.message }
      : editCycleRunning(save, ed.previewCycle)
        ? { text: "Saving…", cls: "text-muted-foreground animate-pulse" }
        : count > 0
          ? { text: `${count} ${count === 1 ? "change" : "changes"}`, cls: "text-muted-foreground" }
          : { text: "Saved", cls: "text-muted-foreground", icon: true };
  const list = ed.drafts ?? [];
  const shown = useMemo(() => displayDrafts(ed.draft && !list.some((d) => d.name === ed.draft!.name) ? [...list, ed.draft] : list, ed.labels), [list, ed.draft, ed.labels]);
  const show = (name: string) => shown.get(name) ?? { label: name, dot: dotClass(undefined, name), stored: false };
  const isMine = (d: DraftRow) => d.name.startsWith(`${ed.prefix}-`);
  const needle = q.trim().toLowerCase();
  const match = (d: DraftRow) => !needle || `${show(d.name).label} ${draftAuthor(d.name, isMine(d))} ${d.name}`.toLowerCase().includes(needle);
  const newest = (a: DraftRow, b: DraftRow) => b.createdAt.localeCompare(a.createdAt);
  const mineAll = list.filter(isMine);
  const mine = mineAll.filter(match).sort(newest);
  const others = list.filter((d) => !isMine(d) && match(d)).sort(newest);
  const shownOthers = all || needle ? others : others.slice(0, OTHERS_SHOWN);
  const live = ed.draft?.previewUrl ? new URL(ed.draft.previewUrl).origin : null;
  const pick = (d: DraftRow) => d.name !== ed.draft?.name && ed.selectDraft(d.name);
  const current = ed.draft ? show(ed.draft.name) : null;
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
  const row = (d: DraftRow, sub: string | null) => {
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
      <div key={d.name} className={cn("group flex min-h-11 items-center rounded-lg", selected && "bg-accent/60")}>
        <DropdownMenuItem onSelect={() => pick(d)} title={`Draft ${d.name}`} className="min-w-0 flex-1 self-stretch py-2">
          <span className={cn("size-2.5 shrink-0 rounded-full", dot)} />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="min-w-0 truncate">
              {label}
              <span className="ml-1.5 text-xs font-normal text-muted-foreground">{draftAuthor(d.name, me)}</span>
            </span>
            {sub && <span className="truncate text-xs text-muted-foreground">{sub}</span>}
          </span>
          {!sub && <span className="shrink-0 text-xs text-muted-foreground">{draftWhen(d)}</span>}
          {selected && <Check size={14} />}
        </DropdownMenuItem>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger
            aria-label="More actions"
            className="mr-1 size-7 shrink-0 justify-center p-0 opacity-0 group-hover:opacity-100 focus:opacity-100 data-[state=open]:opacity-100 [&>svg:last-child]:hidden"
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
            <DropdownMenuItem variant="destructive" disabled={deleteBlocked} onSelect={() => setPendingDelete(d)}>
              <Trash01 size={14} /> Delete
            </DropdownMenuItem>
            {deleteBlocked && <p className="max-w-48 px-2 pb-1.5 text-xs text-muted-foreground">Keep at least one draft</p>}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      </div>
    );
  };
  return (
    <div className="flex h-8 min-w-0 items-center rounded-full border border-border bg-card pr-0.5 pl-1">
      <DropdownMenu
        onOpenChange={(v) => {
          if (!v) {
            setQ("");
            setAll(false);
            setEditing(null);
          }
        }}
      >
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            disabled={!ed.draft}
            title={state.title ?? (ed.draft ? `Draft ${ed.draft.name}` : undefined)}
            className="flex h-7 min-w-0 items-center gap-1.5 rounded-full px-2 text-xs transition-colors hover:bg-accent disabled:opacity-60"
          >
            <span className={cn("size-2 shrink-0 rounded-full", current ? current.dot : "bg-muted-foreground")} />
            <span className="hidden min-w-0 max-w-36 font-medium lg:flex">{current ? <span className="min-w-0 truncate">{current.label}</span> : "Loading…"}</span>
            <span className={cn("hidden shrink-0 items-center gap-1 sm:inline-flex", state.cls)}>
              <span className="hidden lg:inline">·</span>
              {state.icon && <Check size={12} />}
              {state.text}
            </span>
            <ChevronDown size={14} className="shrink-0 text-muted-foreground" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="max-h-[70vh] w-80 overflow-auto">
          {save.kind === "error" && <p className="px-2 py-1.5 text-xs text-destructive">{save.message}</p>}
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
          <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Your drafts</DropdownMenuLabel>
          {mine.length === 0 && <p className="px-2 py-1 text-xs text-muted-foreground">{needle ? "None match" : "None yet"}</p>}
          {mine.map((d) =>
            row(d, [draftNote(d), d.name === ed.draft?.name && count > 0 ? `${count} ${count === 1 ? "change" : "changes"}` : null].filter(Boolean).join(" · ")),
          )}
          {others.length > 0 && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Other people's drafts · {others.length}</DropdownMenuLabel>
              {shownOthers.map((d) => row(d, null))}
              {shownOthers.length < others.length && (
                <DropdownMenuItem
                  className="text-xs text-muted-foreground"
                  onSelect={(e) => {
                    e.preventDefault();
                    setAll(true);
                  }}
                >
                  Show all {others.length} <ChevronDown size={12} />
                </DropdownMenuItem>
              )}
            </>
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
      <PublishDialog open={open} onOpenChange={setOpen} title={current?.label ?? ed.draft?.name} />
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

function PublishDialog({ open, onOpenChange, title }: { open: boolean; onOpenChange(v: boolean): void; title?: string }) {
  const ed = useEditor();
  const [message, setMessage] = useState("");
  const [state, setState] = useState<{ kind: "idle" | "publishing" | "done" | "error"; text?: string }>({ kind: "idle" });
  const changes = Object.entries(ed.changes ?? {});
  const publish = async () => {
    setState({ kind: "publishing" });
    try {
      const { revision: rev, purgeFailed } = await ed.publish(message.trim() || `Changed ${changes.map(([n]) => blockLabel(n)).slice(0, 3).join(", ")}`);
      const text = rev ? `Published release ${rev.slice(0, 10)}.` : "Nothing new to publish.";
      setState({ kind: "done", text: purgeFailed ? `${rev ? "Published." : text} ${PURGE_WARNING}` : text });
      setMessage("");
    } catch (e) {
      setState({ kind: "error", text: e instanceof Error ? e.message : String(e) });
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        onOpenChange(v);
        if (!v) setState({ kind: "idle" });
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Publish {title}</DialogTitle>
          <DialogDescription>These changes go live on the site. You can roll back from Releases.</DialogDescription>
        </DialogHeader>
        {state.kind === "done" ? (
          <p className="text-sm text-foreground">{state.text}</p>
        ) : (
          <div className="flex flex-col gap-3">
            <ul className="max-h-64 divide-y divide-border overflow-auto rounded-lg border border-border">
              {changes.length === 0 && (
                <li>
                  <Empty kind="none" size="inline" title="No changes in this draft" />
                </li>
              )}
              {changes.map(([name, c]) => (
                <li key={name} className="flex items-center gap-2 px-3 py-2 text-sm">
                  <Badge variant={c.kind === "delete" ? "destructive" : c.baseVersion ? "secondary" : "success"} size="sm">
                    {c.kind === "delete" ? "Deleted" : c.baseVersion ? "Changed" : "New"}
                  </Badge>
                  <span className="min-w-0 flex-1 truncate">{blockLabel(name)}</span>
                  <Button variant="ghost" size="xs" onClick={() => void ed.discardChanges([name])} disabled={state.kind === "publishing"}>
                    Discard
                  </Button>
                </li>
              ))}
            </ul>
            <Input placeholder="What changed? (optional)" value={message} onChange={(e) => setMessage(e.target.value)} />
            {state.kind === "error" && <p className="text-sm text-destructive">{state.text}</p>}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {state.kind === "done" ? "Close" : "Cancel"}
          </Button>
          {state.kind !== "done" && (
            <Button onClick={() => void publish()} disabled={changes.length === 0 || state.kind === "publishing"}>
              {state.kind === "publishing" ? "Publishing…" : "Publish"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
