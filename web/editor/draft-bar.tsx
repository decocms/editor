// The top-right of the editor: the draft pill with the save state, the draft selector and the Publish button.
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
import { Check, ChevronDown, Plus, Trash01 } from "@untitledui/icons";
import type { DraftRow } from "./cms";
import { useState } from "react";
import { blockLabel } from "./cms";
import { useEditor } from "./store";

/** The draft pill: the save state (a dot and "2 changes" / "All saved"), the draft's name with its menu (switch, new,
 * discard), and Publish inside the pill. */
export function DraftBar() {
  const ed = useEditor();
  const count = ed.changes ? Object.keys(ed.changes).length : 0;
  const [open, setOpen] = useState(false);
  const save = ed.save;
  const state =
    save.kind === "error"
      ? { dot: "bg-destructive", text: "Not saved", title: save.message }
      : save.kind === "saving"
        ? { dot: "bg-muted-foreground animate-pulse", text: "Saving…" }
        : count > 0
          ? { dot: "bg-warning", text: `${count} ${count === 1 ? "change" : "changes"}` }
          : { dot: "bg-success", text: "All saved" };
  return (
    <div className="flex h-8 min-w-0 items-center rounded-full border border-border bg-card pr-0.5 pl-1">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            disabled={!ed.draft}
            title={state.title ?? (ed.draft ? `Draft ${ed.draft.name}` : undefined)}
            className="flex h-7 min-w-0 items-center gap-1.5 rounded-full px-2 text-xs transition-colors hover:bg-accent disabled:opacity-60"
          >
            <span className={cn("size-1.5 shrink-0 rounded-full", state.dot)} />
            <span className={cn("hidden shrink-0 sm:inline", save.kind === "error" && "text-destructive")}>{state.text}</span>
            <span className="hidden min-w-0 truncate text-muted-foreground lg:inline">· {ed.draft?.name ?? "Loading…"}</span>
            <ChevronDown size={14} className="shrink-0 text-muted-foreground" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="max-h-[70vh] w-72 overflow-auto">
          {save.kind === "error" && <p className="px-2 py-1.5 text-xs text-destructive">{save.message}</p>}
          {(() => {
            const all = ed.drafts ?? [];
            const mine = all.filter((d) => d.name.startsWith(`${ed.prefix}-`));
            const others = all.filter((d) => !d.name.startsWith(`${ed.prefix}-`));
            const row = (d: DraftRow) => (
              <DropdownMenuItem key={d.name} onSelect={() => d.name !== ed.draft?.name && ed.selectDraft(d.name)}>
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{d.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">{draftNote(d)}</span>
                </span>
                {d.name === ed.draft?.name && <Check size={14} />}
              </DropdownMenuItem>
            );
            return (
              <>
                <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Your drafts</DropdownMenuLabel>
                {mine.length ? mine.map(row) : <p className="px-2 py-1 text-xs text-muted-foreground">None yet</p>}
                {others.length > 0 && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Other people's drafts</DropdownMenuLabel>
                    {others.map(row)}
                  </>
                )}
              </>
            );
          })()}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => void ed.newDraft()}>
            <Plus size={14} /> New draft
          </DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onSelect={() => void ed.discardDraft()} disabled={!ed.draft}>
            <Trash01 size={14} /> Discard this draft
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Button size="sm" className="h-7 shrink-0 rounded-full" disabled={!ed.draft || count === 0 || save.kind === "saving"} onClick={() => setOpen(true)}>
        Publish
      </Button>
      <PublishDialog open={open} onOpenChange={setOpen} />
    </div>
  );
}

const VIA: Record<string, string> = { studio: "Studio", cli: "CLI", token: "API", "studio-agent": "Studio agent" };

/** How and when a draft was made: "Studio · 2 days ago". */
function draftNote(d: DraftRow): string {
  const days = Math.floor((Date.now() - Date.parse(d.createdAt)) / 86_400_000);
  const when = Number.isNaN(days) ? "" : days <= 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;
  return [VIA[d.via] ?? d.via, when].filter(Boolean).join(" · ");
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
          <DialogTitle>Publish {ed.draft?.name}</DialogTitle>
          <DialogDescription>These changes go live on the site. You can roll back from Releases.</DialogDescription>
        </DialogHeader>
        {state.kind === "done" ? (
          <p className="text-sm text-foreground">{state.text}</p>
        ) : (
          <div className="flex flex-col gap-3">
            <ul className="max-h-64 divide-y divide-border overflow-auto rounded-lg border border-border">
              {changes.length === 0 && <li className="px-3 py-2 text-sm text-muted-foreground">No changes in this draft.</li>}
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
