// Experiments and Calendar: the two well-known blocks of a v8 site (`experiments`, type `split-traffic`: test name →
// share of visitors; `campaigns`, type `calendar`: campaign name → { start, end }). Edits go into the current draft like
// any other block and go live with Publish. Variants that use them are edited on the sections (`multivariate`).
import { localeTag, tr } from "@/i18n/use-t.ts";
import { DOCS, Empty, EmptyWithPrompt } from "./empty";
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
import { isoToLocalInput, localInputToIso } from "@/components/sections-editor/named-rule-picker";
import { CampaignMonth } from "./campaign-calendar-view";
import { CAMPAIGN_GROUPS, calendarCampaigns, groupCampaigns, type CampaignGroup } from "./campaign-calendar";
import { Badge } from "@decocms/ui/components/badge.tsx";
import { Button } from "@decocms/ui/components/button.tsx";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@decocms/ui/components/dialog.tsx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@decocms/ui/components/dropdown-menu.tsx";
import { DateTimePicker } from "@decocms/ui/components/date-time-picker.tsx";
import { Input } from "@decocms/ui/components/input.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "@decocms/ui/components/popover.tsx";
import { Calendar, ChevronDown, ChevronRight, DotsHorizontal, List as ListIcon, Plus, SearchMd, Trash01 } from "@untitledui/icons";
import { useFocus } from "./focus";
import { useCallback, useEffect, useState } from "react";
import { ViewOnlyNoDraft, DraftBar, DraftBarSkeleton } from "./draft-bar";
import { PhoneCampaigns, PhoneExperiments, PhoneRulesSkeleton } from "./phone-rules";
import { BigButton, PillOver, useFocusBack } from "./pill";
import { useEditor } from "./store";
import { List, ListSkeleton, Row } from "./ui/list";
import type { BarAction } from "./bar-says";
import { SectionBody, SectionHeader } from "./ui/section";
import { Segmented, useKey, useStoredChoice, type SegmentedOption } from "./ui/segmented";

const COPY = {
  experiments: {
    get title() {
      return tr("common.experiments");
    },
    get description() {
      return tr("rules.experimentsShareOfVisitorsPerExperiment");
    },
    get newLabel() {
      return tr("rules.newExperiment");
    },
    get emptyTitle() {
      return tr("rules.noExperimentsYet");
    },
    get emptyBody() {
      return tr("rules.anExperimentSplitsVisitorsTheShare");
    },
    get missingTitle() {
      return tr("rules.noExperimentsOnThisSite");
    },
    get placeholder() {
      return tr("rules.newExperimentName");
    },
    get missing() {
      return tr("rules.thisSitesSchemaHasNoBuilt");
    },
  },
  campaigns: {
    get title() {
      return tr("common.calendar");
    },
    get description() {
      return tr("rules.campaignsTimeWindowsForScheduledContent");
    },
    get newLabel() {
      return tr("rules.newCampaign");
    },
    get emptyTitle() {
      return tr("rules.noCampaignsYet");
    },
    get emptyBody() {
      return tr("rules.aCampaignIsATimeWindow");
    },
    get missingTitle() {
      return tr("rules.noCampaignsOnThisSite");
    },
    get placeholder() {
      return tr("rules.newCampaignName");
    },
    get missing() {
      return tr("rules.thisSitesSchemaHasNoBuilt2");
    },
  },
} as const;

function campaignStatus(w: CampaignWindow, now = Date.now()): "scheduled" | "running" | "ended" | "always" {
  const s = w.start ? Date.parse(w.start) : null;
  const e = w.end ? Date.parse(w.end) : null;
  if (s === null && e === null) return "always";
  if (s !== null && now < s) return "scheduled";
  if (e !== null && now >= e) return "ended";
  return "running";
}

type CampaignView = "calendar" | "list";
const CAMPAIGN_VIEWS = ["calendar", "list"] as const;
/** Kept in this browser, so each person keeps their own view. */
const CAMPAIGN_VIEW_KEY = "deco-editor:campaigns-view";
const campaignViewOptions = (): Array<SegmentedOption<CampaignView>> => [
  [
    "calendar",
    <>
      <Calendar size={14} /> {tr("common.calendar")}
    </>,
  ],
  [
    "list",
    <>
      <ListIcon size={14} /> {tr("rules.list")}
    </>,
  ],
];

function CampaignViews({ value, onChange, disabled }: { value: CampaignView; onChange(v: CampaignView): void; disabled?: boolean }) {
  return (
    <span title={tr("rules.switchViewV")} className="flex flex-col">
      <Segmented<CampaignView> label={tr("rules.campaignViews")} disabled={disabled} value={value} onChange={onChange} options={campaignViewOptions()} />
    </span>
  );
}

/** Experiments or Calendar, with its header. The body is a skeleton until the draft and the block are known (also
 * while a draft is being created), then one empty state or the list. */
export function RulesView({ kind }: { kind: NamedRuleKind }) {
  const ed = useEditor();
  const copy = COPY[kind];
  const info = namedRuleKindInfo(kind);
  const key = info.blockKey;
  const inIndex = !!ed.index?.entries[key] && ed.index.draft[key]?.operation !== "delete";
  useEffect(() => {
    if (inIndex && !ed.blocks[key]) void ed.load([key]).catch(() => {});
  }, [inIndex, key, ed.blocks[key]]);
  const [adding, setAdding] = useState(false);
  /** A name to add once the draft that "New …" created is open. */
  const [queued, setQueued] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  const status = ed.draftStatus;
  const loading = status === "loading" || status === "creating" || (status === "ready" && (!ed.index || (inIndex && !ed.blocks[key])));
  const ready = status === "ready" && !loading;
  const support = ready ? namedRuleSupport(ed.meta, kind) : null;
  const read = ready && support !== "missing" ? readNamedRuleBlock(inIndex ? { [key]: ed.blocks[key]!.body } : {}, kind) : null;
  const values = read && read.kind !== "conflict" ? read : null;
  const names = values ? Object.keys(values.values) : [];
  const taken = (n: string) => n === "__resolveType" || (!!values && Object.hasOwn(values.values, n));
  const save = (block: Record<string, unknown>) => ed.edit(key, block);
  const { on: phone, notify } = useFocus();
  /** On a phone: the one in the drawer. */
  const [open, setOpen] = useState<string | null>(null);
  const change = (n: string, v: unknown) => values && save(withNamedRuleEntry(values.block, kind, n, v as never));
  /** On a phone the bar offers to undo it. */
  const removeOnPhone = (n: string) => {
    if (!values) return;
    const after = withoutNamedRuleEntry(values.block, n);
    setOpen(null);
    save(after);
    notify({ text: tr(kind === "experiments" ? "rules.experimentDeleted" : "rules.campaignDeleted", { name: n }), undo: { block: key, before: values.block, after } });
  };
  const addNow = (n: string) => {
    if (!values || taken(n)) return;
    if (phone) setOpen(n);
    save(withNamedRuleEntry(values.block, kind, n, kind === "experiments" ? 50 : ({} as never)));
  };

  // The draft that "New …" asked for is open and its block is read: add the queued name.
  useEffect(() => {
    if (queued && values) {
      addNow(queued);
      setQueued(null);
    }
  }, [queued, values]);

  const add = async (n: string) => {
    setAdding(false);
    if (status === "ready") return void addNow(n);
    setQueued(n);
    try {
      await ed.ensureDraft();
    } catch (e) {
      setQueued(null);
      setFailed(e instanceof Error ? e.message : String(e));
    }
  };
  const canAdd = status !== "loading" && support !== "missing" && read?.kind !== "conflict";
  const [view, setView] = useStoredChoice<CampaignView>(CAMPAIGN_VIEW_KEY, CAMPAIGN_VIEWS, "list");
  const toggleView = useCallback(() => setView(view === "list" ? "calendar" : "list"), [view]);
  useKey("v", toggleView, kind === "campaigns" && !adding && !phone);

  return (
    <>
      <SectionHeader
        title={copy.title}
        description={copy.description}
        views={kind === "campaigns" && !phone && <CampaignViews value={view} onChange={setView} />}
        actions={
          <>
            <NewButton kind={kind} disabled={!canAdd || queued !== null} onClick={() => setAdding(true)} />
            <DraftBar />
          </>
        }
        phone={{ bar: ed.canWrite ? { action: { ...newAction(kind), disabled: !canAdd || queued !== null, onClick: () => setAdding(true) } } : null }}
      />
      <SectionBody
        error={ed.error ?? failed}
        loading={loading || queued !== null}
        skeleton={<BodySkeleton kind={kind} />}
        empty={
          status === "none" && !ed.canWrite ? (
            <ViewOnlyNoDraft />
          ) : status === "none" ? (
            <EmptyRules kind={kind} />
          ) : support === "missing" ? (
            <EmptyWithPrompt title={copy.missingTitle} body={copy.missing} docs={[DOCS.builtInBlocks]} task={`Enable the built-in ${kind === "experiments" ? "experiments (split-traffic)" : "calendar (campaigns)"} blocks for {site}: update @decocms/blocks and run deco schema push`} />
          ) : read?.kind === "conflict" ? (
            <Empty kind="error" title={tr("rules.unexpectedBlockType")} body={tr("rules.theBlockHasTheTypeNot", { key, resolveType: read.resolveType, expected: info.resolveType })} />
          ) : (
            names.length === 0 && <EmptyRules kind={kind} />
          )
        }
      >
        {values && (
          <>
            {support === "replaced" && (
              <p className="border-b border-border bg-muted/40 px-4 py-2.5 text-xs text-muted-foreground">
                {tr("rules.thisSiteDefinesOrItselfSo", { resolveType: info.resolveType, matcher: info.matcher })}
              </p>
            )}
            {phone &&
              (names.length === 0 ? null : kind === "experiments" ? (
                <PhoneExperiments values={values.values as Record<string, number>} open={open} onOpen={setOpen} onChange={change} onDelete={removeOnPhone} canWrite={ed.canWrite} />
              ) : (
                <PhoneCampaigns values={values.values as Record<string, CampaignWindow>} open={open} onOpen={setOpen} onChange={change} onDelete={removeOnPhone} canWrite={ed.canWrite} />
              ))}
            {!phone && kind === "campaigns" && names.length > 0 && view === "calendar" && (
              <CampaignMonth
                campaigns={calendarCampaigns(values.values)}
                editor={(n) => <WindowEditor window={values.values[n] as CampaignWindow} onChange={(v) => save(withNamedRuleEntry(values.block, "campaigns", n, v))} />}
              />
            )}
            {phone ? null : kind === "campaigns" ? (
              view === "list" && (
                <CampaignList
                  label={copy.title}
                  values={values.values as Record<string, CampaignWindow>}
                  onChange={(n, v) => save(withNamedRuleEntry(values.block, "campaigns", n, v))}
                  onDelete={(n) => save(withoutNamedRuleEntry(values.block, n))}
                />
              )
            ) : (
              <List label={copy.title}>
                {names.map((n) => (
                  <ExperimentRow key={n} name={n} share={values.values[n] as number} onChange={(v) => save(withNamedRuleEntry(values.block, "experiments", n, v))} onDelete={() => save(withoutNamedRuleEntry(values.block, n))} />
                ))}
              </List>
            )}
            {values.invalid.length > 0 && (
              <p className="px-4 py-3 text-xs text-muted-foreground">
                {tr("rules.notShownTheSavedValueCant", { invalid: values.invalid.join(", "), key })}
              </p>
            )}
            {ed.changes?.[key] && <p className="px-4 py-3 text-xs text-muted-foreground">{tr("rules.changedInThisDraftPublishTo")}</p>}
          </>
        )}
      </SectionBody>
      <NewNameDialog open={adding} onOpenChange={setAdding} kind={kind} taken={taken} onAdd={(n) => void add(n)} />
    </>
  );
}

function EmptyRules({ kind }: { kind: NamedRuleKind }) {
  return <Empty kind="none" title={COPY[kind].emptyTitle} body={COPY[kind].emptyBody} />;
}

/** The name of a new test or campaign. Without a draft, adding creates one first (Changes are made in a draft). */
function NewNameDialog({ open, onOpenChange, kind, taken, onAdd }: { open: boolean; onOpenChange(v: boolean): void; kind: NamedRuleKind; taken(n: string): boolean; onAdd(n: string): void }) {
  const [name, setName] = useState("");
  useEffect(() => {
    if (open) setName("");
  }, [open]);
  const n = name.trim();
  const bad = !n || taken(n);
  const phone = useFocus().on;
  useFocusBack(phone && open);
  if (phone)
    return (
      <PillOver open={open} onClose={() => onOpenChange(false)} title={COPY[kind].newLabel} size="fit">
        <form
          className="flex flex-col gap-2 px-1"
          onSubmit={(e) => {
            e.preventDefault();
            if (!bad) onAdd(n);
          }}
        >
          <p className="text-[15px] leading-[21px] text-muted-foreground">{COPY[kind].emptyBody}</p>
          <input
            data-autofocus
            enterKeyHint="done"
            autoComplete="off"
            placeholder={COPY[kind].placeholder}
            aria-label={COPY[kind].placeholder}
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="mt-1 h-12 w-full rounded-xl bg-background px-3.5 text-base shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--foreground)_18%,transparent)] placeholder:text-muted-foreground focus-ring"
          />
          {n && taken(n) && (
            <p role="alert" className="text-[15px] leading-[21px] text-destructive-text">
              {tr("rules.thatNameIsAlreadyUsed")}
            </p>
          )}
          <BigButton type="submit" disabled={bad} className="mt-1">
            <Plus size={20} /> {tr("rules.add")}
          </BigButton>
        </form>
      </PillOver>
    );
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!bad) onAdd(n);
          }}
        >
          <DialogHeader>
            <DialogTitle>{COPY[kind].newLabel}</DialogTitle>
            <DialogDescription>{COPY[kind].emptyBody}</DialogDescription>
          </DialogHeader>
          <Input autoFocus placeholder={COPY[kind].placeholder} aria-label={COPY[kind].placeholder} value={name} onChange={(e) => setName(e.target.value)} />
          {n && taken(n) && <p className="text-xs text-destructive">{tr("rules.thatNameIsAlreadyUsed")}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {tr("common.cancel")}
            </Button>
            <Button type="submit" disabled={bad}>
              <Plus size={14} /> {tr("rules.add")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RowMenu({ name, onDelete }: { name: string; onDelete(): void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={tr("rules.moreFor", { name })}>
          <DotsHorizontal size={14} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem variant="destructive" onSelect={onDelete}>
          <Trash01 size={14} /> {tr("common.delete")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ExperimentRow({ name, share, onChange, onDelete }: { name: string; share: number; onChange(v: number): void; onDelete(): void }) {
  const status = experimentStatus(share);
  return (
    <Row
      title={name}
      pill={
        <Badge size="sm" variant={status === "running" ? "success" : status === "everyone" ? "info" : "secondary"}>
          {status === "running" ? tr("rules.running") : status === "everyone" ? tr("rules.everyone") : tr("rules.off")}
        </Badge>
      }
      meta={tr("rules.ofVisitors", { share })}
      end={
        <>
          <input type="range" min={0} max={100} step={1} value={share} onChange={(e) => onChange(Number(e.target.value))} className="w-28 accent-primary sm:w-36" aria-label={tr("rules.shareOfVisitorsFor", { name })} />
          <span className="w-10 text-right font-mono text-xs text-muted-foreground tabular-nums">{share}%</span>
          <RowMenu name={name} onDelete={onDelete} />
        </>
      }
    />
  );
}

const fmtWhen = (iso?: string) => (iso && !Number.isNaN(Date.parse(iso)) ? new Date(iso).toLocaleString(localeTag(), { dateStyle: "medium", timeStyle: "short" }) : null);

function CampaignRow({ name, window: w, onChange, onDelete }: { name: string; window: CampaignWindow; onChange(v: CampaignWindow): void; onDelete(): void }) {
  const status = campaignStatus(w);
  const bad = !!w.start && !!w.end && Date.parse(w.end) <= Date.parse(w.start);
  const start = fmtWhen(w.start);
  const end = fmtWhen(w.end);
  return (
    <Row
      title={name}
      pill={
        <Badge size="sm" variant={bad ? "destructive" : status === "running" ? "success" : status === "scheduled" ? "info" : "secondary"}>
          {bad ? tr("rules.endsBeforeItStarts") : status === "running" ? tr("rules.running") : status === "scheduled" ? tr("common.scheduled") : status === "ended" ? tr("common.ended") : tr("common.always")}
        </Badge>
      }
      meta={start || end ? `${start ?? "…"} → ${end ?? "…"}` : tr("rules.noStartOrEnd")}
      end={
        <>
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="outline" size="xs">
                {tr("rules.editDates")}
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-auto">
              <WindowEditor window={w} onChange={onChange} />
            </PopoverContent>
          </Popover>
          <RowMenu name={name} onDelete={onDelete} />
        </>
      }
    />
  );
}

/** The Calendar's list: a search on the name (accents ignored), then the campaigns in groups. Live now and Scheduled
 * open, Ended closed; a search opens every group that has a match. */
function CampaignList({ label, values, onChange, onDelete }: { label: string; values: Record<string, CampaignWindow>; onChange(n: string, v: CampaignWindow): void; onDelete(n: string): void }) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<Record<CampaignGroup, boolean>>(() => Object.fromEntries(CAMPAIGN_GROUPS.map((g) => [g.id, g.open])) as Record<CampaignGroup, boolean>);
  const groups = groupCampaigns(values, query);
  const searching = query.trim() !== "";
  return (
    <>
      <CampaignSearch value={query} onChange={setQuery} />
      {groups.length === 0 && <Empty kind="none" title={tr("rules.noCampaignMatches")} body={tr("rules.noCampaignNameContains", { query: query.trim() })} />}
      {groups.map(({ id, names }) => {
        const shown = searching || open[id];
        const title = CAMPAIGN_GROUPS.find((g) => g.id === id)!.label;
        return (
          <section key={id} aria-label={title}>
            <button
              type="button"
              aria-expanded={shown}
              disabled={searching}
              onClick={() => setOpen({ ...open, [id]: !open[id] })}
              className="flex w-full items-center gap-1.5 border-b border-border bg-muted/40 px-4 py-1.5 text-left text-xs font-medium text-muted-foreground hover:bg-muted/70 disabled:cursor-default"
            >
              {shown ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              {title}
              <span className="font-normal tabular-nums">{names.length}</span>
            </button>
            {shown && (
              <List label={`${label}: ${title}`}>
                {names.map((n) => (
                  <CampaignRow key={n} name={n} window={values[n] ?? {}} onChange={(v) => onChange(n, v)} onDelete={() => onDelete(n)} />
                ))}
              </List>
            )}
          </section>
        );
      })}
    </>
  );
}

function CampaignSearch({ value, onChange }: { value: string; onChange(q: string): void }) {
  return (
    <div className="border-b border-border px-4 py-2">
      <div className="relative max-w-sm">
        <SearchMd size={14} className="absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground" />
        <Input type="search" className="h-8 pl-8" placeholder={tr("rules.searchCampaigns")} aria-label={tr("rules.searchCampaigns")} maxLength={200} value={value} onChange={(e) => onChange(e.target.value)} />
      </div>
    </div>
  );
}

function WindowEditor({ window: w, onChange }: { window: CampaignWindow; onChange(v: CampaignWindow): void }) {
  const set = (bound: "start" | "end", v: string) => {
    const next = { ...w, [bound]: localInputToIso(v) ?? undefined };
    if (!next[bound]) delete next[bound];
    onChange(next);
  };
  const bad = !!w.start && !!w.end && Date.parse(w.end) <= Date.parse(w.start);
  return (
    <div className="flex w-64 flex-col gap-2">
      <div className="flex flex-col gap-1 text-xs text-muted-foreground">
        <span>{tr("rules.start")}</span>
        <DateTimePicker withTime size="sm" aria-label={tr("rules.start")} value={isoToLocalInput(w.start)} onChange={(v) => set("start", v)} />
      </div>
      <div className="flex flex-col gap-1 text-xs text-muted-foreground">
        <span>{tr("rules.end")}</span>
        <DateTimePicker withTime size="sm" aria-label={tr("rules.end")} invalid={bad} value={isoToLocalInput(w.end)} onChange={(v) => set("end", v)} />
      </div>
      {bad && <p className="text-xs text-destructive">{tr("rules.theEndMustBeAfterThe")}</p>}
    </div>
  );
}

/** Left of the draft pill, at its 32px height (Button's default size is h-8, the pill's too). */
/** "New" in the bar of a phone. */
const newAction = (kind: NamedRuleKind): BarAction => ({ label: tr(kind === "experiments" ? "common.new" : "rules.newShort"), name: COPY[kind].newLabel, icon: Plus });

function NewButton({ kind, disabled, onClick }: { kind: NamedRuleKind; disabled?: boolean; onClick?(): void }) {
  return (
    <Button variant="outline" disabled={disabled} onClick={onClick}>
      <Plus size={14} /> {COPY[kind].newLabel}
    </Button>
  );
}

/** Experiments or Calendar before the site opens: the same header (draft pill, New) over the loading list. */
export function RulesSkeleton({ kind }: { kind: NamedRuleKind }) {
  const [view] = useStoredChoice<CampaignView>(CAMPAIGN_VIEW_KEY, CAMPAIGN_VIEWS, "list");
  const phone = useFocus().on;
  return (
    <>
      <SectionHeader
        title={COPY[kind].title}
        description={COPY[kind].description}
        views={kind === "campaigns" && !phone && <CampaignViews value={view} onChange={() => {}} disabled />}
        actions={
          <>
            <NewButton kind={kind} disabled />
            <DraftBarSkeleton />
          </>
        }
        phone={{ bar: { action: { ...newAction(kind), disabled: true } } }}
      />
      <SectionBody loading skeleton={<BodySkeleton kind={kind} />} />
    </>
  );
}

/** The body while it loads: a list; on a phone, the boxes of its own screen. */
function BodySkeleton({ kind }: { kind: NamedRuleKind }) {
  return useFocus().on ? <PhoneRulesSkeleton campaigns={kind === "campaigns"} /> : <ListSkeleton />;
}
