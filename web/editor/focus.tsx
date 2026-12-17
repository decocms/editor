// Focus mode: the MCP app at 640px or less (a phone, a narrow chat panel). One iOS-style tab bar at the bottom with
// five fixed items (Draft · Page · Device · the section's action · Publish) and the section's name as a title at the
// top that opens the list of sections. Every sheet opens an existing part of the editor: the drafts of the store, the
// page list and block form of ContentView, the publish dialog. Wide widths and the standalone app do not use it.
import { tr, trn } from "@/i18n/use-t.ts";
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle } from "@decocms/ui/components/drawer.tsx";
import { Input } from "@decocms/ui/components/input.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { Check, ChevronDown, Edit05, File06, Monitor01, Phone01, Plus, Rocket01, SearchMd } from "@untitledui/icons";
import { createPortal } from "react-dom";
import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentType, type ReactNode } from "react";
import { displayDrafts } from "./draft-names";
import { pillView } from "./draft-pill";
import { FOCUS_QUERY, focusSlots, shortDraftName } from "./focus-slots";
import { PublishDialog } from "./publish-dialog";
import { editCycleRunning, useEditor } from "./store";

type Icon = ComponentType<{ size?: number; className?: string }>;
export type FocusSheet = "drafts" | "pages" | "edit" | "review" | "sections" | null;
export type FocusViewport = "desktop" | "mobile";
/** A section's primary action (New, Upload, Save…), shown as the tab bar's fourth item. */
export interface FocusAction {
  label: string;
  icon: Icon;
  run(): void;
  disabled?: boolean;
}

interface FocusState {
  on: boolean;
  sheet: FocusSheet;
  setSheet(s: FocusSheet): void;
  viewport: FocusViewport;
  setViewport(v: FocusViewport): void;
  action: FocusAction | null;
  setAction(a: FocusAction | null): void;
}

const Ctx = createContext<FocusState>({ on: false, sheet: null, setSheet: () => {}, viewport: "mobile", setViewport: () => {}, action: null, setAction: () => {} });
export const useFocus = () => useContext(Ctx);

const subscribe = (cb: () => void) => {
  const q = globalThis.matchMedia?.(FOCUS_QUERY);
  q?.addEventListener("change", cb);
  return () => q?.removeEventListener("change", cb);
};
/** Whether the app is narrow enough for focus mode. */
export function useNarrow(): boolean {
  return useSyncExternalStore(subscribe, () => !!globalThis.matchMedia?.(FOCUS_QUERY).matches, () => false);
}

/** The section's primary action while focus mode is on. `null`: the section has none (the item is dimmed). */
export function useFocusAction(a: FocusAction | null) {
  const { on, setAction } = useFocus();
  const latest = useRef(a);
  latest.current = a;
  const label = a?.label;
  const icon = a?.icon;
  const disabled = !!a?.disabled;
  useEffect(() => {
    if (!on || !label || !icon) return;
    setAction({ label, icon, disabled, run: () => latest.current?.run() });
    return () => setAction(null);
  }, [on, label, icon, disabled, setAction]);
}

/** The state of focus mode for the section inside. Always rendered, so turning it on or off keeps the section's state. */
export function FocusProvider({ on, children }: { on: boolean; children: ReactNode }) {
  const [sheet, setSheet] = useState<FocusSheet>(null);
  const [viewport, setViewport] = useState<FocusViewport>("mobile");
  const [action, setAction] = useState<FocusAction | null>(null);
  const value = useMemo(() => ({ on, sheet: on ? sheet : null, setSheet, viewport, setViewport, action: on ? action : null, setAction }), [on, sheet, viewport, action]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** The section's frame in focus mode: the title at the top, the section, the tab bar. Off, only the section. */
export function FocusFrame({
  sections,
  section,
  onSection,
  title = true,
  draftSlot,
  children,
}: {
  sections: ReadonlyArray<{ id: string; label: string; icon: Icon }>;
  section: string;
  onSection(id: string): void;
  /** The section's title row; off where the page already has a header that switches sections (the standalone app). */
  title?: boolean;
  /** Where the page's top bar takes the draft picker (the standalone app); the tab bar then drops its Draft item. */
  draftSlot?: HTMLElement | null;
  children: ReactNode;
}) {
  const f = useFocus();
  const label = sections.find((s) => s.id === section)?.label ?? section;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {f.on && title && (
        <button
          type="button"
          onClick={() => f.setSheet("sections")}
          aria-label={tr("focus.sectionChangeSection", { label })}
          className="flex h-11 shrink-0 items-center justify-center gap-1 border-b border-border text-[17px] font-semibold"
        >
          {label}
          <ChevronDown size={16} className="text-muted-foreground" />
        </button>
      )}
      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
      {f.on && <TabBar section={section} draftTab={!draftSlot} />}
      {f.on && draftSlot && createPortal(<TopbarDraft section={section} />, draftSlot)}
      {f.on && (
        <FocusSheetFrame open={f.sheet === "sections"} title={tr("common.sections")}>
          <Group>
            {sections.map((s) => (
              <Row
                key={s.id}
                onClick={() => {
                  f.setSheet(null);
                  onSection(s.id);
                }}
                selected={s.id === section}
              >
                <s.icon size={18} className="shrink-0 text-muted-foreground" />
                <span className="flex-1">{s.label}</span>
              </Row>
            ))}
          </Group>
        </FocusSheetFrame>
      )}
    </div>
  );
}

/** The draft picker in the page's top bar: the current draft's dot and name; opens the same drafts sheet as the tab. */
function TopbarDraft({ section }: { section: string }) {
  const f = useFocus();
  const ed = useEditor();
  const shown = useMemo(() => displayDrafts(ed.drafts ?? (ed.draft ? [ed.draft] : []), ed.labels), [ed.drafts, ed.draft, ed.labels]);
  const current = ed.draft ? shown.get(ed.draft.name) : undefined;
  if (!focusSlots(section, { hasAction: false, canPublish: false }).draft || !current) return null;
  return (
    <button
      type="button"
      onClick={() => f.setSheet("drafts")}
      aria-label={tr("focus.draft2", { label: current.label })}
      aria-expanded={f.sheet === "drafts"}
      className="inline-flex h-8 max-w-[45vw] min-w-0 items-center gap-1.5 rounded-full border border-border bg-background pr-2 pl-2.5 text-sm focus-ring"
    >
      <span className={cn("size-2 shrink-0 rounded-full", current.dot)} />
      <span className="min-w-0 truncate">{current.label}</span>
      <ChevronDown size={14} className="shrink-0 text-muted-foreground" />
    </button>
  );
}

function TabBar({ section, draftTab = true }: { section: string; draftTab?: boolean }) {
  const f = useFocus();
  const ed = useEditor();
  const count = ed.changes ? Object.keys(ed.changes).length : 0;
  const shown = useMemo(() => displayDrafts(ed.drafts ?? (ed.draft ? [ed.draft] : []), ed.labels), [ed.drafts, ed.draft, ed.labels]);
  const current = ed.draft ? shown.get(ed.draft.name) : undefined;
  const view = pillView({ status: ed.draftStatus, label: current?.label ?? null, count, saving: editCycleRunning(ed.save, ed.previewCycle) });
  const slots = focusSlots(section, { hasAction: !!f.action && !f.action.disabled, canPublish: view.canPublish });
  const mobile = f.viewport === "mobile";
  const ActionIcon = f.action?.icon ?? Edit05;
  return (
    <>
      <nav
        aria-label="Editor"
        className="flex shrink-0 bg-background pb-[env(safe-area-inset-bottom)] shadow-[inset_0_0.5px_0_var(--border)]"
      >
        {draftTab && <Tab label={slots.draft && current ? shortDraftName(current.label) : tr("focus.draft")} on={f.sheet === "drafts"} off={!slots.draft || !ed.draft} aria={current ? tr("focus.draft2", { label: current.label }) : tr("focus.draft")} onClick={() => f.setSheet("drafts")}>
          <span className={cn("size-3 rounded-full", slots.draft && current ? current.dot : "bg-muted-foreground")} />
        </Tab>}
        <Tab label={tr("common.page")} on={f.sheet === "pages"} off={!slots.page} onClick={() => f.setSheet("pages")}>
          <File06 size={22} />
        </Tab>
        <Tab
          label={slots.device && !mobile ? tr("common.desktop") : tr("common.mobile")}
          off={!slots.device}
          aria={tr("focus.device", { device: mobile ? tr("common.mobile") : tr("common.desktop") })}
          onClick={() => f.setViewport(mobile ? "desktop" : "mobile")}
        >
          {slots.device && !mobile ? <Monitor01 size={22} /> : <Phone01 size={22} />}
        </Tab>
        <Tab label={f.action?.label ?? tr("common.edit")} on={f.sheet === "edit"} off={!slots.action} onClick={() => f.action?.run()}>
          <ActionIcon size={22} />
        </Tab>
        <Tab label={tr("common.publish")} on={f.sheet === "review"} off={!slots.review} aria={count ? trn("focus.reviewAndPublishChanges", count) : tr("focus.reviewAndPublish")} onClick={() => f.setSheet("review")}>
          <span className="relative">
            <Rocket01 size={22} />
            {slots.draft && count > 0 && (
              <span className="absolute -top-1.5 -right-2.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] leading-none font-semibold text-white tabular-nums">{count}</span>
            )}
          </span>
        </Tab>
      </nav>
      <DraftSheet />
      <PublishDialog open={f.sheet === "review"} onOpenChange={(v) => f.setSheet(v ? "review" : null)} sheet />
    </>
  );
}

function Tab({ label, on, off, aria, onClick, children }: { label: string; on?: boolean; off?: boolean; aria?: string; onClick(): void; children: ReactNode }) {
  return (
    <button
      type="button"
      disabled={off}
      aria-label={aria ?? label}
      aria-pressed={on}
      onClick={onClick}
      className={cn(
        "flex h-[49px] min-w-0 flex-1 flex-col items-center justify-center gap-0.5 text-muted-foreground transition-colors [-webkit-tap-highlight-color:transparent] active:text-primary disabled:opacity-35",
        on && "text-primary",
      )}
    >
      <span className="flex h-6 items-center">{children}</span>
      <span className="max-w-full truncate px-0.5 text-[10px] leading-none font-medium">{label}</span>
    </button>
  );
}

/** The current draft and the others, with New draft: the drafts menu of DraftBar, as a sheet. */
function DraftSheet() {
  const f = useFocus();
  const ed = useEditor();
  const [q, setQ] = useState("");
  const list = ed.drafts ?? [];
  const all = ed.draft && !list.some((d) => d.name === ed.draft!.name) ? [...list, ed.draft] : list;
  const shown = useMemo(() => displayDrafts(all, ed.labels), [all, ed.labels]);
  const needle = q.trim().toLowerCase();
  const rows = all
    .filter((d) => !needle || `${shown.get(d.name)?.label ?? ""} ${d.name}`.toLowerCase().includes(needle))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const close = () => {
    setQ("");
    f.setSheet(null);
  };
  return (
    <FocusSheetFrame open={f.sheet === "drafts"} title={tr("common.drafts")} onClose={close}>
      {all.length > 8 && <SearchField value={q} onChange={setQ} placeholder={tr("common.searchDrafts")} />}
      <Group>
        {rows.length === 0 && <p className="px-4 py-3 text-sm text-muted-foreground">{tr("common.noneMatch")}</p>}
        {rows.map((d) => {
          const s = shown.get(d.name);
          return (
            <Row
              key={d.name}
              selected={d.name === ed.draft?.name}
              onClick={() => {
                if (d.name !== ed.draft?.name) ed.selectDraft(d.name);
                close();
              }}
            >
              <span className={cn("size-2.5 shrink-0 rounded-full", s?.dot)} />
              <span className="min-w-0 flex-1 truncate">{s?.label ?? d.name}</span>
            </Row>
          );
        })}
      </Group>
      <Group>
        <Row
          onClick={() => {
            close();
            void ed.newDraft();
          }}
        >
          <Plus size={18} className="shrink-0 text-primary" />
          <span className="flex-1 text-primary">{tr("common.newDraft")}</span>
        </Row>
      </Group>
    </FocusSheetFrame>
  );
}

/** A bottom sheet of focus mode: grabber, title, Done, a scrolling body. Closing it clears the open sheet. `bare`: the
 * body is the caller's (the block form), tall, and only the grabber drags, so the form's own gestures work. */
export function FocusSheetFrame({ open, title, onClose, bare, children }: { open: boolean; title: string; onClose?(): void; bare?: boolean; children: ReactNode }) {
  const f = useFocus();
  const close = () => (onClose ? onClose() : f.setSheet(null));
  return (
    <Drawer open={open} onOpenChange={(v) => !v && close()} handleOnly={bare} repositionInputs={false}>
      <DrawerContent className={cn("pb-[env(safe-area-inset-bottom)]", bare ? "h-[88dvh] bg-background" : "bg-muted")}>
        <DrawerHeader className="relative py-3">
          <DrawerTitle className="truncate px-14 text-center text-[17px]">{title}</DrawerTitle>
          <button type="button" onClick={close} className="absolute top-1/2 right-4 -translate-y-1/2 text-[17px] font-semibold text-primary">
            {tr("common.done")}
          </button>
        </DrawerHeader>
        {bare ? children : <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-4 pb-6">{children}</div>}
      </DrawerContent>
    </Drawer>
  );
}

/** An inset grouped list (iOS). */
export function Group({ children }: { children: ReactNode }) {
  return <div className="flex shrink-0 flex-col divide-y divide-border overflow-hidden rounded-xl bg-background">{children}</div>;
}

export function Row({ onClick, selected, children }: { onClick(): void; selected?: boolean; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-current={selected || undefined} className="flex min-h-11 w-full items-center gap-3 px-4 py-2 text-left text-[15px] active:bg-accent">
      {children}
      {selected && <Check size={18} className="shrink-0 text-primary" />}
    </button>
  );
}

export function SearchField({ value, onChange, placeholder }: { value: string; onChange(v: string): void; placeholder: string }) {
  return (
    <div className="relative">
      <SearchMd size={14} className="absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground" />
      <Input className="h-9 rounded-xl bg-background pl-8" placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}
