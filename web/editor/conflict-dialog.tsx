// The question after a refused save: someone else changed the same values of a block. One step per value, their version
// and this person's side by side (stacked when narrow), the whole card the choice; nothing of the block is saved until
// they answer. Adapted from deco Studio's form conflict dialog (decocms/studio, form-conflict-dialog.tsx) with the
// editor's components. When the two changes touch different values, the store merges them and this file says so.
import { Avatar } from "@decocms/ui/components/avatar.tsx";
import { Button } from "@decocms/ui/components/button.tsx";
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@decocms/ui/components/alert-dialog.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { getSectionDisplayTitle } from "@/components/sections-editor/section-title";
import { resolveSchema, type LiveMeta, type SchemaProperty } from "@/components/sections-editor/resolve-schema";
import { Fragment, useEffect, useId, useState, type KeyboardEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { localeTag, tr, trn } from "@/i18n/use-t.ts";
import { blockLabel } from "./cms";
import { defaultChoice, type Choice, type Choices, type Clash, type Step } from "./conflict";
import { diffWords, previewValue, type DiffPart, type ValuePreview } from "./conflict-preview";
import { useMonitorTransport } from "./monitor";
import { usePeople, type Person } from "./people";
import { useEditor, type BlockConflict } from "./store";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/** "aboutText" → "About text", as the form titles a key its schema does not. */
const titleOfKey = (k: string) => k.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").replace(/^\p{Ll}/u, (c) => c.toUpperCase());

/** A list item by what the form calls it: a section's title, a saved block's name, else its position. */
function itemLabel(item: unknown, index: number, meta: LiveMeta | null): string {
  if (isObj(item) && typeof item.__resolveType === "string") {
    const rt = item.__resolveType;
    if (!rt.includes("/")) return blockLabel(rt);
    return getSectionDisplayTitle(item as never, meta) ?? rt.split("/").pop()!.replace(/\.tsx?$/, "");
  }
  return String(index + 1);
}

/** The label of a value, as the form names it ("Hero › Title"), and its schema. */
export function clashLabel(path: Step[], root: unknown, meta: LiveMeta | null, block: string): { label: string; schema: SchemaProperty | null } {
  const of = (v: unknown) => (meta && isObj(v) && typeof v.__resolveType === "string" ? resolveSchema(v.__resolveType, meta) : null);
  let node: SchemaProperty | null | undefined = of(root);
  const parts: string[] = [];
  path.forEach((step, i) => {
    if (typeof step === "string") {
      const field: SchemaProperty | undefined = node?.properties?.[step];
      node = field;
      const next = path[i + 1];
      // A list of sections reads by the section ("Hero › Title"), not "Sections › Hero".
      if (next && typeof next !== "string" && isObj(next.item) && typeof next.item.__resolveType === "string") return;
      parts.push(field?.title?.trim() || titleOfKey(step));
    } else {
      parts.push(itemLabel(step.item, step.index, meta));
      node = of(step.item) ?? node?.items;
    }
  });
  return { label: parts.join(" › ") || block, schema: node ?? null };
}

/** "Ana" for a member, null when unknown. */
const firstName = (p: Person | null | undefined) => p?.name?.trim().split(/\s+/)[0] || p?.email?.split("@")[0] || null;

function relative(at: number): string {
  const s = Math.round(at - Date.now() / 1000);
  const rtf = new Intl.RelativeTimeFormat(localeTag(), { numeric: "auto" });
  const a = Math.abs(s);
  return a < 60 ? rtf.format(s, "second") : a < 3600 ? rtf.format(Math.round(s / 60), "minute") : a < 86400 ? rtf.format(Math.round(s / 3600), "hour") : rtf.format(Math.round(s / 86400), "day");
}

/** The open question, one block at a time, and the note after a merge without one. */
export function ConflictDialog() {
  const ed = useEditor();
  const people = usePeople(useMonitorTransport());
  const merged = ed.merged;
  const clearMerged = ed.clearMerged;
  useEffect(() => {
    if (!merged) return;
    const who = merged.editor ? firstName(people.get(merged.editor.userId)) : null;
    const block = blockLabel(merged.name, ed.blocks[merged.name]?.body);
    toast.info(tr("conflict.mergedTitle", { who: who ?? tr("conflict.someoneElse"), block }), { description: tr("conflict.mergedBody") });
    clearMerged();
  }, [merged]); // eslint-disable-line react-hooks/exhaustive-deps
  const c = ed.conflicts[0];
  if (!c) return null;
  return <ConflictSteps key={`${c.name}#${c.merge.clashes.map((x) => x.id).join()}#${String(c.again)}`} conflict={c} people={people} />;
}

function ConflictSteps({ conflict, people }: { conflict: BlockConflict; people: Map<string, Person> }) {
  const ed = useEditor();
  const clashes = conflict.merge.clashes;
  const [choices, setChoices] = useState<Choices>(() => Object.fromEntries(clashes.map((c) => [c.id, defaultChoice(c)])));
  const [step, setStep] = useState(0);
  const [saving, setSaving] = useState(false);
  const at = Math.min(step, clashes.length - 1);
  const clash = clashes[at]!;
  const many = clashes.length > 1;
  const last = at === clashes.length - 1;
  const person = conflict.editor ? people.get(conflict.editor.userId) : undefined;
  const who = firstName(person);
  const block = blockLabel(conflict.name, conflict.theirs ?? conflict.mine);
  const deleted = conflict.theirs === undefined;
  const root = conflict.theirs ?? conflict.mine;
  const { label, schema } = clashLabel(clash.path, root, ed.meta, block);
  const name = who ?? tr("conflict.someoneElse");
  // Theirs is live's: another draft published it (a refused publish, or a save built on an older live version).
  const fromLive = conflict.live !== undefined;
  const title = fromLive
    ? tr(deleted ? "conflict.liveDeletedTitle" : "conflict.liveTitle", { block })
    : deleted
      ? tr("conflict.deletedTitle", { who: name, block })
      : tr(many ? "conflict.alsoChanged" : "conflict.changedWhileEditing", { who: name, label });
  const pick = (choice: Choice) => setChoices((c) => ({ ...c, [clash.id]: choice }));
  const apply = async (picked: Choices = choices) => {
    setSaving(true);
    try {
      await ed.resolveConflict(conflict.name, picked);
    } catch (e) {
      toast.error(tr("draftBar.couldNotSave"), { description: e instanceof Error ? e.message : String(e) });
    } finally {
      setSaving(false);
    }
  };
  const all = (choice: Choice) => Object.fromEntries(clashes.map((c) => [c.id, choice]));
  const description = fromLive && !(many && last)
    ? tr("conflict.liveDesc")
    : deleted
    ? tr("conflict.descDeleted")
    : many && last
      ? <Summary clashes={clashes} choices={choices} root={root} meta={ed.meta} block={block} who={fromLive ? tr("conflict.liveSide") : who} />
      : tr("conflict.descChoose");
  const saved = fromLive ? tr("conflict.livePublished") : conflict.editor ? tr("conflict.savedWhen", { when: relative(conflict.editor.at) }) : tr("conflict.alreadySaved");
  return (
    <AlertDialog open>
      <AlertDialogContent className="max-h-[85vh] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-2xl" data-testid="conflict-dialog" onEscapeKeyDown={(e) => e.preventDefault()}>
        <div className="flex min-w-0 flex-col gap-3">
          {many && (
            <div className="flex items-center justify-between gap-3">
              <div role="group" aria-label={tr("conflict.fields")} className="-m-1 flex flex-wrap items-center">
                {clashes.map((x, i) => (
                  <button key={x.id} type="button" aria-label={clashLabel(x.path, root, ed.meta, block).label} aria-current={i === at ? "step" : undefined} onClick={() => setStep(i)} className="group cursor-pointer rounded-full p-1">
                    <span className="block h-2 w-2 rounded-full bg-border transition-[width,background-color] group-hover:bg-muted-foreground/60 group-aria-[current=step]:w-5 group-aria-[current=step]:bg-foreground" />
                  </button>
                ))}
              </div>
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{tr("conflict.stepOf", { step: at + 1, count: clashes.length })}</span>
            </div>
          )}
          <AlertDialogHeader className="text-left">
            <AlertDialogTitle>{title}</AlertDialogTitle>
            <AlertDialogDescription>{description}</AlertDialogDescription>
          </AlertDialogHeader>
        </div>
        <div className="-mx-2 flex min-h-0 flex-col gap-3 overflow-y-auto px-2 py-1">
          {conflict.again && <p role="status" className="text-sm text-muted-foreground">{tr("conflict.changedAgain")}</p>}
          <Cards
            clash={clash}
            schema={schema}
            choice={choices[clash.id] ?? defaultChoice(clash)}
            onChoose={pick}
            deleted={deleted}
            them={{ name: fromLive ? tr("conflict.liveSide") : person?.name?.trim() || person?.email || tr("conflict.someoneElse"), image: person?.image ?? undefined, known: !fromLive && !!person, meta: saved }}
            mineMeta={conflict.publish ? tr("conflict.inDraft") : tr("conflict.notSavedYet")}
          />
        </div>
        <AlertDialogFooter className={cn("items-center gap-2", (many || conflict.publish) && "flex-row flex-wrap justify-between sm:justify-between")}>
          {conflict.publish && (
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" data-testid="conflict-keep-all-mine" disabled={saving} onClick={(e) => e.detail <= 1 && void apply(all("mine"))}>
                {tr("conflict.keepAllMine")}
              </Button>
              <Button type="button" variant="outline" data-testid="conflict-take-all-live" disabled={saving} onClick={(e) => e.detail <= 1 && void apply(all("theirs"))}>
                {tr("conflict.takeAllLive")}
              </Button>
            </div>
          )}
          {many && (
            <Button type="button" variant="outline" disabled={at === 0} onClick={() => setStep(at - 1)}>
              {tr("common.back")}
            </Button>
          )}
          <Button type="button" data-testid="conflict-primary" disabled={saving} onClick={many && !last ? () => setStep(at + 1) : (e) => e.detail <= 1 && void apply()}>
            {tr(many && !last ? "conflict.next" : "conflict.ok")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function Summary({ clashes, choices, root, meta, block, who }: { clashes: Clash[]; choices: Choices; root: unknown; meta: LiveMeta | null; block: string; who: string | null }) {
  const word = (c: Clash) => ({ mine: tr("conflict.yours"), theirs: who ? tr("conflict.theirsNamed", { name: who }) : tr("conflict.theirs"), both: tr("conflict.both") })[choices[c.id] ?? defaultChoice(c)];
  return (
    <span data-testid="conflict-summary">
      {clashes.map((c, i) => (
        <Fragment key={c.id}>
          {i > 0 && " · "}
          {`${clashLabel(c.path, root, meta, block).label}: `}
          <span className="font-medium text-foreground">{word(c)}</span>
        </Fragment>
      ))}
    </span>
  );
}

function Cards({ clash, schema, choice, onChoose, deleted, them, mineMeta }: { clash: Clash; schema: SchemaProperty | null; choice: Choice; onChoose(c: Choice): void; deleted: boolean; them: { name: string; image?: string; known: boolean; meta: string }; mineMeta: string }) {
  const listSchema = clash.items ? ({ type: "array", items: schema?.items ?? undefined } as SchemaProperty) : schema;
  const [mine, theirs] = [previewValue(clash.mine, listSchema), previewValue(clash.theirs, listSchema)];
  const diff = mine.kind === "text" && theirs.kind === "text" ? diffWords(mine.text, theirs.text) : null;
  const value = (side: "mine" | "theirs") => (diff ? <DiffText parts={diff[side]} /> : <Preview preview={side === "mine" ? mine : theirs} />);
  const onKey = (e: KeyboardEvent<HTMLElement>) => {
    const by = ({ ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 } as Record<string, number>)[e.key];
    if (!by) return;
    const radios = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')];
    const i = radios.indexOf(document.activeElement as HTMLElement);
    if (i < 0) return;
    e.preventDefault();
    const next = radios[(i + by + radios.length) % radios.length];
    next?.focus();
    next?.click();
  };
  const theirAvatar = them.known ? <Avatar url={them.image} fallback={them.name} shape="circle" size="sm" className="text-xs" /> : <Avatar url="icon://user" fallback="" muted shape="circle" size="sm" />;
  return (
    <div role="radiogroup" aria-label={tr("conflict.versionToKeep")} className="grid gap-2 sm:grid-cols-2" onKeyDown={onKey}>
      <Card checked={choice === "mine"} onChoose={() => onChoose("mine")} avatar={<Avatar fallback={tr("conflict.you")} shape="circle" size="sm" className="text-xs" />} who={tr("conflict.you")} meta={mineMeta} side="mine">
        {value("mine")}
      </Card>
      <Card checked={choice === "theirs"} onChoose={() => onChoose("theirs")} avatar={theirAvatar} who={them.name} meta={them.meta} side="theirs">
        {deleted ? <span className="italic text-muted-foreground">{tr("conflict.deleted")}</span> : value("theirs")}
      </Card>
      {clash.canKeepBoth && (
        <Card checked={choice === "both"} onChoose={() => onChoose("both")} avatar={null} who={tr("conflict.keepBoth")} meta={tr("conflict.keepBothMeta")} side="both" wide>
          {null}
        </Card>
      )}
    </div>
  );
}

function Card({ checked, onChoose, avatar, who, meta, side, wide, children }: { checked: boolean; onChoose(): void; avatar: ReactNode; who: string; meta: string; side: string; wide?: boolean; children: ReactNode }) {
  const id = useId();
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      aria-labelledby={`${id}-who`}
      aria-describedby={`${id}-meta ${id}-value`}
      tabIndex={checked ? 0 : -1}
      onClick={onChoose}
      className={cn(
        "grid w-full min-w-0 cursor-pointer items-start gap-3 rounded-xl border bg-background p-3 text-left transition-[border-color,box-shadow,background-color] outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
        avatar ? "grid-cols-[auto_minmax(0,1fr)]" : "grid-cols-1",
        wide && "sm:col-span-2",
        checked ? "border-primary bg-primary/5 ring-1 ring-primary" : "hover:bg-accent",
      )}
    >
      {avatar}
      <span className="flex min-w-0 flex-col gap-1">
        <span className="flex flex-wrap items-baseline gap-x-1.5 text-xs text-muted-foreground">
          <span id={`${id}-who`} className="text-sm font-medium text-foreground">
            {who}
          </span>
          <span id={`${id}-meta`}>{meta}</span>
        </span>
        <span id={`${id}-value`} data-testid={`conflict-${side}`} className="min-w-0 text-sm">
          {children}
        </span>
      </span>
    </button>
  );
}

function DiffText({ parts }: { parts: DiffPart[] }) {
  return (
    <span className="break-words whitespace-pre-wrap">
      {parts.map((p, i) =>
        p.kind === "changed" ? (
          <mark key={i} className="rounded-sm bg-warning/20 px-0.5 text-foreground">
            {p.text}
          </mark>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </span>
  );
}

function Preview({ preview }: { preview: ValuePreview }) {
  switch (preview.kind) {
    case "empty":
      return <span className="italic text-muted-foreground">{tr("conflict.empty")}</span>;
    case "text":
      return <span className="break-words whitespace-pre-wrap">{preview.text}</span>;
    case "image":
      return <img src={preview.src} alt="" className="max-h-24 max-w-full rounded border object-contain" />;
    case "yesNo":
      return <span>{tr(preview.value ? "conflict.yes" : "conflict.no")}</span>;
    case "list":
      return (
        <span className="flex flex-col gap-1">
          <span className="text-muted-foreground">{trn("conflict.items", preview.count)}</span>
          {preview.items.some(Boolean) && (
            <span className="flex flex-col">
              {preview.items.map((item, i) => (
                <span key={i} className="truncate">{`${i + 1}. ${item || "…"}`}</span>
              ))}
              {preview.count > preview.items.length && <span>…</span>}
            </span>
          )}
        </span>
      );
    case "fields":
      return (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5">
          {preview.entries.map((e) => (
            <div key={e.label} className="contents">
              <dt className="text-muted-foreground">{e.label}</dt>
              <dd className="truncate">{e.text}</dd>
            </div>
          ))}
        </dl>
      );
  }
}
