// The notice over a block that changed elsewhere since this tab opened it: who and when, what changed, and the way to
// the version of now. It only warns: every edit stays possible, and a save over someone's change still asks
// (conflict-dialog.tsx). See store.tsx, `stale`.
import { Button } from "@decocms/ui/components/button.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { AlertTriangle } from "@untitledui/icons";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { localeTag, tr } from "@/i18n/use-t.ts";
import { parseSections } from "@/components/sections-editor/parse-sections";
import { sectionDisplayLabel } from "@/components/sections-editor/section-title";
import type { RawSection } from "@/components/sections-editor/section-types";
import { decofileWithStubs } from "./cms";
import { sectionListLabel } from "./variants";
import { useMonitorTransport } from "./monitor";
import { authorLabel, usePeople, type Person } from "./people";
import { pageChanges, type PageChanges, type StaleBlock } from "./stale";
import { useEditor } from "./store";

/** "08:50", with the day when it is not today. */
function clock(ms: number): string {
  const d = new Date(ms);
  const today = d.toDateString() === new Date().toDateString();
  return d.toLocaleString(localeTag(), { hour: "2-digit", minute: "2-digit", ...(today ? {} : { day: "2-digit", month: "2-digit" }) });
}

/** Who changed it and when, then when this tab opened it; only what is known. */
export function staleDetail(s: StaleBlock, people: Map<string, Person>): string {
  const parts: string[] = [];
  if (s.how && s.at) {
    const time = clock(s.at * 1000);
    if (s.you) parts.push(tr("stale.byYou", { time }));
    else {
      const who = authorLabel(s.by, people) ?? tr("stale.someone");
      parts.push(tr(s.how === "saved" ? "stale.saved" : s.how === "published" ? "stale.published" : "stale.restored", { who, time }));
    }
  }
  if (s.openedAt) parts.push(tr("stale.openedAt", { time: clock(s.openedAt) }));
  return parts.join(" ");
}

type Read = { state: "reading" } | { state: "failed" } | { state: "done"; changes: PageChanges | null; exact: boolean };

export function StaleNotice({ name, isPage, variant = 0, className }: { name: string; isPage: boolean; variant?: number; className?: string }) {
  const s = useEditor().stale[name];
  // A newer change elsewhere is another notice: the list of what changed is read again.
  return s ? <Notice key={`${name}#${String(s.version)}`} name={name} stale={s} isPage={isPage} variant={variant} className={className} /> : null;
}

function Notice({ name, stale, isPage, variant, className }: { name: string; stale: StaleBlock; isPage: boolean; variant: number; className?: string }) {
  const ed = useEditor();
  const people = usePeople(useMonitorTransport());
  const [open, setOpen] = useState(false);
  const [read, setRead] = useState<Read>({ state: "reading" });
  const [busy, setBusy] = useState(false);
  const choose = ed.canWrite && ed.needsChoice(name);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setRead({ state: "reading" });
    ed.staleVersions(name).then(
      ({ from, to, exact }) => live && setRead({ state: "done", changes: to === undefined ? null : pageChanges(from, to, variant), exact }),
      () => live && setRead({ state: "failed" }),
    );
    return () => {
      live = false;
    };
  }, [open, name, variant]); // oxlint-disable-line react-hooks/exhaustive-deps -- read once for this version
  const act = async () => {
    setBusy(true);
    try {
      if (choose) await ed.compareStale(name);
      else {
        await ed.updatePage();
        toast.success(tr(isPage ? "stale.updatedPage" : "stale.updatedBlock"));
      }
    } catch (e) {
      toast.error(tr("stale.couldNotRead"), { description: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div role="status" data-testid="stale-notice" className={cn("flex items-start gap-2.5 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2.5 text-xs", className)}>
      <AlertTriangle size={16} className="mt-px shrink-0 text-warning" />
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium text-foreground">{tr(isPage ? "stale.pageTitle" : "stale.blockTitle")}</p>
        <p className="text-muted-foreground">{staleDetail(stale, people)}</p>
        {choose && <p className="mt-1 text-muted-foreground">{tr(stale.kind === "live" ? "stale.draftHasOwn" : "stale.notSaved")}</p>}
        {open && <Changes read={read} />}
        <div className="mt-2 flex flex-wrap gap-1.5">
          <Button size="sm" className="text-xs" disabled={busy} onClick={() => void act()}>
            {tr(choose ? "stale.compare" : isPage ? "stale.updatePage" : "stale.updateBlock")}
          </Button>
          <Button size="sm" variant="outline" className="text-xs" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            {tr(open ? "stale.hideChanges" : "stale.seeChanges")}
          </Button>
        </div>
      </div>
    </div>
  );
}

function Changes({ read }: { read: Read }) {
  const ed = useEditor();
  if (read.state !== "done") return <p className="mt-2 text-muted-foreground">{tr(read.state === "failed" ? "stale.couldNotRead" : "stale.reading")}</p>;
  const { changes, exact } = read;
  if (!changes) return <p className="mt-2">{tr("stale.deleted")}</p>;
  const decofile = decofileWithStubs(Object.keys(ed.index?.entries ?? {}), ed.blocks, ed.index);
  /** The name that the list of sections gives it. */
  const nameOf = (item: unknown): string => {
    const raw = item as RawSection;
    const p = parseSections([raw], decofile, true, ed.meta)[0];
    return p ? (p.isMultivariate ? sectionListLabel(p, raw) : sectionDisplayLabel(p, raw, ed.meta)) : "";
  };
  const label = { added: "stale.added", removed: "stale.removed", moved: "stale.moved", changed: "stale.changed" } as const;
  return (
    <div className="mt-2">
      {!exact && <p className="mb-1 text-muted-foreground">{tr("stale.comparedWithDraft")}</p>}
      <dl className="grid max-h-48 grid-cols-[auto_1fr] gap-x-3.5 gap-y-1 overflow-y-auto">
        {changes.sections.map((c) => (
          <div key={`${c.kind}${c.index}`} className="contents">
            <dt className="text-muted-foreground">{tr(label[c.kind])}</dt>
            <dd className="min-w-0 truncate text-foreground">{nameOf(c.item)}</dd>
          </div>
        ))}
        {changes.fields && (
          <div className="contents">
            <dt className="text-muted-foreground">{tr("stale.changed")}</dt>
            <dd className="text-foreground">{tr("stale.otherFields")}</dd>
          </div>
        )}
      </dl>
      {!changes.sections.length && !changes.fields && <p>{tr("stale.sameContent")}</p>}
    </div>
  );
}
