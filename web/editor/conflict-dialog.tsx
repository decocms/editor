// The question after a refused save or publish: someone else changed a file that this person also changed. Each object
// with `__resolveType` in it is a block of its own (Gimenes, 2026-12-17): the blocks both changed are asked one at a
// time, with nothing chosen; a block only one side changed comes with that side. No field is merged: an answer takes the
// whole block of one side. Nothing of the file is saved until they answer.
// Adapted from deco Studio's form conflict dialog (decocms/studio, form-conflict-dialog.tsx) with the editor's components.
import { PersonAvatar } from "../avatars.tsx";
import { Button } from "@decocms/ui/components/button.tsx";
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@decocms/ui/components/alert-dialog.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { getSectionDisplayTitle } from "@/components/sections-editor/section-title";
import { resolveSchema, type LiveMeta, type SchemaProperty } from "@/components/sections-editor/resolve-schema";
import { useId, useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { localeTag, tr, trn } from "@/i18n/use-t.ts";
import { blockLabel } from "./cms";
import { mergeBlocks, partDifferences, type BlockPart, type Side } from "./block-merge";
import type { Step } from "./conflict";
import { diffWords, previewValue, type DiffPart, type ValuePreview } from "./conflict-preview";
import { useMonitorTransport } from "./monitor";
import { usePeople, type Person } from "./people";
import { useEditor, type BlockConflict } from "./store";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/** "aboutText" → "About text", as the form titles a key its schema does not. */
const titleOfKey = (k: string) => k.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").replace(/^\p{Ll}/u, (c) => c.toUpperCase());

/** A list item by what the form calls it: a section's title, a saved block's name, else its position. */
export function itemLabel(item: unknown, index: number, meta: LiveMeta | null): string {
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

/** The open question, one file at a time; inside it, one block at a time. */
export function ConflictDialog() {
  const ed = useEditor();
  const people = usePeople(useMonitorTransport());
  const c = ed.conflicts[0];
  if (!c) return null;
  return <BlockSteps key={`${c.name}#${String(c.again)}#${String(c.live)}`} conflict={c} people={people} />;
}

/**
 * Screen "C" (Gimenes, 2026-12-17): the blocks both sides changed, one by one, with nothing chosen; then every block that
 * changed, the ones only one side changed already with that side, and the save of the result.
 */
function BlockSteps({ conflict, people }: { conflict: BlockConflict; people: Map<string, Person> }) {
  const ed = useEditor();
  const merge = useMemo(() => mergeBlocks(conflict.base, conflict.mine, conflict.theirs), [conflict]);
  const [choices, setChoices] = useState<Record<string, Side>>({});
  const [step, setStep] = useState(0);
  const [saving, setSaving] = useState(false);
  const fromLive = conflict.live !== undefined;
  const userId = fromLive ? conflict.published?.userId : conflict.editor?.userId;
  const person = userId ? people.get(userId) : undefined;
  const who = firstName(person);
  const block = blockLabel(conflict.name, conflict.theirs ?? conflict.mine);
  const root = conflict.theirs ?? conflict.mine;
  const deleted = conflict.theirs === undefined;
  const when = fromLive ? conflict.published?.at : conflict.editor?.at;
  const theirName = fromLive ? (who ?? tr("conflict.liveSide")) : (person?.name?.trim() || person?.email || tr("conflict.someoneElse"));
  const title = fromLive
    ? who
      ? tr(deleted ? "conflict.publishedDeletedTitle" : "conflict.publishedTitle", { who, block })
      : tr(deleted ? "conflict.liveDeletedTitle" : "conflict.liveTitle", { block })
    : tr(deleted ? "conflict.deletedTitle" : "conflict.changedBlockTitle", { who: who ?? tr("conflict.someoneElse"), block });
  const description = fromLive
    ? conflict.published?.draft
      ? tr("conflict.liveDescDraft", { draft: conflict.published.draft, when: relative(conflict.published.at) })
      : tr("conflict.liveDesc")
    : tr("conflict.descBlock");
  const asked = merge.asked;
  const reviewing = step >= asked.length;
  const part = asked[step];
  const sideOf = (p: BlockPart): Side | undefined => choices[p.id] ?? p.preset;
  const choose = (p: BlockPart, s: Side) => setChoices((c) => ({ ...c, [p.id]: s }));
  const labelOf = (p: BlockPart) => (p.change === "order" ? tr("conflict.order", { list: clashLabel(p.path, root, ed.meta, block).label }) : clashLabel(p.path, root, ed.meta, block).label);
  const apply = async () => {
    setSaving(true);
    try {
      const blocks = Object.fromEntries(merge.parts.map((p) => [p.id, sideOf(p) ?? "mine"]));
      await ed.resolveConflict(conflict.name, { blocks });
    } catch (e) {
      toast.error(tr("draftBar.couldNotSave"), { description: e instanceof Error ? e.message : String(e) });
    } finally {
      setSaving(false);
    }
  };
  const onKey = (e: KeyboardEvent<HTMLElement>) => {
    const by = ({ ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 } as Record<string, number>)[e.key];
    if (!by || !part) return;
    e.preventDefault();
    const next: Side = choices[part.id] === "mine" ? "theirs" : "mine";
    choose(part, next);
    e.currentTarget.querySelector<HTMLElement>(`[data-testid="conflict-${next}"]`)?.closest<HTMLElement>('[role="radio"]')?.focus();
  };
  const theirAvatar = person ? <PersonAvatar image={person.image} name={theirName} size="sm" className="text-xs" /> : <PersonAvatar image="icon://user" name="" muted size="sm" />;
  const theirMeta = fromLive ? (when ? tr("conflict.publishedWhen", { when: relative(when) }) : tr("conflict.livePublished")) : when ? tr("conflict.savedWhen", { when: relative(when) }) : tr("conflict.alreadySaved");
  return (
    <AlertDialog open>
      <AlertDialogContent // On a phone: a sheet at the foot, all of it scrolls, with its buttons under the thumb. In a short panel (a
        // chat) the long description gives its room to the two versions.
        className="max-h-[85vh] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-2xl max-sm:top-auto max-sm:bottom-0 max-sm:max-h-[calc(100dvh-env(safe-area-inset-top)-12px)] max-sm:max-w-none max-sm:translate-y-0 max-sm:grid-rows-none max-sm:gap-3 max-sm:overflow-y-auto max-sm:overscroll-contain max-sm:rounded-b-none max-sm:rounded-t-[28px] max-sm:p-5 max-sm:pb-0" data-testid="conflict-dialog" onEscapeKeyDown={(e) => e.preventDefault()}>
        <AlertDialogHeader className="text-left">
          <AlertDialogTitle className="max-sm:text-lg max-sm:leading-6">{title}</AlertDialogTitle>
          <AlertDialogDescription className="max-sm:[@media(max-height:600px)]:sr-only">{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <div className="-mx-2 flex min-h-0 flex-col gap-3 overflow-y-auto px-2 py-1 max-sm:overflow-visible">
          {conflict.again && <p role="status" className="text-sm text-muted-foreground">{tr("conflict.changedAgain")}</p>}
          {asked.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <span className="text-xs text-muted-foreground" data-testid="conflict-step">
                {reviewing ? tr("conflict.reviewStep") : tr("conflict.step", { n: step + 1, total: asked.length })}
              </span>
              <div className="flex gap-1" aria-hidden>
                {asked.map((p, i) => (
                  <span key={p.id} className={cn("h-1 flex-1 rounded-full", i === step ? "bg-foreground" : choices[p.id] ? "bg-primary" : "bg-muted")} />
                ))}
              </div>
            </div>
          )}
          {part && !reviewing ? (
            <>
              <div className="flex flex-col gap-0.5">
                <span className="text-sm font-medium" data-testid="conflict-block">{labelOf(part)}</span>
                <span className="text-xs text-muted-foreground">{tr("conflict.bothChanged", { name: theirName })}</span>
              </div>
              <div role="radiogroup" aria-label={tr("conflict.versionToKeep")} className="grid gap-2 sm:grid-cols-2" onKeyDown={onKey}>
                <Card checked={choices[part.id] === "mine"} onChoose={() => choose(part, "mine")} avatar={<PersonAvatar name={tr("conflict.you")} size="sm" className="text-xs" />} who={tr("conflict.useMine")} meta={conflict.publish ? tr("conflict.inDraft") : tr("conflict.notSavedYet")} side="mine">
                  <PartSide part={part} side="mine" root={root} block={block} />
                </Card>
                <Card checked={choices[part.id] === "theirs"} onChoose={() => choose(part, "theirs")} avatar={theirAvatar} who={fromLive && !who ? tr("conflict.useLive") : tr("conflict.useTheirs", { name: theirName })} meta={theirMeta} side="theirs">
                  <PartSide part={part} side="theirs" root={root} block={block} />
                </Card>
              </div>
            </>
          ) : (
            <Review parts={merge.parts} sideOf={sideOf} labelOf={labelOf} theirName={theirName} onFlip={(p) => (p.by === "both" ? setStep(asked.indexOf(p)) : choose(p, sideOf(p) === "mine" ? "theirs" : "mine"))} />
          )}
        </div>
        <AlertDialogFooter className="items-center gap-2 max-sm:sticky max-sm:bottom-0 max-sm:-mx-5 max-sm:flex-row max-sm:bg-popover max-sm:px-5 max-sm:pt-2 max-sm:pb-[max(16px,env(safe-area-inset-bottom))] max-sm:[&>button]:h-12 max-sm:[&>button]:flex-1 max-sm:[&>button]:text-base">
          {step > 0 && (
            <Button type="button" variant="outline" data-testid="conflict-back" onClick={() => setStep((s) => s - 1)}>
              {tr("conflict.previous")}
            </Button>
          )}
          {!reviewing ? (
            <Button type="button" data-testid="conflict-primary" disabled={!part || !choices[part.id]} onClick={() => setStep((s) => s + 1)}>
              {step + 1 < asked.length ? tr("conflict.next") : tr("conflict.review")}
            </Button>
          ) : (
            <Button type="button" data-testid="conflict-primary" disabled={saving || asked.some((p) => !choices[p.id])} onClick={(e) => e.detail <= 1 && void apply()}>
              {tr("conflict.save")}
            </Button>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** One version of a part: where it differs from the other, or that it is not there. */
function PartSide({ part, side, root, block }: { part: BlockPart; side: Side; root: unknown; block: string }) {
  const ed = useEditor();
  const value = side === "mine" ? part.mine : part.theirs;
  if (value === undefined) return <span className="italic text-muted-foreground">{tr(part.change === "add" ? "conflict.notAdded" : "conflict.deleted")}</span>;
  if (part.change === "order") {
    const items = Array.isArray(value) ? value : [];
    return (
      <span className="flex flex-col">
        {items.map((item, i) => (
          <span key={i} className="truncate">{`${i + 1}. ${itemLabel(item, i, ed.meta)}`}</span>
        ))}
      </span>
    );
  }
  const rows = partDifferences(part).map((d) => ({ d, ...clashLabel([...part.path, ...d.path], root, ed.meta, block) }));
  if (rows.length === 0) return null;
  return (
    <span className="flex flex-col gap-1">
      {rows.slice(0, 4).map(({ d, label, schema }, i) => {
        const [m, t] = [previewValue(d.mine, schema), previewValue(d.theirs, schema)];
        const diff = m.kind === "text" && t.kind === "text" ? diffWords(m.text, t.text) : null;
        return (
          <span key={i} className="flex min-w-0 flex-col">
            <span className="text-xs text-muted-foreground">{label}</span>
            {diff ? <DiffText parts={diff[side]} /> : <Preview preview={side === "mine" ? m : t} />}
          </span>
        );
      })}
      {rows.length > 4 && <span className="text-xs text-muted-foreground">{trn("conflict.moreDifferences", rows.length - 4)}</span>}
    </span>
  );
}

/** Every block that changed and the version that stays; a click changes it (a question goes back to its step). */
function Review({ parts, sideOf, labelOf, theirName, onFlip }: { parts: BlockPart[]; sideOf(p: BlockPart): Side | undefined; labelOf(p: BlockPart): string; theirName: string; onFlip(p: BlockPart): void }) {
  return (
    <div className="flex flex-col gap-2" data-testid="conflict-review">
      <p className="text-sm text-muted-foreground">{tr("conflict.reviewDesc", { name: theirName })}</p>
      <ul className="flex flex-col divide-y rounded-lg border">
        {parts.map((p) => {
          const s = sideOf(p);
          const who = p.by === "mine" ? tr("conflict.you") : theirName;
          const by =
            p.by === "both"
              ? tr("conflict.byBoth")
              : p.change === "add"
                ? tr("conflict.addedBy", { name: who })
                : p.change === "delete"
                  ? tr("conflict.deletedBy", { name: who })
                  : p.by === "mine"
                    ? tr("conflict.byYou")
                    : tr("conflict.byThem", { name: theirName });
          return (
            <li key={p.id} className="flex items-center gap-2 px-3 py-2 text-sm max-sm:flex-wrap max-sm:gap-y-0 max-sm:pr-1 max-sm:pb-0">
              <span className="flex min-w-0 flex-1 flex-col max-sm:basis-full">
                <span className="truncate font-medium">{labelOf(p)}</span>
                <span className="text-xs text-muted-foreground">{by}</span>
              </span>
              <span className={cn("shrink-0 rounded-full border px-2 py-0.5 text-xs max-sm:mr-auto", s === "mine" ? "border-primary text-primary" : "border-warning text-foreground")}>{s === "mine" ? tr("conflict.keptMine") : tr("conflict.keptTheirs", { name: theirName })}</span>
              <Button type="button" variant="ghost" size="sm" className="max-sm:h-11" onClick={() => onFlip(p)}>
                {tr("conflict.change")}
              </Button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Card({ checked, onChoose, avatar, who, meta, side, children }: { checked: boolean; onChoose(): void; avatar: ReactNode; who: string; meta: string; side: string; children: ReactNode }) {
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
