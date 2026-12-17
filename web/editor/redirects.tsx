// Redirects: the rules of the site's redirects block (`Redirects`, type `redirects`) as one table, edited in the open
// draft like Content (the draft pill, the conditional save, the change count, Publish). The whole list is one block,
// so two people who change it in the same draft conflict on the block. Production (live) and a person who may only
// read see the table without the controls. Redirects kept outside the CMS (a site's KV or a CSV in its repository)
// are not here. Data: ./redirects-data.ts.
import { tr, trn } from "@/i18n/use-t.ts";
import { Button } from "@decocms/ui/components/button.tsx";
import { Skeleton } from "@decocms/ui/components/skeleton.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { AlertTriangle, ArrowDown, ArrowUp, Download01, Eye, FlipBackward, InfoCircle, Plus, SearchMd, Trash01 } from "@untitledui/icons";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { toast } from "sonner";
import { DraftBar, DraftBarSkeleton, ViewOnlyNoDraft } from "./draft-bar";
import { Empty } from "./empty";
import { useFocusAction } from "./focus";
import {
  addRule,
  blockBytes,
  diffRules,
  emptyBlock,
  insertRule,
  isError,
  isExactQuery,
  MAX_BLOCK_BYTES,
  moveRule,
  readRules,
  REDIRECTS_BLOCK,
  redirectsBlockOf,
  removeRule,
  ruleWarnings,
  rulesCsv,
  STATUS_CHOICES,
  updateRule,
  writeBlock,
  type Rule,
  type Warning,
} from "./redirects-data";
import { useEditor } from "./store";
import { Segmented } from "./ui/segmented";
import { SectionBody, SectionHeader } from "./ui/section";

/** Rows drawn at once: a long list is found with the search. */
const ROW_LIMIT = 300;

type Filter = "all" | "changed" | "warnings" | "query";
type Mode = "draft" | "live";

export const statusLabel = (s: number) => tr(s === 301 || s === 308 ? "redirects.permanent" : "redirects.temporary", { code: s });

export function warningText(w: Warning): string {
  switch (w.kind) {
    case "fromSlash":
      return tr("redirects.warnFromSlash");
    case "emptyTo":
      return tr("redirects.warnEmptyTo");
    case "badTo":
      return tr("redirects.warnBadTo");
    case "root":
      return tr("redirects.warnRoot");
    case "loop":
      return tr("redirects.warnLoop");
    case "duplicate":
      return tr("redirects.warnDuplicate", { n: w.winner + 1 });
    case "chain":
      return tr("redirects.warnChain", { to: w.to });
  }
}

/** Live's copy of the block: the draft's when the draft did not change it, else the base side of `changes.get`. */
function useLiveRules(name: string | null, draftRules: Rule[] | null): Rule[] | null {
  const ed = useEditor();
  const change = name ? ed.changes?.[name] : undefined;
  const draft = ed.draft?.name ?? null;
  const key = change && name && draft ? `${draft}|${name}|${change.baseVersion ?? ""}|${ed.releasesTick}` : null;
  const [read, setRead] = useState<{ key: string; rules: Rule[] } | null>(null);
  useEffect(() => {
    if (!key || !change?.baseVersion || !name || !draft) return;
    let on = true;
    ed.client.changesGet(draft, [name]).then(
      (r) => on && setRead({ key, rules: readRules(r.entries[name]?.before ?? null) }),
      () => on && setRead({ key, rules: [] }),
    );
    return () => void (on = false);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!name) return [];
  if (!change) return draftRules;
  if (!change.baseVersion) return [];
  return read?.key === key ? read.rules : null;
}

export function RedirectsView() {
  const ed = useEditor();
  const name = redirectsBlockOf(ed.index);
  const [mode, setMode] = useState<Mode>("draft");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [focusFirst, setFocusFirst] = useState(false);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    void ed.ensureDraft().catch(() => {});
  }, [ed.ensureDraft]);
  const loaded = name ? ed.blocks[name] : undefined;
  useEffect(() => {
    if (name && !loaded) void ed.load([name]).catch(() => {});
  }, [name, !!loaded]); // eslint-disable-line react-hooks/exhaustive-deps

  const body = loaded?.body;
  const draftRules = useMemo(() => (loaded ? readRules(body) : null), [loaded, body]);
  const liveRules = useLiveRules(name, draftRules);
  const rules = mode === "live" ? liveRules : draftRules;
  const bytes = useMemo(() => (loaded ? blockBytes(body) : 0), [loaded, body]);
  const tooLarge = bytes > MAX_BLOCK_BYTES;
  const readOnly = mode === "live" || !ed.canWrite || !ed.draft || tooLarge;

  const warnings = useMemo(() => ruleWarnings(rules ?? []), [rules]);
  const diff = useMemo(() => (mode === "draft" && rules && liveRules ? diffRules(liveRules, rules) : null), [mode, rules, liveRules]);
  const changeCount = diff ? diff.rows.size + diff.deleted.length : 0;

  // Changes read the newest list, so an undo after another change keeps both.
  const current = useRef<Rule[]>([]);
  current.current = draftRules ?? [];
  const commit = (next: Rule[]) => {
    if (!name || readOnly) return false;
    const block = writeBlock(body, next);
    if (blockBytes(block) > MAX_BLOCK_BYTES) {
      toast.error(tr("redirects.tooLargeToSave"));
      return false;
    }
    ed.edit(name, block);
    return true;
  };
  const add = () => {
    if (!commit(addRule(current.current))) return;
    setQuery("");
    setFilter("all");
    setFocusFirst(true);
  };
  const remove = (i: number) => {
    const rule = current.current[i];
    if (!rule || !commit(removeRule(current.current, i))) return;
    toast.success(tr("redirects.deleted", { from: rule.from }), { action: { label: tr("content.undo"), onClick: () => void commit(insertRule(current.current, i, rule)) } });
  };
  const exportCsv = () => {
    const list = rules ?? [];
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([rulesCsv(list)], { type: "text/csv" }));
    a.download = `redirects-${mode === "live" ? "production" : (ed.draft?.name ?? "draft")}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    toast.success(trn("redirects.exported", list.length));
  };
  const create = async () => {
    setCreating(true);
    try {
      await ed.create(REDIRECTS_BLOCK, emptyBlock());
    } catch (e) {
      toast.error(tr("redirects.couldNotCreate"), { description: e instanceof Error ? e.message : String(e) });
    } finally {
      setCreating(false);
    }
  };
  useFocusAction({ label: tr("redirects.newRule"), icon: Plus, run: add, disabled: readOnly || !rules });

  const header = (
    <SectionHeader
      title={tr("redirects.title")}
      description={rules ? trn("redirects.count", rules.length) : tr("redirects.description")}
      views={
        name ? (
          <Segmented<Mode>
            label={tr("redirects.whichRules")}
            value={mode}
            onChange={setMode}
            options={[
              ["draft", tr("redirects.thisDraft")],
              ["live", tr("common.production")],
            ]}
          />
        ) : undefined
      }
      actions={<DraftBar />}
    />
  );

  const status = ed.draftStatus;
  const loading = status === "loading" || status === "creating" || (status === "ready" && !ed.index) || (!!name && (!rules || (mode === "draft" && !liveRules)));
  if (ed.error || loading || status === "none" || !name || !rules)
    return (
      <>
        {header}
        <SectionBody
          error={ed.error}
          loading={loading}
          skeleton={<TableSkeleton />}
          empty={
            status === "none" && !ed.canWrite ? (
              <ViewOnlyNoDraft />
            ) : (
              <Empty
                kind="none"
                title={tr("redirects.noBlock")}
                body={ed.canWrite ? tr("redirects.noBlockBody") : tr("redirects.noBlockReadOnly")}
                actions={ed.canWrite && ed.draft ? [{ label: tr("redirects.createBlock"), primary: true, disabled: creating, onClick: () => void create() }] : []}
              />
            )
          }
        />
      </>
    );

  const q = query.trim().toLowerCase();
  const match = (r: Rule) => !q || `${r.from} ${r.to}`.toLowerCase().includes(q);
  let shown = rules.map((rule, i) => ({ rule, i })).filter(({ rule }) => match(rule));
  if (filter === "changed") shown = shown.filter(({ i }) => diff?.rows.has(i));
  if (filter === "warnings") shown = shown.filter(({ i }) => warnings.has(i));
  if (filter === "query") shown = shown.filter(({ rule }) => isExactQuery(rule.from));
  const deleted = filter === "all" || filter === "changed" ? (diff?.deleted ?? []).filter(({ rule }) => match(rule)) : [];
  const drawn = shown.slice(0, ROW_LIMIT);
  const chip = (f: Filter, text: string) => (
    <button
      type="button"
      aria-pressed={filter === f}
      onClick={() => setFilter(f)}
      className={cn("rounded-full border px-2.5 py-0.5 text-xs", filter === f ? "border-foreground bg-foreground text-background" : "border-border text-muted-foreground hover:bg-accent")}
    >
      {text}
    </button>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {header}
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-2">
        <label className="flex h-8 w-72 items-center gap-2 rounded-md border border-border px-2.5">
          <SearchMd size={14} className="shrink-0 text-muted-foreground" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={tr("redirects.search")}
            aria-label={tr("redirects.search")}
            className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          />
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{shown.length}</span>
        </label>
        {chip("all", tr("redirects.filterAll"))}
        {mode === "draft" && chip("changed", tr("redirects.filterChanged", { count: changeCount }))}
        {chip("warnings", tr("redirects.filterWarnings", { count: warnings.size }))}
        {chip("query", tr("redirects.filterQuery"))}
        <span className="flex-1" />
        <Button size="sm" variant="outline" onClick={exportCsv}>
          <Download01 size={14} /> {tr("redirects.exportCsv")}
        </Button>
        {!readOnly && (
          <Button size="sm" onClick={add}>
            <Plus size={14} /> {tr("redirects.newRule")}
          </Button>
        )}
      </div>
      <Note icon={<InfoCircle size={14} />}>
        <b>{tr("redirects.firstRuleWins")}</b> {tr("redirects.orderHelp")}
      </Note>
      {tooLarge && (
        <Note tone="error" icon={<AlertTriangle size={14} />}>
          {tr("redirects.tooLarge", { size: kb(bytes), max: kb(MAX_BLOCK_BYTES) })}
        </Note>
      )}
      {mode === "live" ? (
        <Note icon={<Eye size={14} />}>{tr("redirects.liveNote")}</Note>
      ) : !ed.canWrite ? (
        <Note icon={<Eye size={14} />}>{tr("redirects.readOnlyNote")}</Note>
      ) : changeCount > 0 ? (
        <Note tone="warning" icon={<AlertTriangle size={14} />}>
          {trn("redirects.pending", changeCount)}
        </Note>
      ) : null}
      <div className="min-h-0 flex-1 overflow-auto">
        {drawn.length === 0 && deleted.length === 0 ? (
          <Empty size="inline" kind={q || filter !== "all" ? "results" : "none"} title={q || filter !== "all" ? tr("common.nothingMatchesYourSearch") : tr("redirects.noRules")} />
        ) : (
          <table className="w-full border-collapse text-sm">
            <thead className="sticky top-0 z-10 bg-background text-left text-xs text-muted-foreground">
              <tr className="border-b border-border">
                <th className="w-4" />
                <th className="w-16 px-2 py-2 font-medium">#</th>
                <th className="px-2 py-2 font-medium">{tr("redirects.from")}</th>
                <th className="px-2 py-2 font-medium">{tr("redirects.to")}</th>
                <th className="w-44 px-2 py-2 font-medium">{tr("redirects.type")}</th>
                <th className="w-20 px-2 py-2 text-center font-medium" title={tr("redirects.discardHelp")}>
                  {tr("redirects.discard")}
                </th>
                <th className="px-2 py-2 font-medium">{tr("redirects.warnings")}</th>
                <th className="w-10" />
              </tr>
            </thead>
            <tbody>
              {drawn.map(({ rule, i }, n) => (
                <RuleRow
                  key={`${i}:${rule.from}`}
                  rule={rule}
                  index={i}
                  last={i === rules.length - 1}
                  state={diff?.rows.get(i)}
                  warnings={warnings.get(i) ?? []}
                  readOnly={readOnly}
                  autoFocus={focusFirst && n === 0 && i === 0}
                  onFocused={() => setFocusFirst(false)}
                  onChange={(patch) => commit(updateRule(current.current, i, patch))}
                  onMove={(dir) => commit(moveRule(current.current, i, dir))}
                  onDelete={() => remove(i)}
                />
              ))}
              {deleted.map(({ rule, index }) => (
                <tr key={`deleted:${index}:${rule.from}`} className="border-b border-border text-muted-foreground">
                  <td className="pl-3">
                    <Dot state="deleted" />
                  </td>
                  <td className="px-2 py-1.5">–</td>
                  <td className="px-2 py-1.5 line-through">{rule.from}</td>
                  <td className="px-2 py-1.5 line-through">{rule.to}</td>
                  <td className="px-2 py-1.5">{statusLabel(rule.status)}</td>
                  <td />
                  <td className="px-2 py-1.5 text-xs text-destructive">{tr("redirects.deletedInDraft")}</td>
                  <td className="pr-2">
                    {!readOnly && (
                      <Button variant="ghost" size="icon-xs" aria-label={tr("redirects.restore")} title={tr("redirects.restore")} onClick={() => commit(insertRule(current.current, index, rule))}>
                        <FlipBackward size={14} />
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {shown.length > drawn.length && <p className="px-4 py-2 text-xs text-muted-foreground">{tr("redirects.more", { count: shown.length - drawn.length })}</p>}
      </div>
      <footer className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-border px-4 py-1.5 text-xs text-muted-foreground">
        <span>
          {tr("redirects.footer", { name, size: kb(bytes), max: kb(MAX_BLOCK_BYTES) })}
        </span>
        <span>{tr("redirects.kvNote")}</span>
      </footer>
    </div>
  );
}

const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

function Note({ icon, tone, children }: { icon: React.ReactNode; tone?: "warning" | "error"; children: React.ReactNode }) {
  return (
    <div
      className={cn(
        "flex shrink-0 items-start gap-2 border-b border-border px-4 py-2 text-xs",
        tone === "error" ? "bg-destructive/10 text-destructive" : tone === "warning" ? "bg-warning/10 text-warning-foreground" : "text-muted-foreground",
      )}
    >
      <span className="mt-px shrink-0">{icon}</span>
      <span>{children}</span>
    </div>
  );
}

function Dot({ state }: { state: "added" | "changed" | "deleted" | undefined }) {
  if (!state) return null;
  const title = tr(state === "added" ? "redirects.addedInDraft" : state === "changed" ? "redirects.changedInDraft" : "redirects.deletedInDraft");
  return <span title={title} aria-label={title} className={cn("inline-block size-1.5 rounded-full", state === "added" ? "bg-success" : state === "changed" ? "bg-warning" : "bg-destructive")} />;
}

/** A text cell: kept locally while typed, written on Enter or when it loses the focus; Escape puts it back. */
function Cell({ value, label, readOnly, autoFocus, onFocused, onCommit }: { value: string; label: string; readOnly: boolean; autoFocus?: boolean; onFocused?(): void; onCommit(v: string): void }) {
  const [text, setText] = useState(value);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => setText(value), [value]);
  useEffect(() => {
    if (autoFocus && ref.current) {
      ref.current.focus();
      ref.current.select();
      onFocused?.();
    }
  }, [autoFocus]); // eslint-disable-line react-hooks/exhaustive-deps
  if (readOnly) return <span className="block truncate px-2 py-1.5 font-mono text-xs">{value}</span>;
  const done = () => text !== value && onCommit(text.trim());
  return (
    <input
      ref={ref}
      value={text}
      aria-label={label}
      spellCheck={false}
      onChange={(e) => setText(e.target.value)}
      onBlur={done}
      onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") setText(value);
      }}
      className="w-full rounded-md border border-transparent bg-transparent px-2 py-1 font-mono text-xs outline-none hover:border-border focus:border-ring"
    />
  );
}

function RuleRow({
  rule,
  index,
  last,
  state,
  warnings,
  readOnly,
  autoFocus,
  onFocused,
  onChange,
  onMove,
  onDelete,
}: {
  rule: Rule;
  index: number;
  last: boolean;
  state: "added" | "changed" | undefined;
  warnings: Warning[];
  readOnly: boolean;
  autoFocus: boolean;
  onFocused(): void;
  onChange(patch: Partial<Omit<Rule, "raw">>): void;
  onMove(dir: -1 | 1): void;
  onDelete(): void;
}) {
  const n = index + 1;
  return (
    <tr className="group border-b border-border hover:bg-accent/40">
      <td className="pl-3">
        <Dot state={state} />
      </td>
      <td className="px-2 py-1 text-xs text-muted-foreground tabular-nums">
        <span className="inline-flex items-center gap-0.5">
          {!readOnly && (
            <button type="button" disabled={index === 0} aria-label={tr("redirects.moveUp", { n })} className="rounded p-0.5 hover:bg-accent disabled:opacity-30" onClick={() => onMove(-1)}>
              <ArrowUp size={12} />
            </button>
          )}
          <span className="min-w-5 text-center">{n}</span>
          {!readOnly && (
            <button type="button" disabled={last} aria-label={tr("redirects.moveDown", { n })} className="rounded p-0.5 hover:bg-accent disabled:opacity-30" onClick={() => onMove(1)}>
              <ArrowDown size={12} />
            </button>
          )}
        </span>
      </td>
      <td className="px-1">
        <Cell value={rule.from} label={tr("redirects.fromOf", { n })} readOnly={readOnly} autoFocus={autoFocus} onFocused={onFocused} onCommit={(from) => onChange({ from })} />
      </td>
      <td className="px-1">
        <Cell value={rule.to} label={tr("redirects.toOf", { n })} readOnly={readOnly} onCommit={(to) => onChange({ to })} />
      </td>
      <td className="px-1">
        {readOnly ? (
          <span className="px-2 text-xs">{statusLabel(rule.status)}</span>
        ) : (
          <select
            value={rule.status}
            aria-label={tr("redirects.typeOf", { n })}
            onChange={(e) => onChange({ status: Number(e.target.value) as Rule["status"] })}
            className="w-full rounded-md border border-transparent bg-transparent px-1 py-1 text-xs outline-none hover:border-border focus:border-ring"
          >
            {STATUS_CHOICES.map((c) => (
              <option key={c} value={c}>
                {statusLabel(c)}
              </option>
            ))}
          </select>
        )}
      </td>
      <td className="px-2 text-center">
        <input
          type="checkbox"
          checked={rule.discard}
          disabled={readOnly}
          aria-label={tr("redirects.discardOf", { n })}
          title={tr("redirects.discardHelp")}
          onChange={(e) => onChange({ discard: e.target.checked })}
        />
      </td>
      <td className="px-2 py-1">
        <span className="flex flex-wrap gap-1">
          {isExactQuery(rule.from) && <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">{tr("redirects.exactQuery")}</span>}
          {warnings.map((w) => (
            <span
              key={w.kind}
              className={cn("inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px]", isError(w) ? "bg-destructive/10 text-destructive" : "bg-warning/15 text-warning-foreground")}
            >
              <AlertTriangle size={11} />
              {warningText(w)}
            </span>
          ))}
        </span>
      </td>
      <td className="pr-2">
        {!readOnly && (
          <Button variant="ghost-destructive" size="icon-xs" aria-label={tr("redirects.deleteRule", { n })} className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100" onClick={onDelete}>
            <Trash01 size={14} />
          </Button>
        )}
      </td>
    </tr>
  );
}

function TableSkeleton() {
  return (
    <div className="flex flex-col" aria-busy>
      <div className="flex h-12 items-center gap-2 border-b border-border px-4">
        <Skeleton className="h-8 w-72" />
        <Skeleton className="h-5 w-16 rounded-full" />
        <Skeleton className="h-5 w-24 rounded-full" />
      </div>
      {[180, 140, 200, 120, 160, 150].map((w, i) => (
        <div key={i} className="flex h-10 items-center gap-6 border-b border-border px-4">
          <Skeleton className="h-3 w-6" />
          <Skeleton className="h-3" style={{ width: w }} />
          <Skeleton className="h-3" style={{ width: w - 40 }} />
          <Skeleton className="h-3 w-24" />
        </div>
      ))}
    </div>
  );
}

/** Redirects while the site opens: the header with the draft pill and the table's rows. */
export function RedirectsSkeleton() {
  return (
    <>
      <SectionHeader title={tr("redirects.title")} description={tr("redirects.description")} actions={<DraftBarSkeleton />} />
      <TableSkeleton />
    </>
  );
}
