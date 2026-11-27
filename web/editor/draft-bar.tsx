// The top-right of the editor, as in Studio: the save state, the draft selector and the Publish button.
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
import { Check, ChevronDown, File04, Plus, Trash01 } from "@untitledui/icons";
import type { DraftRow } from "./cms";
import { useState } from "react";
import { blockLabel } from "./cms";
import { useEditor } from "./store";

export function DraftBar() {
  const ed = useEditor();
  const count = ed.changes ? Object.keys(ed.changes).length : 0;
  const [open, setOpen] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <SaveIndicator />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="sm" className="max-w-48" disabled={!ed.draft}>
            <File04 size={14} />
            <span className="truncate">{ed.draft?.name ?? "Loading…"}</span>
            <ChevronDown size={14} className="text-muted-foreground" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="max-h-[70vh] w-72 overflow-auto">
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
      <Button size="sm" disabled={!ed.draft || count === 0 || ed.save.kind === "saving"} onClick={() => setOpen(true)}>
        Publish
        {count > 0 && (
          <Badge size="sm" className="bg-primary-foreground/20 text-primary-foreground">
            {count}
          </Badge>
        )}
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

function SaveIndicator() {
  const { save } = useEditor();
  if (save.kind === "saving") return <span className="text-xs text-muted-foreground">Saving…</span>;
  if (save.kind === "saved") return <span className="text-xs text-muted-foreground">Saved</span>;
  if (save.kind === "error")
    return (
      <span className="max-w-56 truncate text-xs text-destructive" title={save.message}>
        {save.message}
      </span>
    );
  return null;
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
