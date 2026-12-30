// The sections of a page on a phone: the same actions as Studio's SectionList (a drag, a row's icons and its menu), each
// one a button with its name. Only a row's grip drags it, so the list scrolls under a finger.
import { tr } from "@/i18n/use-t.ts";
import { LIFTED_ROW, useGripSort } from "@/lib/grip-sort";
import { canMakeSectionReusable } from "@/components/sections-editor/page-sections";
import type { SectionList } from "@/components/sections-editor/section-list";
import { getSectionPreviewImageSrc } from "@/components/sections-editor/section-preview-image";
import { sectionHasMissingRequiredField } from "@/components/sections-editor/section-required-status";
import { sectionDisplayLabel } from "@/components/sections-editor/section-title";
import { canAddSectionVariant } from "@/components/sections-editor/section-variants";
import { MissingRequiredMarker } from "@/components/sections-editor/missing-required-marker";
import { cn } from "@decocms/ui/lib/utils.ts";
import { ArrowDown, ArrowUp, ChevronRight, Copy01, Cube01, DotsHorizontal, Eye, EyeOff, Globe01, LayersThree01, Link01, Trash01 } from "@untitledui/icons";
import { useEffect, useRef, useState, type ComponentProps, type ComponentType, type ReactNode, type RefObject } from "react";
import { followItem } from "./conflict";

type Icon = ComponentType<{ size?: number; className?: string }>;

export function PhoneSectionList({
  listKey,
  rawSections,
  sections,
  meta,
  decofile,
  onSelect,
  onReorder,
  onDelete,
  onDuplicate,
  onMakeReusable,
  onToggleHidden,
  onAddVariant,
  onDetach,
  onCopyLink,
  readOnly,
  markOf,
}: ComponentProps<typeof SectionList>) {
  /** The row whose options are open. */
  const [open, setOpen] = useState<number | null>(null);
  useEffect(() => setOpen(null), [listKey]);
  // They follow their section, not its place: after a move, an undo, or someone else's change.
  const was = useRef(rawSections);
  if (was.current !== rawSections) {
    const mine = open === null ? undefined : was.current[open];
    const same = mine ? rawSections.indexOf(mine) : -1;
    const to = open === null ? null : same >= 0 ? same : followItem(was.current, rawSections, open);
    was.current = rawSections;
    if (to !== open) setOpen(to);
  }
  // The options are in sight, also in a low panel; after a move the finger, or the focus, goes on with the same section.
  const nameAt = (i: number) => sectionDisplayLabel(sections[i]!, rawSections[i], meta);
  const sort = useGripSort({ items: rawSections, nameOf: nameAt, onMove: (from, to) => onReorder?.(from, to), onLift: () => setOpen(null) });
  const { list, lifted } = sort;
  const moved = useRef<"up" | "down" | null>(null);
  useEffect(() => {
    const row = open === null ? null : list.current?.children[open];
    if (!row) return;
    row.scrollIntoView?.({ block: "nearest" });
    const [first, second] = moved.current === "up" ? ["up", "down"] : ["down", "up"];
    if (moved.current) (row.querySelector<HTMLElement>(`[data-move=${first}]:enabled`) ?? row.querySelector<HTMLElement>(`[data-move=${second}]`))?.focus({ preventScroll: true });
    moved.current = null;
  }, [open]);
  if (sections.length === 0) return <p className="pill-scale px-1 py-3 text-[15px] text-muted-foreground">{tr("sectionsEditor.sectionList.noSections")}</p>;
  const last = sections.length - 1;
  return (
    <>
    <ul ref={list as RefObject<HTMLUListElement | null>} className={cn("pill-scale flex flex-col divide-y divide-border rounded-[18px] bg-card shadow-[0_0_0_1px_var(--border)]", lifted === null && "overflow-hidden")}>
      {sections.map((s, i) => {
        const raw = rawSections[i];
        const name = nameAt(i);
        const image = raw && meta ? getSectionPreviewImageSrc(raw, meta) : undefined;
        const Kind = s.isSavedBlock ? Globe01 : s.isMultivariate ? LayersThree01 : Cube01;
        const sub = [s.isHidden && tr("pill.hidden"), s.isSavedBlock ? tr("publishDialog.globalSection") : s.isMultivariate && tr("pill.withVariants")].filter(Boolean).join(" · ");
        const options = open === i;
        /** Closes the options: the row is another one now. */
        const then = (run: () => void) => () => {
          setOpen(null);
          run();
        };
        const move = (to: number) => () => {
          moved.current = to < i ? "up" : "down";
          onReorder?.(i, to);
        };
        return (
          <li key={i} data-section-row={i} data-sort-row className={cn(lifted === i && LIFTED_ROW)}>
            <div className="flex min-h-15 items-center">
              {!readOnly && sort.grip(i)}
              <button type="button" onClick={() => onSelect(i)} className={cn("flex min-w-0 flex-1 items-center gap-3 self-stretch py-2 text-left active:bg-accent focus-visible:bg-accent focus-visible:outline-none", readOnly && "pl-3.5")}>
                {image ? (
                  <img src={image} alt="" referrerPolicy="no-referrer" className="h-9 w-12 shrink-0 rounded-md object-cover shadow-[0_0_0_1px_var(--border)]" />
                ) : (
                  <Kind size={20} className={cn("shrink-0 text-muted-foreground", s.isSavedBlock && "text-global-section-fg dark:text-global-section-fg-dark")} />
                )}
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className={cn("truncate text-base leading-[21px]", s.isHidden && "line-through opacity-60")}>{name}</span>
                  {sub && <span className="truncate text-[13px] leading-[17px] text-muted-foreground">{sub}</span>}
                </span>
                {sectionHasMissingRequiredField(raw, s, decofile, meta) && <MissingRequiredMarker />}
                {markOf?.(i)}
                {readOnly && <ChevronRight size={18} className="mr-3.5 shrink-0 text-muted-foreground" />}
              </button>
              {!readOnly && (
                <button
                  type="button"
                  onClick={() => setOpen(options ? null : i)}
                  aria-expanded={options}
                  aria-label={tr("pill.optionsOf", { name })}
                  className={cn("mr-1.5 flex size-11 shrink-0 items-center justify-center rounded-full text-muted-foreground active:bg-accent focus-ring", options && "bg-accent text-foreground")}
                >
                  <DotsHorizontal size={20} />
                </button>
              )}
            </div>
            {options && (
              <div role="group" aria-label={tr("pill.optionsOf", { name })} className="px-2 pb-3">
                <div className="grid grid-cols-5 gap-1 max-[359px]:gap-0.5">
                  <Option icon={ArrowUp} label={tr("pill.up")} move="up" disabled={i === 0} onClick={move(i - 1)} />
                  <Option icon={ArrowDown} label={tr("pill.down")} move="down" disabled={i === last} onClick={move(i + 1)} />
                  <Option icon={s.isHidden ? Eye : EyeOff} label={s.isHidden ? tr("pill.show") : tr("pill.hide")} onClick={() => onToggleHidden(i)} />
                  <Option icon={Copy01} label={tr("sectionsEditor.sectionList.duplicateMenuItem")} onClick={then(() => onDuplicate(i))} />
                  <Option icon={Trash01} label={tr("pill.remove")} danger onClick={then(() => onDelete(i))} />
                </div>
                <div className="flex flex-col empty:hidden">
                  {canAddSectionVariant(s) && <More icon={LayersThree01} onClick={then(() => onAddVariant(i))}>{tr("sectionsEditor.sectionList.addVariantMenuItem")}</More>}
                  {canMakeSectionReusable(s) && <More icon={Globe01} onClick={then(() => onMakeReusable(i))}>{tr("sectionsEditor.sectionList.makeReusableMenuItem")}</More>}
                  {s.isSavedBlock === true && !s.isMultivariate && <More icon={Cube01} onClick={then(() => onDetach(i))}>{tr("sectionsEditor.sectionList.detachMenuItem")}</More>}
                  {onCopyLink && <More icon={Link01} onClick={then(() => onCopyLink(i))}>{tr("sectionsEditor.contentLink.copySectionLink")}</More>}
                </div>
              </div>
            )}
          </li>
        );
      })}
    </ul>
    {sort.status}
    </>
  );
}

function Option({ icon: Icon, label, danger, disabled, move, onClick }: { icon: Icon; label: string; move?: "up" | "down"; danger?: boolean; disabled?: boolean; onClick(): void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      data-move={move}
      className={cn("flex h-14 min-w-0 flex-col items-center justify-center gap-1 rounded-[14px] bg-muted text-[11px] font-medium active:bg-accent disabled:opacity-35 focus-ring max-[359px]:text-[10px]", danger && "text-destructive")}
    >
      <Icon size={20} />
      <span className="max-w-full truncate">{label}</span>
    </button>
  );
}

function More({ icon: Icon, onClick, children }: { icon: Icon; onClick(): void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="mt-1 flex h-11 items-center gap-3 rounded-[14px] px-3 text-left text-[15px] active:bg-accent focus-ring">
      <Icon size={18} className="shrink-0 text-muted-foreground" />
      <span className="truncate">{children}</span>
    </button>
  );
}
