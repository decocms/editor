// Focus mode: the editor at 640px or less (a phone, a narrow chat panel), in both entry points. The top bar has the
// section, which opens the list of sections, and at its right end the draft. An iOS-style tab bar at the bottom has
// four fixed items (Page · the section's action · Publish · the preview's device). Where the page has a bar of its own
// with the site switcher, the section and the draft are portalled into it; in deco Studio the frame draws the bar.
// Every sheet opens an existing part of the editor: the drafts of the store, the page list and block form of
// ContentView, the publish dialog. Wide widths do not use it.
import { tr, trn } from "@/i18n/use-t.ts";
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle } from "@decocms/ui/components/drawer.tsx";
import { Skeleton } from "@decocms/ui/components/skeleton.tsx";
import { Input } from "@decocms/ui/components/input.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { Check, ChevronDown, LinkExternal01, Edit05, File06, Monitor01, Phone01, Plus, Rocket01, Save01, SearchMd } from "@untitledui/icons";
import { createPortal } from "react-dom";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentType, type ReactNode } from "react";
import { draftMatches, emptyDraftsNote, shownDrafts } from "./draft-names";
import { pillView } from "./draft-pill";
import { draftLine, emptyDraftsText, newDraftOrToast } from "./draft-bar";
import { useMonitorTransport } from "./monitor";
import { authorLabel, usePeople } from "./people";
import { FOCUS_QUERY, focusSlots } from "./focus-slots";
import { DraftPeople, RowPeople } from "./presence-ui";
import { PublishDialog } from "./publish-dialog";
import { editCycleRunning, useEditor } from "./store";

type Icon = ComponentType<{ size?: number; className?: string }>;
export type FocusSheet = "drafts" | "pages" | "edit" | "review" | "sections" | null;
export type FocusViewport = "desktop" | "mobile";
/** A section's primary action (New, Upload, Save…), shown as the tab bar's second item. */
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

const Ctx = createContext<FocusState>({ on: false, sheet: null, setSheet: () => {}, viewport: "desktop", setViewport: () => {}, action: null, setAction: () => {} });
export const useFocus = () => useContext(Ctx);

/** Whether the app is narrow enough for focus mode (or matches another media query). */
export function useNarrow(query: string = FOCUS_QUERY): boolean {
  const subscribe = useCallback(
    (cb: () => void) => {
      const q = globalThis.matchMedia?.(query);
      q?.addEventListener("change", cb);
      return () => q?.removeEventListener("change", cb);
    },
    [query],
  );
  return useSyncExternalStore(subscribe, () => !!globalThis.matchMedia?.(query).matches, () => false);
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
  const [viewport, setViewport] = useState<FocusViewport>("desktop");
  const [action, setAction] = useState<FocusAction | null>(null);
  const value = useMemo(() => ({ on, sheet: on ? sheet : null, setSheet, viewport, setViewport, action: on ? action : null, setAction }), [on, sheet, viewport, action]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

type Sections = ReadonlyArray<{ id: string; label: string; icon: Icon }>;
const labelOf = (sections: Sections, section: string) => sections.find((s) => s.id === section)?.label ?? section;

/** The section and the draft go into the page's own top bar (`topbar`, beside the org and site switcher), else into a bar
 * of their own (deco Studio, which has its own switcher). */
function Topbar({ topbar, children }: { topbar?: HTMLElement | null; children: ReactNode }) {
  if (topbar === undefined) return <header className="flex h-12 shrink-0 items-center border-b border-border bg-background pr-1 pl-2">{children}</header>;
  return topbar && createPortal(children, topbar);
}

/** The place of the section and the draft in a top bar that has the switcher at its left: the switcher gives up its room first. */
export const TOPBAR_SLOT = "flex min-w-0 shrink items-center";

/** The section's name, which opens the list of sections. `roomy`: the bar has no switcher. */
function SectionButton({ label, roomy, waiting }: { label: string; roomy: boolean; waiting?: boolean }) {
  const f = useFocus();
  return (
    <button
      type="button"
      onClick={waiting ? undefined : () => f.setSheet("sections")}
      aria-label={tr("focus.sectionChangeSection", { label })}
      aria-haspopup="dialog"
      aria-expanded={f.sheet === "sections"}
      className={cn("flex h-11 min-w-11 items-center gap-1 rounded-lg px-1.5 font-semibold focus-ring active:bg-accent", roomy ? "mr-auto text-[17px]" : "text-sm")}
    >
      <span className="truncate">{label}</span>
      <ChevronDown size={roomy ? 16 : 14} className="shrink-0 text-muted-foreground" />
    </button>
  );
}

/** The section's frame in focus mode: the top bar, the section, the tab bar. Off, only the section. */
export function FocusFrame({
  sections,
  section,
  onSection,
  topbar,
  children,
}: {
  sections: Sections;
  section: string;
  onSection(id: string): void;
  /** Where the page's own top bar takes the section and the draft (null until it is mounted). Not given: the frame draws
   * its own bar (deco Studio). */
  topbar?: HTMLElement | null;
  children: ReactNode;
}) {
  const f = useFocus();
  const label = labelOf(sections, section);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {f.on && (
        <Topbar topbar={topbar}>
          <SectionButton label={label} roomy={topbar === undefined} />
          <DraftButton section={section} roomy={topbar === undefined} />
        </Topbar>
      )}
      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
      {f.on && <TabBar section={section} />}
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

/** FocusFrame while the site opens (its access is read first): the same bars, with nothing to tap yet. */
export function FocusFrameSkeleton({ sections, section, topbar, children }: { sections: Sections; section: string; topbar?: HTMLElement | null; children: ReactNode }) {
  const f = useFocus();
  const slots = focusSlots(section, { hasAction: false, canPublish: false });
  const waiting = actionOf(section);
  return (
    <div className="flex min-h-0 flex-1 flex-col" aria-busy>
      {f.on && (
        <Topbar topbar={topbar}>
          <SectionButton label={labelOf(sections, section)} roomy={topbar === undefined} waiting />
          {slots.draft && <DraftSkeleton roomy={topbar === undefined} />}
        </Topbar>
      )}
      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
      {f.on && (
        <nav aria-hidden className={TAB_BAR}>
          <Tab label={tr("common.page")} off onClick={() => {}}><File06 size={22} /></Tab>
          <Tab label={waiting.label} off onClick={() => {}}><waiting.icon size={22} /></Tab>
          <Tab label={tr("common.publish")} off onClick={() => {}}><Rocket01 size={22} /></Tab>
          <Tab label={tr("common.desktop")} off onClick={() => {}}><Monitor01 size={22} /></Tab>
        </nav>
      )}
    </div>
  );
}

/** The action's tab until the section registers its action (`useFocusAction`), so the tab does not change its name. */
function actionOf(section: string): Pick<FocusAction, "label" | "icon"> {
  switch (section) {
    case "content":
      return { label: tr("common.new"), icon: Plus };
    case "experiments":
      return { label: tr("rules.newTest"), icon: Plus };
    case "calendar":
      return { label: tr("rules.campaign"), icon: Plus };
    case "blog":
      return { label: tr("blog.newPost"), icon: Plus };
    case "settings":
      return { label: tr("common.save"), icon: Save01 };
    default:
      return { label: tr("common.edit"), icon: Edit05 };
  }
}

const DraftSkeleton = ({ roomy }: { roomy: boolean }) => <Skeleton className={cn("mx-1 h-8 shrink-0 rounded-full", roomy ? "w-24" : "w-[28vw] max-[374px]:w-10.5")} />;

/** The store's drafts as they show, and the current one. */
function useCurrentDraft() {
  const ed = useEditor();
  const shown = useMemo(() => shownDrafts(ed.drafts, ed.draft, ed.labels), [ed.drafts, ed.draft, ed.labels]);
  return ed.draft ? shown.get(ed.draft.name) : undefined;
}

/** The right end of the top bar: the current draft (opens the drafts sheet). `roomy`: the bar has no switcher, so the
 * draft's name may take more of it. Beside the switcher, the narrowest phones show only its dot. */
function DraftButton({ section, roomy }: { section: string; roomy: boolean }) {
  const f = useFocus();
  const ed = useEditor();
  const current = useCurrentDraft();
  const slots = focusSlots(section, { hasAction: false, canPublish: false });
  return (
    <>
      {slots.draft && current && (
        <>
          <DraftPeople phone />
          {/* A 44px target around a 32px pill, the height of the bar's other pills. */}
          <button
            type="button"
            onClick={() => f.setSheet("drafts")}
            aria-label={tr("focus.draft2", { label: current.label })}
            aria-haspopup="dialog"
            aria-expanded={f.sheet === "drafts"}
            className="group flex h-11 min-w-11 shrink-0 items-center px-1 outline-none"
          >
            <span className={cn("flex h-8 min-w-0 items-center gap-1.5 rounded-full border border-border bg-background pr-2 pl-2.5 text-sm group-focus-visible:ring-2 group-focus-visible:ring-ring/50", roomy ? "max-w-[45vw]" : "max-w-[28vw]")}>
              <span className={cn("size-2 shrink-0 rounded-full", current.dot)} />
              <span className={cn("min-w-0 truncate", !roomy && "max-[374px]:hidden")}>{current.label}</span>
              <ChevronDown size={14} className="shrink-0 text-muted-foreground" />
            </span>
          </button>
        </>
      )}
      {slots.draft && !current && (ed.draftStatus === "loading" || ed.draftStatus === "creating") && <DraftSkeleton roomy={roomy} />}
    </>
  );
}

const TAB_BAR = "flex shrink-0 bg-background pb-[env(safe-area-inset-bottom)] shadow-[inset_0_0.5px_0_var(--border)]";

function TabBar({ section }: { section: string }) {
  const f = useFocus();
  const ed = useEditor();
  const count = ed.changes ? Object.keys(ed.changes).length : 0;
  const current = useCurrentDraft();
  const view = pillView({ status: ed.draftStatus, label: current?.label ?? null, count, saving: editCycleRunning(ed.save, ed.previewCycle) });
  const slots = focusSlots(section, { hasAction: !!f.action && !f.action.disabled, canPublish: view.canPublish });
  const action = f.action ?? actionOf(section);
  // Outside Preview the device tab is dimmed and always says Desktop (the default), in its text, icon and label alike.
  const mobile = slots.device && f.viewport === "mobile";
  return (
    <>
      <nav aria-label="Editor" className={TAB_BAR}>
        <Tab label={tr("common.page")} on={f.sheet === "pages"} off={!slots.page} onClick={() => f.setSheet("pages")}>
          <File06 size={22} />
        </Tab>
        <Tab label={action.label} on={f.sheet === "edit"} off={!slots.action} onClick={() => f.action?.run()}>
          <action.icon size={22} />
        </Tab>
        <Tab label={tr("common.publish")} on={f.sheet === "review"} off={!slots.review} aria={count ? trn("focus.reviewAndPublishChanges", count) : tr("focus.reviewAndPublish")} onClick={() => f.setSheet("review")}>
          <span className="relative">
            <Rocket01 size={22} />
            {slots.draft && count > 0 && (
              <span className="absolute -top-1.5 -right-2.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] leading-none font-semibold text-white tabular-nums">{count}</span>
            )}
          </span>
        </Tab>
        <Tab
          label={mobile ? tr("common.mobile") : tr("common.desktop")}
          off={!slots.device}
          aria={tr("focus.device", { device: mobile ? tr("common.mobile") : tr("common.desktop") })}
          onClick={() => f.setViewport(mobile ? "desktop" : "mobile")}
        >
          {mobile ? <Phone01 size={22} /> : <Monitor01 size={22} />}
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

/** The current draft and the others, with New draft: the drafts menu of DraftBar, as a sheet from the top (its button is there). */
function DraftSheet() {
  const f = useFocus();
  const ed = useEditor();
  const [q, setQ] = useState("");
  const open = f.sheet === "drafts";
  // Who made each draft: the org's members, read only while the sheet is open.
  const monitor = useMonitorTransport();
  const people = usePeople(open ? monitor : null);
  const list = ed.drafts ?? [];
  const all = ed.draft && !list.some((d) => d.name === ed.draft!.name) ? [...list, ed.draft] : list;
  const shown = useMemo(() => shownDrafts(ed.drafts, ed.draft, ed.labels), [ed.drafts, ed.draft, ed.labels]);
  // The list failed to load: opening the sheet reads it again.
  const loadDrafts = ed.loadDrafts;
  useEffect(() => {
    if (open) loadDrafts();
  }, [open, loadDrafts]);
  const needle = q.trim();
  const match = (d: (typeof all)[number]) => draftMatches(needle, shown.get(d.name)?.label, d.name, authorLabel(d.createdBy, people));
  const current = ed.draft && match(ed.draft) ? all.find((d) => d.name === ed.draft!.name) : undefined;
  const others = all.filter((d) => d.name !== ed.draft?.name && match(d)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const count = ed.changes ? Object.keys(ed.changes).length : 0;
  const live = ed.draft?.previewUrl ? `${new URL(ed.draft.previewUrl).origin}/?__draft=off` : null;
  const close = () => {
    setQ("");
    f.setSheet(null);
  };
  // The desktop menu's line: who made it · how · when · preview host.
  const sub = (d: (typeof all)[number]) => draftLine(d, people);
  const row = (d: (typeof all)[number], chip?: number) => {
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
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate">{s?.label ?? d.name}</span>
          <span className="truncate text-xs text-muted-foreground">{sub(d)}</span>
        </span>
        <RowPeople draft={d.name} />
        {!!chip && <span className="shrink-0 rounded-full bg-muted px-1.5 text-xs text-muted-foreground tabular-nums">{chip}</span>}
      </Row>
    );
  };
  return (
    <FocusSheetFrame open={open} title={tr("common.drafts")} onClose={close} from="top">
      {all.length > 8 && <SearchField value={q} onChange={setQ} placeholder={tr("common.searchDrafts")} />}
      {live && !needle && (
        <Group>
          <a href={live} target="_blank" rel="noreferrer" className="flex min-h-11 w-full items-center gap-3 px-4 py-2 text-[15px] active:bg-accent">
            <span className="size-2.5 shrink-0 rounded-full bg-success" />
            <span className="flex-1">
              {tr("common.production")} <span className="ml-1 text-xs text-muted-foreground">{tr("draftBar.live")}</span>
            </span>
            <LinkExternal01 size={16} className="shrink-0 text-muted-foreground" />
          </a>
        </Group>
      )}
      {current && <SheetLabel>{tr("draftBar.currentDraft2")}</SheetLabel>}
      {current && <Group>{row(current, count)}</Group>}
      <SheetLabel>{current ? tr("draftBar.otherDrafts") : tr("common.drafts")}</SheetLabel>
      <Group>
        {others.length === 0 &&
          (emptyDraftsNote(needle, ed.drafts, ed.draftsFailed) === "failed" ? (
            <Row onClick={() => ed.loadDrafts()}>
              <span className="flex-1 text-sm text-muted-foreground">{tr("draftBar.couldNotLoadDrafts")}</span>
            </Row>
          ) : (
            <p className="px-4 py-3 text-sm text-muted-foreground">{emptyDraftsText(emptyDraftsNote(needle, ed.drafts, ed.draftsFailed))}</p>
          ))}
        {others.map((d) => row(d))}
      </Group>
      <Group>
        <Row
          onClick={() => {
            close();
            void newDraftOrToast(ed);
          }}
        >
          <Plus size={18} className="shrink-0 text-primary" />
          <span className="flex-1 text-primary">{tr("common.newDraft")}</span>
        </Row>
      </Group>
    </FocusSheetFrame>
  );
}

/** A small caption over a group (iOS). */
function SheetLabel({ children }: { children: ReactNode }) {
  return <p className="-mb-2 px-4 text-xs text-muted-foreground uppercase">{children}</p>;
}

/** A bottom sheet of focus mode: grabber, title, Done, a scrolling body. Closing it clears the open sheet. `bare`: the
 * body is the caller's (the block form), tall, and only the grabber drags, so the form's own gestures work. `tall`: the
 * body is the caller's (the site switcher) at a fixed height, so its search stays in place over the keyboard. */
export function FocusSheetFrame({ open, title, onClose, bare, tall, from = "bottom", children }: { open: boolean; title: string; onClose?(): void; bare?: boolean; tall?: boolean; from?: "top" | "bottom"; children: ReactNode }) {
  const f = useFocus();
  const close = () => (onClose ? onClose() : f.setSheet(null));
  return (
    <Drawer open={open} onOpenChange={(v) => !v && close()} handleOnly={bare} repositionInputs={false} direction={from}>
      <DrawerContent className={cn(from === "top" ? "pt-[env(safe-area-inset-top)]" : "pb-[env(safe-area-inset-bottom)]", bare || tall ? "h-[88dvh] bg-background" : "bg-muted")}>
        <DrawerHeader className="relative py-3">
          <DrawerTitle className="truncate px-14 text-center text-[17px]">{title}</DrawerTitle>
          <button type="button" onClick={close} className="absolute top-1/2 right-4 -translate-y-1/2 text-[17px] font-semibold text-primary">
            {tr("common.done")}
          </button>
        </DrawerHeader>
        {bare || tall ? children : <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-4 pt-1 pb-6">{children}</div>}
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
