// The editor on a phone: 640px or less (also a narrow panel in a chat), in both entry points. The screen is the page, or a
// screen of the editor, with one pill over it (web/editor/pill.tsx). At rest the pill says what is open, and it grows into
// a panel: the menu, the pages, a section's form, the review. Every panel shows an existing part of the editor: the drafts
// of the store, the page list and the forms of ContentView, the publish logic of PublishDialog. Wide widths do not use it.
import { tr, trn } from "@/i18n/use-t.ts";
import { Skeleton } from "@decocms/ui/components/skeleton.tsx";
import { Spinner } from "@decocms/ui/components/spinner.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { AlertTriangle, Check, ChevronDown, ChevronRight, ChevronUp, DotsHorizontal, GitBranch01, Link01, LinkExternal01, List, Menu02, Monitor01, Phone01, Plus, User01 } from "@untitledui/icons";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentType, type ReactNode, type RefObject } from "react";
import { toast } from "sonner";
import { useCopyContentLink } from "@/components/sections-editor/content-link";
import { SiteMark } from "../avatars.tsx";
import { BarSaysProvider, useSaid, type BarAction } from "./bar-says";
import { Settled } from "./ui/settled";
import { displayDrafts, draftMatches } from "./draft-names";
import { draftLine, errText, sayNotNew, useSaveErrorToast } from "./draft-bar";
import { DRAFT_SECTIONS, FOCUS_QUERY, MENU_SECTIONS } from "./focus-slots";
import { useMonitorTransport } from "./monitor";
import { authorLabel, usePeople } from "./people";
import { PhoneReview } from "./phone-review";
import { BigButton, Group, Label, PillFrame, PillPanel, Row, SearchField, Tile } from "./pill";
import { ChatKeyTile } from "./chat-key";
import { nextNav, PILL_START, trailOf, type Panel, type PillEvent, type PillNav } from "./pill-nav";
import { DraftPeople, RowPeople } from "./presence-ui";
import { editCycleRunning, lockedByLink, useEditor } from "./store";

type Icon = ComponentType<{ size?: number; className?: string; strokeWidth?: number }>;
export type FocusViewport = "desktop" | "mobile";

/** The page of the site that is open, or was open last: the way back from another screen. */
export interface PhonePage {
  name: string | null;
  /** The address the preview shows, when it is not the page's own. */
  visited: { page: string | null; path: string } | null;
  label: string;
}
/** A change that can be undone for a few seconds: the block as it was before it and after it. */
export interface PhoneNotice {
  text: string;
  /** `discard`: the block was as the live site has it, so the undo takes it out of the draft. */
  undo: { block: string; before: unknown; after: unknown; discard?: boolean };
}
/** How long the pill offers to undo. */
export const NOTICE_MS = 6_000;

interface FocusState {
  on: boolean;
  nav: PillNav;
  send(e: PillEvent): void;
  open(p: Panel): void;
  viewport: FocusViewport;
  setViewport(v: FocusViewport): void;
  page: PhonePage | null;
  /** null: the page of a link is not in the draft, so none is open. */
  setPage(p: PhonePage | null): void;
  /** The page's screen is there and draws its panels (pages, sections, forms). */
  pageHere: boolean;
  setPageHere(v: boolean): void;
  /** The address of what the page's screen has open, for "Copy link" in the menu; null: no page. */
  link: RefObject<(() => string) | null>;
  notice: PhoneNotice | null;
  notify(n: PhoneNotice | null): void;
  /** The number of changes that a running publish sends; null: none runs. At every width: one publish at a time. */
  publishing: number | null;
  /** Starts a publish of `count` changes. False: one runs already. */
  beginPublish(count: number): boolean;
  /** Ends it. `seen`: the screen that started it is still there and shows how it ended. */
  endPublish(end: PublishEnd, seen: boolean): void;
  /** How the last publish ended, for the pill's result; null: nothing to show. */
  outcome: PublishOutcome | null;
}

export interface PublishOutcome {
  kind: "done" | "failed" | "unsure";
  message: string;
  /** The release note, for another try of the same changes (`of`: the draft and its changes). */
  note: string;
  of: string;
}
/** `conflict`: the conflict dialog asks about each block. */
export type PublishEnd = PublishOutcome | { kind: "conflict" };
export const outcomeTitle = (kind: PublishOutcome["kind"]) => (kind === "done" ? tr("common.published") : kind === "unsure" ? tr("pill.publishUnsure") : tr("pill.couldNotPublish"));

const nothing = () => {};
const Ctx = createContext<FocusState>({
  on: false,
  nav: PILL_START,
  send: nothing,
  open: nothing,
  viewport: "desktop",
  setViewport: nothing,
  page: null,
  setPage: nothing,
  pageHere: false,
  setPageHere: nothing,
  link: { current: null },
  notice: null,
  notify: nothing,
  publishing: null,
  beginPublish: () => true,
  endPublish: nothing,
  outcome: null,
});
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

/** The state of focus mode for the section inside. Always rendered, so turning it on or off keeps the section's state. */
export function FocusProvider({ on, children }: { on: boolean; children: ReactNode }) {
  const [nav, setNav] = useState<PillNav>(PILL_START);
  const [viewport, setViewport] = useState<FocusViewport>("desktop");
  const [page, setPage] = useState<PhonePage | null>(null);
  const [pageHere, setPageHere] = useState(false);
  const [notice, notify] = useState<PhoneNotice | null>(null);
  const [publishing, setPublishing] = useState<number | null>(null);
  const [outcome, setOutcome] = useState<PublishOutcome | null>(null);
  const link = useRef<(() => string) | null>(null);
  const locked = useRef(false);
  const phone = useRef(on);
  phone.current = on;
  const send = useCallback((e: PillEvent) => {
    const now = locked.current;
    setNav((s) => nextNav(s, e, now));
  }, []);
  // Here and not in the panel that starts it: the panel goes away when the phone turns, and the publish goes on.
  const beginPublish = useCallback((count: number) => {
    if (locked.current) return false;
    locked.current = true;
    setPublishing(count);
    setOutcome(null);
    setNav((s) => nextNav(s, { type: "close" }));
    return true;
  }, []);
  const endPublish = useCallback((end: PublishEnd, seen: boolean) => {
    locked.current = false;
    setPublishing(null);
    if (phone.current) {
      if (end.kind !== "conflict") setOutcome(end);
      // Blocks that live changed: the dialog asks about each one, over the list to publish again from.
      return setNav((s) => nextNav(s, { type: "open", panel: end.kind === "conflict" ? "review" : "result" }));
    }
    if (seen || end.kind === "conflict") return;
    (end.kind === "done" ? toast.success : end.kind === "unsure" ? toast.warning : toast.error)(outcomeTitle(end.kind), { description: end.message, duration: 15_000 });
  }, []);
  const open = useCallback((panel: Panel) => send({ type: "open", panel }), [send]);
  const value = useMemo(
    () => ({ on, nav: on ? nav : PILL_START, send, open, viewport, setViewport, page, setPage, pageHere, setPageHere, link, notice, notify, publishing, beginPublish, endPublish, outcome }),
    [on, nav, send, open, viewport, page, pageHere, notice, publishing, beginPublish, endPublish, outcome],
  );
  return (
    <Ctx.Provider value={value}>
      <BarSaysProvider>{children}</BarSaysProvider>
    </Ctx.Provider>
  );
}

/** A list of Content as the person left it. `V`: its view, which only Content reads. */
export interface ListPlace<V = unknown> {
  view: V;
  atTypes: boolean;
  query: string;
  scroll: number;
}
/** Opens a page of the site on the screen "Page", with its sections in the drawer. `place`: the list it was opened from,
 * kept until the person goes to a third screen. Null: not on a phone. */
const OpenPage = createContext<{ open(p: PhonePage, from: ListPlace): void; place: RefObject<ListPlace | null> } | null>(null);
export const useOpenPage = () => useContext(OpenPage);

type Sections = ReadonlyArray<{ id: string; label: string; icon: Icon }>;
/** On a phone the screen of the site's pages is "Page": the pill shows one page at a time. */
const labelOf = (sections: Sections, id: string) => (id === "editor" ? tr("common.page") : id === "monitoring" ? tr("pill.monitor") : (sections.find((s) => s.id === id)?.label ?? id));

export interface PhoneSite {
  title: string;
  org?: string;
  icon?: string | null;
}

/** The section's frame. On a phone: the screen and the pill with its panels. Off, only the section. */
export function FocusFrame({
  sections,
  section,
  onSection,
  site,
  sites,
  account,
  children,
}: {
  sections: Sections;
  section: string;
  onSection(id: string): void;
  /** What the menu says is open. */
  site: PhoneSite;
  /** The list of organizations and sites; not given: the host picks the site (deco Studio). `close` closes the pill. */
  sites?: (close: () => void) => ReactNode;
  /** The person's settings; not given: they are the host's. */
  account?: ReactNode;
  children: ReactNode;
}) {
  const f = useFocus();
  const { nav, send } = f;
  const was = useRef(section);
  /** The next screen opens with the sections of its page. */
  const withSections = useRef(false);
  const place = useRef<ListPlace | null>(null);
  useEffect(() => {
    if (was.current !== section) {
      send({ type: "screen" });
      if (section === "editor" && withSections.current) send({ type: "open", panel: "edit" });
    }
    withSections.current = false;
    if (section !== "editor" && section !== "content") place.current = null;
    was.current = section;
  }, [section, send]);
  const go = (id: string) => {
    send({ type: "screen" });
    if (id !== section) onSection(id);
  };
  const openPage = (p: PhonePage, from: ListPlace) => {
    place.current = from;
    f.setPage(p);
    withSections.current = true;
    go("editor");
  };
  const panels = f.on && (
    <PhonePanels sections={sections} section={section} go={go} site={site} sites={sites} account={account} />
  );
  const { save } = useEditor();
  useSaveErrorToast(!f.on);
  const failed = save.kind === "error" ? save : null;
  const problem = useMemo(() => failed && <SaveProblem message={failed.message} conflict={!!failed.conflict} />, [failed?.message, failed?.conflict]); // eslint-disable-line react-hooks/exhaustive-deps
  const name = section === "editor" ? (f.page?.label ?? site.title) : labelOf(sections, section);
  return (
    <PillFrame
      on={f.on}
      nav={nav}
      send={send}
      locked={f.publishing !== null}
      screen={section}
      over={section === "editor"}
      bar={<Bar section={section} name={name} site={site.title} onPage={() => go("editor")} />}
      chip={
        <button type="button" onClick={() => send({ type: "grow" })} aria-label={tr("pill.showBar", { name })} className="flex h-11 w-full items-center justify-center gap-1.5 px-4 text-[15px] font-semibold focus-ring">
          <ChevronUp size={18} className="shrink-0" />
          <span className="truncate">{name}</span>
        </button>
      }
      problem={problem}
      panels={panels}
    >
      <OpenPage.Provider value={f.on ? { open: openPage, place } : null}>{children}</OpenPage.Provider>
    </PillFrame>
  );
}

/** FocusFrame while the site opens (its access is read first): the same pill, with nothing to tap yet. */
export function FocusFrameSkeleton({ section, children }: { section: string; children: ReactNode }) {
  const f = useFocus();
  return (
    <PillFrame on={f.on} nav={PILL_START} send={nothing} locked over={section === "editor"} chip={null} panels={null} bar={<BarSkeleton editor={section === "editor"} />}>
      <div className="flex min-h-0 flex-1 flex-col" aria-busy>
        {children}
      </div>
    </PillFrame>
  );
}

const BAR = "grid h-15 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-1 px-2 max-[359px]:px-1.5";
const MIDDLE = "flex h-12 w-full min-w-0 flex-col items-center justify-center rounded-2xl";

function SideButton({ icon: Icon, label, rest, onClick, disabled }: { icon: Icon; label: string; rest?: string; onClick?(): void; disabled?: boolean }) {
  return (
    <button
      type="button"
      data-rest={rest}
      onClick={onClick}
      disabled={disabled}
      aria-haspopup="dialog"
      className="flex h-12 w-16 flex-col items-center justify-center gap-0.5 rounded-3xl text-[11px] leading-[14px] font-semibold active:bg-foreground/6 focus-ring max-[359px]:w-14"
    >
      <Icon size={22} />
      {label}
    </button>
  );
}

function MainButton({ children, onClick, disabled, name }: { children: ReactNode; onClick?(): void; disabled?: boolean; name?: string }) {
  return (
    <button
      type="button"
      data-rest="right"
      onClick={onClick}
      disabled={disabled}
      aria-label={name}
      className="flex h-11 min-w-19 items-center justify-center gap-1.5 rounded-full bg-foreground px-4 text-base font-semibold whitespace-nowrap text-background transition-opacity active:opacity-80 disabled:opacity-35 focus-ring max-[359px]:min-w-17 max-[359px]:px-3 max-[359px]:text-[15px]"
    >
      {children}
    </button>
  );
}

/** The main action of the open screen. */
const ActionButton = ({ action: { icon: Icon, label, name, busy, disabled, onClick } }: { action: BarAction }) => (
  <MainButton name={name} disabled={disabled || busy} onClick={onClick}>
    {busy ? <Spinner className="size-4 motion-reduce:animate-none" /> : Icon && <Icon size={18} className="shrink-0" />}
    {label}
  </MainButton>
);

function BarSkeleton({ editor }: { editor: boolean }) {
  const action = useSaid()?.action;
  return (
    <div className={BAR} aria-busy>
      <SideButton icon={Menu02} label={tr("pill.menu")} disabled />
      <div className={cn(MIDDLE, "gap-2")}>
        <Skeleton className="h-3.5 w-21" />
        <Skeleton className="h-2.5 w-28 max-w-full" />
      </div>
      {action ? <ActionButton action={{ ...action, disabled: true }} /> : <MainButton disabled>{editor ? tr("common.edit") : tr("common.page")}</MainButton>}
    </div>
  );
}

/** The changes of the open draft: its number, and what to say about the draft in a line. */
function useDraftState() {
  const ed = useEditor();
  const count = ed.changes ? Object.keys(ed.changes).length : 0;
  const saving = editCycleRunning(ed.save, ed.previewCycle);
  const loading = ed.draftStatus === "loading" || ed.draftStatus === "creating" || (!!ed.draft && !ed.changes);
  const line =
    ed.save.kind === "error"
      ? tr("draftBar.notSaved")
      : saving
        ? tr("common.saving")
        : !ed.canWrite
          ? tr("draftBar.viewOnly")
          : count
            ? trn("pill.changes", count)
            : ed.draft && !loading
              ? tr("publishDialog.everythingIsPublished")
              : null;
  return { ed, count, saving, loading, line };
}

/** The bar, with a right button that waits a moment after it becomes another one: "Page" takes the place of "Save". */
function Bar(props: Parameters<typeof BarNow>[0]) {
  const f = useFocus();
  const { action } = useSaid() ?? {};
  const right = f.publishing !== null ? "" : f.notice && !f.nav.panel ? "undo" : f.nav.editing ? "done" : props.section === "editor" ? "edit" : action ? `${props.section}:${action.name ?? action.label}` : "page";
  return (
    <Settled at={right} mounts={false} only="[data-rest=right]">
      <BarNow {...props} />
    </Settled>
  );
}

/** The pill at rest. Left: where to go. Middle: what is open. Right: the main action of the screen, or the page (edit it, or
 * go back to it). */
function BarNow({ section, name, site, onPage }: { section: string; name: string; site: string; onPage(): void }) {
  const f = useFocus();
  const { ed, saving, loading, line } = useDraftState();
  const { nav, send } = f;
  const says = useSaid();
  // The settings of the site are not the draft's: "View only" is not theirs.
  const ofDraft = DRAFT_SECTIONS.has(section) && !(section === "settings" && lockedByLink(ed));
  if (f.publishing !== null)
    return (
      <div className={cn(BAR, "grid-cols-[44px_minmax(0,1fr)_44px]")} role="status">
        <Spinner className="mx-auto size-5 motion-reduce:animate-none" />
        <Middle title={tr("publishDialog.publishing")} line={trn("pill.changes", f.publishing)} />
      </div>
    );
  if (f.notice && !nav.panel) return <Notice bar />;
  if (nav.editing)
    return (
      <div className={BAR}>
        <SideButton icon={List} label={tr("common.sections")} rest="left" onClick={() => f.open("edit")} />
        <Middle title={tr("pill.tapASection")} line={ed.save.kind === "error" || saving ? line : ed.canWrite ? tr("pill.savedAsYouGo") : tr("draftBar.viewOnly")} />
        <MainButton onClick={() => send({ type: "done" })}>{tr("common.done")}</MainButton>
      </div>
    );
  const menu = <SideButton icon={Menu02} label={tr("pill.menu")} rest="left" onClick={() => f.open("menu")} />;
  if (section !== "editor")
    return (
      <div className={BAR}>
        {menu}
        {/* A save that failed is more urgent than what the screen says. */}
        <Middle title={says?.title || name} line={(ed.save.kind !== "error" && says?.line) || (ofDraft ? (line ?? site) : site)} />
        {says?.action ? <ActionButton action={says.action} /> : <MainButton onClick={onPage}>{tr("common.page")}</MainButton>}
      </div>
    );
  return (
    <div className={BAR}>
      {menu}
      {f.pageHere ? (
        <Middle title={name} line={[f.viewport === "mobile" && tr("common.mobile"), line].filter(Boolean).join(" · ")} onClick={() => f.open("pages")} aria={tr("pill.pageChangePage", { name })} />
      ) : loading || !ed.index ? (
        <div className={cn(MIDDLE, "gap-2")} aria-busy>
          <Skeleton className="h-3.5 w-21" />
          <Skeleton className="h-2.5 w-28 max-w-full" />
        </div>
      ) : (
        <Middle title={site} line={line} />
      )}
      <MainButton disabled={!f.pageHere || !f.page} onClick={() => send({ type: "edit" })}>
        {tr("common.edit")}
      </MainButton>
    </div>
  );
}

function Middle({ title, line, onClick, aria }: { title: string; line?: string | null; onClick?(): void; aria?: string }) {
  const inside = (
    <>
      <span className="flex max-w-full items-center gap-0.5 text-[17px] leading-[22px] font-semibold max-[359px]:text-[15px]">
        <span className="truncate">{title}</span>
        {onClick && <ChevronDown size={15} className="shrink-0 text-muted-foreground" />}
      </span>
      {line && <span className="max-w-full truncate text-[13px] leading-[17px] text-foreground/75 max-[359px]:text-xs">{line}</span>}
    </>
  );
  return onClick ? (
    <button type="button" data-rest="middle" onClick={onClick} aria-label={line ? `${aria}. ${line}` : aria} aria-haspopup="dialog" className={cn(MIDDLE, "active:bg-foreground/6 focus-ring")}>
      {inside}
    </button>
  ) : (
    <div className={MIDDLE}>{inside}</div>
  );
}

/** A change that was not saved, and what to do: over the bar, or under the header of the open panel. It stays until the
 * change is saved. Not a toast: on a phone it would cover the buttons of a tall panel. */
function SaveProblem({ message, conflict }: { message: string; conflict: boolean }) {
  const { retrySave, reloadDraft } = useEditor();
  const run = () => void (conflict ? reloadDraft : retrySave)().catch((e) => toast.error(tr(conflict ? "draftBar.couldNotReloadTheDraft" : "draftBar.couldNotSave"), { description: errText(e) }));
  return (
    <div role="alert" data-save-problem className="pill-scale flex min-h-13 items-center gap-2.5 rounded-[18px] bg-foreground py-1 pr-1 pl-4 text-background">
      <AlertTriangle size={20} className="shrink-0" />
      <span className="flex min-w-0 flex-1 flex-col py-1">
        <b className="text-[15px] leading-5 font-semibold">{tr(conflict ? "draftBar.conflict" : "draftBar.notSaved")}</b>
        <span className="line-clamp-2 text-[13px] leading-[17px] opacity-80">{message}</span>
      </span>
      <button type="button" onClick={run} className="h-11 shrink-0 rounded-xl px-3 text-[15px] font-semibold active:opacity-70 focus-ring">
        {tr(conflict ? "draftBar.reload" : "pill.retry")}
      </button>
    </div>
  );
}

/** "Hero removed · Undo", for a few seconds: in the bar, or at the foot of the sections. It goes away when the block
 * changes again: an undo would take that change back too. */
export function Notice({ bar }: { bar?: boolean }) {
  const f = useFocus();
  const ed = useEditor();
  const { notice, notify } = f;
  if (!notice) return null;
  const undo = () => {
    notify(null);
    const { block, before, after, discard } = notice.undo;
    if (JSON.stringify(ed.blocks[block]?.body) !== JSON.stringify(after)) return;
    if (discard) void ed.discardChanges([block]).catch((e) => toast.error(tr("pill.couldNotUndo"), { description: errText(e) }));
    else ed.edit(block, before);
  };
  return bar ? (
    <div className={cn(BAR, "grid-cols-[minmax(0,1fr)_auto] pl-6")} role="status">
      <span className="truncate text-base font-semibold">{notice.text}</span>
      <MainButton onClick={undo}>{tr("content.undo")}</MainButton>
    </div>
  ) : (
    <div role="status" className="mt-2 flex items-center rounded-[14px] bg-foreground py-0.5 pr-1 pl-4 text-[15px] text-background">
      <span className="min-w-0 flex-1 truncate">{notice.text}</span>
      <button type="button" onClick={undo} className="h-11 shrink-0 rounded-xl px-3 font-semibold focus-ring">
        {tr("content.undo")}
      </button>
    </div>
  );
}

/** Ends the notice: after its time, or when its block is not as the change left it. */
function useNoticeEnd() {
  const { notice, notify } = useFocus();
  const { blocks } = useEditor();
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => notify(null), NOTICE_MS);
    return () => clearTimeout(t);
  }, [notice, notify]);
  const body = notice ? blocks[notice.undo.block]?.body : undefined;
  useEffect(() => {
    if (notice && body !== notice.undo.after && JSON.stringify(body) !== JSON.stringify(notice.undo.after)) notify(null);
  }, [notice, body, notify]);
}

function PhonePanels({ sections, section, go, site, sites, account }: { sections: Sections; section: string; go(id: string): void; site: PhoneSite; sites?: (close: () => void) => ReactNode; account?: ReactNode }) {
  const f = useFocus();
  const { nav, send } = f;
  const p = { nav, send };
  const copyLink = useCopyContentLink();
  const menu = { label: tr("pill.menu"), go: () => send({ type: "back" }) };
  useNoticeEnd();
  const inMenu = MENU_SECTIONS.flatMap((id) => sections.find((s) => s.id === id) ?? []);
  const more = sections.filter((s) => !MENU_SECTIONS.includes(s.id));
  const reviewing = trailOf(nav.panel).includes("review") || nav.panel === "result" || f.publishing !== null;
  return (
    <>
      <PillPanel id="menu" {...p} title={tr("pill.menu")} end={null}>
        <div className="flex min-h-12 items-center gap-3 pt-1">
          <SiteMark icon={site.icon} title={site.title} size="base" />
          <span className="flex min-w-0 flex-1 flex-col">
            <b className="truncate text-[17px] leading-[22px] font-semibold">{site.title}</b>
            {site.org && <span className="truncate text-[13px] leading-[17px] text-muted-foreground">{site.org}</span>}
          </span>
          {DRAFT_SECTIONS.has(section) && <DraftPeople phone />}
          {sites && (
            <button type="button" onClick={() => f.open("sites")} aria-label={tr("pill.switchSite")} className="-mr-2 h-11 shrink-0 rounded-xl px-3 text-base font-semibold active:bg-foreground/6 focus-ring">
              {tr("pill.switch")}
            </button>
          )}
        </div>
        <div className="my-3 flex gap-2">
          <Tile icon={GitBranch01} label={tr("common.drafts")} onClick={() => f.open("drafts")} />
          {section === "editor" && f.pageHere && (
            <Tile
              icon={f.viewport === "mobile" ? Monitor01 : Phone01}
              label={f.viewport === "mobile" ? tr("pill.seeDesktop") : tr("pill.seeMobile")}
              onClick={() => {
                f.setViewport(f.viewport === "mobile" ? "desktop" : "mobile");
                send({ type: "close" });
              }}
            />
          )}
          {section === "editor" && f.link.current && (
            <Tile
              icon={Link01}
              label={tr("contentLink.copyLink")}
              onClick={() => {
                const url = f.link.current?.();
                if (url) copyLink(url);
                send({ type: "close" });
              }}
            />
          )}
          {DRAFT_SECTIONS.has(section) && <ChatKeyTile onDone={() => send({ type: "close" })} />}
          {account && <Tile icon={User01} label={tr("standalone.account")} onClick={() => f.open("account")} />}
        </div>
        <ReviewButton onClick={() => f.open("review")} />
        <nav aria-label={tr("pill.screens")} className="mt-3.5 flex border-t border-foreground/10 pt-2">
          {inMenu.map((s) => (
            <NavItem key={s.id} icon={s.icon} label={labelOf(sections, s.id)} on={s.id === section} onClick={() => go(s.id)} />
          ))}
          {more.length > 0 && <NavItem icon={DotsHorizontal} label={tr("pill.more")} on={more.some((s) => s.id === section)} onClick={() => f.open("more")} />}
        </nav>
      </PillPanel>
      <PillPanel id="more" {...p} title={tr("pill.more")} back={menu}>
        <Group>
          {more.map((s) => (
            <Row key={s.id} onClick={() => go(s.id)} selected={s.id === section} lead={<s.icon size={22} className="shrink-0" />} end={s.id !== section && <ChevronRight size={18} className="shrink-0 text-muted-foreground" />}>
              {s.label}
            </Row>
          ))}
        </Group>
      </PillPanel>
      <DraftsPanel back={menu} />
      {sites && (
        <PillPanel id="sites" {...p} title={tr("pill.switchSite")} back={menu} size="tall" bare>
          {sites(() => send({ type: "close" }))}
        </PillPanel>
      )}
      {account && (
        <PillPanel id="account" {...p} title={tr("standalone.account")} back={menu}>
          {account}
        </PillPanel>
      )}
      {reviewing && <PhoneReview onReleases={() => go("releases")} />}
    </>
  );
}

function NavItem({ icon: Icon, label, on, onClick }: { icon: Icon; label: string; on: boolean; onClick(): void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={on ? "page" : undefined}
      className={cn("flex h-13 min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-[14px] text-[11px] leading-[14px] active:bg-foreground/6 focus-ring max-[359px]:text-[10px]", on ? "font-bold" : "font-medium text-foreground/70")}
    >
      <Icon size={24} strokeWidth={on ? 2.4 : 1.8} />
      <span className="max-w-full truncate">{label}</span>
    </button>
  );
}

/** The menu's one black button. Nothing to publish: it says so, and there is nothing to tap. */
function ReviewButton({ onClick }: { onClick(): void }) {
  const { ed, count, saving, loading } = useDraftState();
  const draft = useCurrentDraft();
  if (!ed.canWrite) return <Quiet>{tr("draftBar.viewOnly")}</Quiet>;
  if (count)
    return (
      <BigButton onClick={onClick} className="justify-between text-left">
        <span className="flex min-w-0 flex-col">
          {tr("focus.reviewAndPublish")}
          {draft && <span className="truncate text-[13px] leading-[17px] font-normal opacity-80">{tr("focus.draft2", { label: draft.label })}</span>}
        </span>
        <span className="shrink-0 font-normal tabular-nums opacity-80">{count}</span>
      </BigButton>
    );
  if (ed.save.kind === "error")
    return (
      <Quiet>
        <AlertTriangle size={20} className="shrink-0" /> {tr("draftBar.notSaved")}
      </Quiet>
    );
  if (saving) return <Quiet>{tr("common.saving")}</Quiet>;
  if (loading) return <Skeleton className="h-13.5 w-full rounded-[18px]" />;
  if (!ed.draft) return null;
  return (
    <Quiet>
      <Check size={20} className="shrink-0" /> {tr("publishDialog.everythingIsPublished")}
    </Quiet>
  );
}
const Quiet = ({ children }: { children: ReactNode }) => <p className="flex min-h-13.5 items-center justify-center gap-2 rounded-[18px] bg-foreground/6 px-4 text-[17px] font-medium">{children}</p>;

/** The current draft, as it shows. */
export function useCurrentDraft() {
  const ed = useEditor();
  const shown = useMemo(() => displayDrafts(ed.drafts ?? (ed.draft ? [ed.draft] : []), ed.labels), [ed.drafts, ed.draft, ed.labels]);
  return ed.draft ? shown.get(ed.draft.name) : undefined;
}

/** The current draft and the others, with New draft: the drafts menu of DraftBar. */
function DraftsPanel({ back }: { back: { label: string; go(): void } }) {
  const { nav, send } = useFocus();
  const ed = useEditor();
  const [q, setQ] = useState("");
  const open = nav.panel === "drafts";
  useEffect(() => {
    if (!open) setQ("");
  }, [open]);
  // Who made each draft: the org's members, read only while the panel is open.
  const monitor = useMonitorTransport();
  const people = usePeople(open ? monitor : null);
  const list = ed.drafts ?? [];
  const all = ed.draft && !list.some((d) => d.name === ed.draft!.name) ? [...list, ed.draft] : list;
  const shown = useMemo(() => displayDrafts(all, ed.labels), [all, ed.labels]);
  const needle = q.trim();
  const match = (d: (typeof all)[number]) => draftMatches(needle, shown.get(d.name)?.label, d.name, authorLabel(d.createdBy, people));
  const current = ed.draft && match(ed.draft) ? all.find((d) => d.name === ed.draft!.name) : undefined;
  const others = all.filter((d) => d.name !== ed.draft?.name && match(d)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const count = ed.changes ? Object.keys(ed.changes).length : 0;
  const live = ed.draft?.previewUrl ? `${new URL(ed.draft.previewUrl).origin}/?__draft=off` : null;
  const row = (d: (typeof all)[number], chip?: number) => {
    const s = shown.get(d.name);
    return (
      <Row
        key={d.name}
        selected={d.name === ed.draft?.name}
        onClick={() => {
          if (d.name !== ed.draft?.name) ed.selectDraft(d.name);
          send({ type: "close" });
        }}
        lead={<span className={cn("size-2.5 shrink-0 rounded-full", s?.dot)} />}
        // The desktop menu's line: who made it · how · when · preview host.
        sub={draftLine(d, people)}
        end={
          <>
            <RowPeople draft={d.name} />
            {!!chip && <span className="shrink-0 rounded-full bg-muted px-2 text-[13px] text-muted-foreground tabular-nums">{chip}</span>}
          </>
        }
      >
        {s?.label ?? d.name}
      </Row>
    );
  };
  return (
    <PillPanel
      id="drafts"
      nav={nav}
      send={send}
      title={tr("common.drafts")}
      back={back}
      footer={
        ed.canWrite && (
          <BigButton
            quiet
            onClick={() => {
              send({ type: "close" });
              void ed.newDraft().catch(sayNotNew);
            }}
          >
            <Plus size={20} /> {tr("common.newDraft")}
          </BigButton>
        )
      }
    >
      {all.length > 8 && <SearchField value={q} onChange={setQ} placeholder={tr("common.searchDrafts")} />}
      {current && <Group>{row(current, count)}</Group>}
      {(others.length > 0 || !current) && <Label>{current ? tr("draftBar.otherDrafts") : tr("common.drafts")}</Label>}
      {others.length > 0 ? <Group>{others.map((d) => row(d))}</Group> : !current && <p className="px-1 text-[15px] text-muted-foreground">{needle ? tr("common.noneMatch") : tr("draftBar.noneYet")}</p>}
      {live && !needle && (
        <Group>
          <Row href={live} lead={<span className="size-2.5 shrink-0 rounded-full bg-success" />} sub={tr("draftBar.live")} end={<LinkExternal01 size={18} className="shrink-0 text-muted-foreground" />}>
            {tr("common.production")}
          </Row>
        </Group>
      )}
    </PillPanel>
  );
}
