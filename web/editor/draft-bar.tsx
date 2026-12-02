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
  DropdownMenuTrigger,
} from "@decocms/ui/components/dropdown-menu.tsx";
import { Input } from "@decocms/ui/components/input.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { Check, ChevronDown, LinkExternal01, Plus, SearchMd, Trash01 } from "@untitledui/icons";
import type { DraftRow } from "./cms";
import { useState } from "react";
import { blockLabel } from "./cms";
import { editCycleRunning, useEditor } from "./store";

/** Studio's draft palette; green is left for Production (the live site), as in Studio. */
const DRAFT_DOTS = ["bg-orange-500", "bg-violet-500", "bg-blue-500", "bg-pink-500", "bg-amber-500", "bg-teal-500"];
/** A draft's color, from its name: the same for everyone, on every screen. */
export function draftDot(name: string): string {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return DRAFT_DOTS[h % DRAFT_DOTS.length]!;
}
/** `tavano-bta0bjsm` → { who: "tavano", code: "bta0bjsm" }; other names stay whole. */
function splitName(name: string): { who: string; code: string | null } {
  const m = /^(.+)-([a-z0-9]{8})$/.exec(name);
  return m ? { who: m[1]!, code: m[2]! } : { who: name, code: null };
}
function DraftName({ name, you }: { name: string; you?: boolean }) {
  const { who, code } = splitName(name);
  return (
    <span className="min-w-0 truncate">
      {you && code ? "You" : who}
      {code && <span className="ml-1 text-xs font-normal text-muted-foreground">{code}</span>}
    </span>
  );
}

const OTHERS_SHOWN = 3;

/** The draft pill: the draft's color and name with the save state ("2 changes" / "Saved"), its menu (search,
 * Production, your drafts, other people's drafts folded to the latest three, new, discard), and Publish. */
export function DraftBar() {
  const ed = useEditor();
  const count = ed.changes ? Object.keys(ed.changes).length : 0;
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [all, setAll] = useState(false);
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
  const isMine = (d: DraftRow) => d.name.startsWith(`${ed.prefix}-`);
  const needle = q.trim().toLowerCase();
  const match = (d: DraftRow) => !needle || d.name.toLowerCase().includes(needle);
  const newest = (a: DraftRow, b: DraftRow) => b.createdAt.localeCompare(a.createdAt);
  const mine = list.filter((d) => isMine(d) && match(d)).sort(newest);
  const others = list.filter((d) => !isMine(d) && match(d)).sort(newest);
  const shownOthers = all || needle ? others : others.slice(0, OTHERS_SHOWN);
  const live = ed.draft?.previewUrl ? new URL(ed.draft.previewUrl).origin : null;
  const pick = (d: DraftRow) => d.name !== ed.draft?.name && ed.selectDraft(d.name);
  return (
    <div className="flex h-8 min-w-0 items-center rounded-full border border-border bg-card pr-0.5 pl-1">
      <DropdownMenu
        onOpenChange={(v) => {
          if (!v) {
            setQ("");
            setAll(false);
          }
        }}
      >
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            disabled={!ed.draft}
            title={state.title ?? (ed.local ? "The working tree of the checkout" : ed.draft ? `Draft ${ed.draft.name}` : undefined)}
            className="flex h-7 min-w-0 items-center gap-1.5 rounded-full px-2 text-xs transition-colors hover:bg-accent disabled:opacity-60"
          >
            <span className={cn("size-2 shrink-0 rounded-full", ed.draft ? draftDot(ed.draft.name) : "bg-muted-foreground")} />
            <span className="hidden min-w-0 font-medium lg:flex">{ed.local ? "Working tree" : ed.draft ? <DraftName name={ed.draft.name} you={isMine(ed.draft)} /> : "Loading…"}</span>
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
                    {ed.local ? "Dev server" : "Production"} <span className="ml-1 text-xs text-muted-foreground">{ed.local ? "local" : "live"}</span>
                  </span>
                  <LinkExternal01 size={14} className="text-muted-foreground" />
                </a>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}
          <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{ed.local ? "Checkout" : "Your drafts"}</DropdownMenuLabel>
          {mine.length === 0 && <p className="px-2 py-1 text-xs text-muted-foreground">{needle ? "None match" : "None yet"}</p>}
          {mine.map((d) => {
            const current = d.name === ed.draft?.name;
            return (
              <DropdownMenuItem key={d.name} onSelect={() => pick(d)} className={cn(current && "bg-accent/60")}>
                <span className={cn("size-2.5 shrink-0 rounded-full", draftDot(d.name))} />
                <span className="flex min-w-0 flex-1 flex-col">
                  {ed.local ? <span className="min-w-0 truncate">Working tree</span> : <DraftName name={d.name} you />}
                  <span className="truncate text-xs text-muted-foreground">
                    {[ed.local ? "Files in .deco/blocks" : draftNote(d), current && count > 0 ? `${count} ${count === 1 ? "change" : "changes"}` : null].filter(Boolean).join(" · ")}
                  </span>
                </span>
                {current && <Check size={14} />}
              </DropdownMenuItem>
            );
          })}
          {others.length > 0 && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Other people's drafts · {others.length}</DropdownMenuLabel>
              {shownOthers.map((d) => (
                <DropdownMenuItem key={d.name} onSelect={() => pick(d)} title={draftNote(d)}>
                  <span className={cn("size-2 shrink-0 rounded-full", draftDot(d.name))} />
                  <span className="flex min-w-0 flex-1">
                    <DraftName name={d.name} />
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground">{draftWhen(d)}</span>
                  {d.name === ed.draft?.name && <Check size={14} />}
                </DropdownMenuItem>
              ))}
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
          {!ed.local && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => void ed.newDraft()}>
                <Plus size={14} /> New draft
              </DropdownMenuItem>
              <DropdownMenuItem variant="destructive" onSelect={() => void ed.discardDraft()} disabled={!ed.draft}>
                <Trash01 size={14} /> Discard this draft
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <Button size="sm" className="h-7 shrink-0 rounded-full" disabled={!ed.draft || count === 0 || editCycleRunning(save, ed.previewCycle)} onClick={() => setOpen(true)}>
        {ed.local ? "Review" : "Publish"}
      </Button>
      <PublishDialog open={open} onOpenChange={setOpen} />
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

function PublishDialog({ open, onOpenChange }: { open: boolean; onOpenChange(v: boolean): void }) {
  const ed = useEditor();
  const [message, setMessage] = useState("");
  const [state, setState] = useState<{ kind: "idle" | "publishing" | "done" | "error"; text?: string }>({ kind: "idle" });
  const changes = Object.entries(ed.changes ?? {});
  const publish = async () => {
    setState({ kind: "publishing" });
    try {
      const rev = await ed.publish(message.trim() || `Changed ${changes.map(([n]) => blockLabel(n)).slice(0, 3).join(", ")}`);
      setState({ kind: "done", text: rev ? `Published release ${rev.slice(0, 10)}.` : "Nothing new to publish." });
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
          <DialogTitle>{ed.local ? "Changes in the working tree" : `Publish ${ed.draft?.name}`}</DialogTitle>
          <DialogDescription>
            {ed.local
              ? "The editor wrote these changes to the files in .deco/blocks of your checkout. To publish them, commit and push with your git tool (for example GitHub Desktop)."
              : "These changes go live on the site. You can roll back from Releases."}
          </DialogDescription>
        </DialogHeader>
        {state.kind === "done" ? (
          <p className="text-sm text-foreground">{state.text}</p>
        ) : (
          <div className="flex flex-col gap-3">
            <ul className="max-h-64 divide-y divide-border overflow-auto rounded-lg border border-border">
              {changes.length === 0 && (
                <li>
                  <Empty kind="none" size="inline" title={ed.local ? "No changes in the working tree" : "No changes in this draft"} />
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
            {!ed.local && <Input placeholder="What changed? (optional)" value={message} onChange={(e) => setMessage(e.target.value)} />}
            {state.kind === "error" && <p className="text-sm text-destructive">{state.text}</p>}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {state.kind === "done" || ed.local ? "Close" : "Cancel"}
          </Button>
          {state.kind !== "done" && !ed.local && (
            <Button onClick={() => void publish()} disabled={changes.length === 0 || state.kind === "publishing"}>
              {state.kind === "publishing" ? "Publishing…" : "Publish"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
