// Experiments and Calendar: the two well-known blocks of a v8 site (`experiments`, type `split-traffic`: test name →
// share of visitors; `campaigns`, type `calendar`: campaign name → { start, end }). Edits go into the current draft like
// any other block and go live with Publish. Variants that use them are edited on the sections (`multivariate`).
import { Empty } from "./empty";
import {
  experimentStatus,
  namedRuleKindInfo,
  namedRuleSupport,
  readNamedRuleBlock,
  withNamedRuleEntry,
  withoutNamedRuleEntry,
  type CampaignWindow,
  type NamedRuleKind,
} from "@/components/sections-editor/named-rules";
import { Badge } from "@decocms/ui/components/badge.tsx";
import { Button } from "@decocms/ui/components/button.tsx";
import { Input } from "@decocms/ui/components/input.tsx";
import { Skeleton } from "@decocms/ui/components/skeleton.tsx";
import { Plus, Trash01 } from "@untitledui/icons";
import { useEffect, useState } from "react";
import { useEditor } from "./store";

const COPY = {
  experiments: {
    emptyTitle: "No tests yet",
    emptyBody: "A test splits visitors: the share you set sees the variants that use it.",
    missingTitle: "No A/B tests on this site",
    placeholder: "New test name",
    missing: "This site's schema has no built-in experiments (split-traffic). Update @decocms/blocks and run deco schema.",
  },
  campaigns: {
    emptyTitle: "No campaigns yet",
    emptyBody: "A campaign is a time window; variants that use it show only inside the window.",
    missingTitle: "No campaigns on this site",
    placeholder: "New campaign name",
    missing: "This site's schema has no built-in calendar (calendar and campaign). Update @decocms/blocks and run deco schema.",
  },
} as const;

/** `2026-11-28T00:00:00-03:00` ↔ the value of a datetime-local input (in the browser's zone). */
function toLocalInput(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function fromLocalInput(v: string): string | undefined {
  if (!v) return undefined;
  const d = new Date(v);
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  const pad = (n: number) => String(Math.floor(Math.abs(n))).padStart(2, "0");
  return `${v}:00${sign}${pad(off / 60)}:${pad(off % 60)}`;
}

function campaignStatus(w: CampaignWindow, now = Date.now()): "scheduled" | "running" | "ended" | "always" {
  const s = w.start ? Date.parse(w.start) : null;
  const e = w.end ? Date.parse(w.end) : null;
  if (s === null && e === null) return "always";
  if (s !== null && now < s) return "scheduled";
  if (e !== null && now >= e) return "ended";
  return "running";
}

export function RulesView({ kind }: { kind: NamedRuleKind }) {
  const ed = useEditor();
  const info = namedRuleKindInfo(kind);
  const key = info.blockKey;
  const inIndex = !!ed.index?.entries[key] && ed.index.draft[key]?.operation !== "delete";
  useEffect(() => {
    if (inIndex && !ed.blocks[key]) void ed.load([key]).catch(() => {});
  }, [inIndex, key, ed.blocks[key]]);
  const [name, setName] = useState("");

  if (ed.error) return <p className="p-6 text-sm text-destructive">{ed.error}</p>;
  if (!ed.draft || !ed.index || (inIndex && !ed.blocks[key]))
    return (
      <div className="flex flex-col gap-2 p-6">
        {!ed.draft && ed.drafts !== null ? <OpenDraft /> : <Skeleton className="h-24" />}
      </div>
    );
  const support = namedRuleSupport(ed.meta, kind);
  if (support === "missing") return <Empty kind="setup" title={COPY[kind].missingTitle} body={COPY[kind].missing} />;
  const decofile = inIndex ? { [key]: ed.blocks[key]!.body } : {};
  const read = readNamedRuleBlock(decofile, kind);
  if (read.kind === "conflict")
    return (
      <Empty kind="error" title="Unexpected block type" body={`The block “${key}” has the type “${read.resolveType}”, not ${info.resolveType}. It is left as it is.`} />
    );
  const names = Object.keys(read.values);
  const save = (block: Record<string, unknown>) => ed.edit(key, block);
  const add = () => {
    const n = name.trim();
    if (!n || n === "__resolveType" || Object.hasOwn(read.values, n)) return;
    save(withNamedRuleEntry(read.block, kind, n, kind === "experiments" ? 50 : ({} as never)));
    setName("");
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-6">
        {support === "replaced" && (
          <p className="rounded-lg border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
            This site defines {info.resolveType} or {info.matcher} itself, so its code decides what these values mean.
          </p>
        )}
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <Input placeholder={COPY[kind].placeholder} value={name} onChange={(e) => setName(e.target.value)} />
          <Button type="submit" variant="outline" disabled={!name.trim() || Object.hasOwn(read.values, name.trim())}>
            <Plus size={14} /> Add
          </Button>
        </form>
        {names.length === 0 && <Empty kind="none" size="inline" title={COPY[kind].emptyTitle} body={COPY[kind].emptyBody} className="rounded-xl border border-dashed border-border" />}
        <ul className="divide-y divide-border rounded-xl border border-border">
          {names.map((n) => (
            <li key={n} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <span className="min-w-0 flex-1 truncate text-sm font-medium">{n}</span>
              {kind === "experiments" ? (
                <ShareEditor share={read.values[n] as number} onChange={(v) => save(withNamedRuleEntry(read.block, "experiments", n, v))} />
              ) : (
                <WindowEditor window={read.values[n] as CampaignWindow} onChange={(v) => save(withNamedRuleEntry(read.block, "campaigns", n, v))} />
              )}
              <Button variant="ghost" size="icon-sm" aria-label={`Delete ${n}`} onClick={() => save(withoutNamedRuleEntry(read.block, n))}>
                <Trash01 size={14} />
              </Button>
            </li>
          ))}
        </ul>
        {read.invalid.length > 0 && (
          <p className="text-xs text-muted-foreground">
            Not shown, the saved value can't be read: {read.invalid.join(", ")}. Fix them in Content → Blocks → {key}.
          </p>
        )}
        {ed.changes?.[key] && <p className="text-xs text-muted-foreground">Changed in this draft. Publish to make it live.</p>}
      </div>
    </div>
  );
}

function OpenDraft() {
  const ed = useEditor();
  return (
    <Empty kind="none" title="No draft yet" body="Changes are made in a draft, then published." actions={[{ label: "Start a draft", primary: true, onClick: () => void ed.ensureDraft() }]} />
  );
}

function ShareEditor({ share, onChange }: { share: number; onChange(v: number): void }) {
  const status = experimentStatus(share);
  return (
    <div className="flex items-center gap-3">
      <input type="range" min={0} max={100} step={1} value={share} onChange={(e) => onChange(Number(e.target.value))} className="w-36 accent-primary" aria-label="Share of visitors" />
      <span className="w-10 text-right text-sm tabular-nums">{share}%</span>
      <Badge size="sm" variant={status === "running" ? "success" : status === "everyone" ? "info" : "secondary"}>
        {status === "running" ? "Running" : status === "everyone" ? "Everyone" : "Off"}
      </Badge>
    </div>
  );
}

function WindowEditor({ window: w, onChange }: { window: CampaignWindow; onChange(v: CampaignWindow): void }) {
  const status = campaignStatus(w);
  const set = (bound: "start" | "end", v: string) => {
    const next = { ...w, [bound]: fromLocalInput(v) };
    if (!next[bound]) delete next[bound];
    onChange(next);
  };
  const bad = !!w.start && !!w.end && Date.parse(w.end) <= Date.parse(w.start);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Input type="datetime-local" className="h-8 w-48" aria-label="Start" value={toLocalInput(w.start)} onChange={(e) => set("start", e.target.value)} />
      <span className="text-xs text-muted-foreground">to</span>
      <Input type="datetime-local" className="h-8 w-48" aria-label="End" value={toLocalInput(w.end)} onChange={(e) => set("end", e.target.value)} />
      <Badge size="sm" variant={bad ? "destructive" : status === "running" ? "success" : status === "scheduled" ? "info" : "secondary"}>
        {bad ? "Ends before it starts" : status === "running" ? "Running" : status === "scheduled" ? "Scheduled" : status === "ended" ? "Ended" : "Always"}
      </Badge>
    </div>
  );
}
