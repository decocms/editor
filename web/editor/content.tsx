// Editor and Content: pages (and, in Content, saved blocks) on the left, the selected block's sections and form in the middle, and in the Editor the draft preview
// on the right. Every edit autosaves into the current draft (see store.tsx).
import { tr } from "@/i18n/use-t.ts";
import { useLocale } from "../i18n/locale-store";
import { DOCS, Empty, EmptyWithPrompt, NoSchema, useOpenLink } from "./empty";
import { resolveSectionCandidates } from "@/components/sandbox/preview/section-candidates";
import { StudioChannelHost } from "@/components/sandbox/preview/studio-channel-host";
import { studioModulesOrigin } from "../studio-modules-origin";
import type { WireframeSectionKind } from "@/studio-modules/messages";
import { parseSections } from "@/components/sections-editor/parse-sections";
import { sectionDisplayLabel } from "@/components/sections-editor/section-title";
import { resolveSchema, type LiveMeta } from "@/components/sections-editor/resolve-schema";
import { Button } from "@decocms/ui/components/button.tsx";
import { Input } from "@decocms/ui/components/input.tsx";
import { Skeleton } from "@decocms/ui/components/skeleton.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { ChevronLeft, ChevronRight, Code01, Plus, EyeOff, Settings01, File06, Globe01, LayoutAlt01, Laptop01, Link01, LinkExternal01, List, Monitor01, Phone01, RefreshCw01, SearchMd, XClose } from "@untitledui/icons";
import { LinkPlaceProvider, LinkScopeProvider, PendingFieldProvider, SavedBlockScope, useContentLink, type LinkPlace } from "./content-link";
import { useArrival } from "./address";
import { PageNotHere, useSayLost, type LostPlace } from "./linked-draft";
import { findSection, sectionRef, type Place } from "./place";
import { useCopyContentLink } from "@/components/sections-editor/content-link";
import { DraftBar, DraftBarSkeleton, DraftFailed, ViewOnlyNoDraft, ViewOnlyNotice } from "./draft-bar";
import { JsonPanel } from "./json-panel";
import { applyPaneMode, paneModeOf, type PaneMode } from "./pane-mode";
import { HeaderSlotProvider, HeaderSlotPortal, HeaderSlotTarget } from "@/components/sections-editor/header-slot";
import type { ParsedSection } from "@/components/sections-editor/parse-sections";
import { appendPageVariantSections } from "@/components/sections-editor/page-variants";
import { canAddSectionVariant, flattenMultivariateSection, pickVariantToKeepIndex } from "@/components/sections-editor/section-variants";
import { readVariantValue } from "@/components/sections-editor/variant-shape";
import { AddVariantPill, PILL_ICON_OUTLINE, SeoPill, VariantManager, VariantPill } from "./variant-pill";
import {
  forcedVariantsBeforeBody,
  forcedVariantsOf,
  pageMultivariate,
  pageSectionsAt,
  pageVariantKey,
  sectionListLabel,
  sectionMultivariate,
  sectionVariantKey,
  selectedPageVariant,
  selectedSectionVariant,
  variantEntries,
  withForcedVariants,
  withPageSectionsAt,
  withSectionMultivariate,
  type ForcedVariant,
  type VariantSel,
} from "./variants";

const NO_VARIANTS: readonly ForcedVariant[] = [];

/** Monaco is served by the standalone app; the MCP app's sandboxed frame (no http origin) gets a text area. */
export const MONACO_PATH = typeof location !== "undefined" && location.origin.startsWith("http") ? "/monaco/vs" : null;
import { AddSectionModal } from "@/components/sections-editor/add-section-modal";
import { MakeReusableModal } from "@/components/sections-editor/make-reusable-modal";
import { cloneSection, suggestBlockId, validateBlockId } from "@/components/sections-editor/page-sections";
import { newSectionIndex } from "@/components/sections-editor/parse-sections";
import { bySection, usePlace, useRoom } from "./presence";
import { SamePageNote, SectionPeople } from "./presence-ui";
import { StaleNotice } from "./stale-notice";
import { versionNow } from "./stale";
import { AddSectionButton, SectionList, type RawSection } from "@/components/sections-editor/section-list";
import { PageHeaderInputs } from "@/components/sections-editor/sections-editor-panels";
import { appendSectionVariant, hideSection, showSection } from "@/components/sections-editor/section-variants";
import { savedBlockKey, unwrapSection } from "@/components/sections-editor/unwrap-section";
import { ScrollArea } from "@decocms/ui/components/scroll-area.tsx";
import { editorRowClassName } from "@/components/sections-editor/editor-list-row";
import { Tabs, TabsList, TabsTrigger } from "@decocms/ui/components/tabs.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@decocms/ui/components/tooltip.tsx";
import { arrayMove } from "@dnd-kit/sortable";
import { toast } from "sonner";
import { createContext, Fragment, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { DeletePageDialog, PageMenu, type PageToDelete } from "./delete-page";
import { effectiveSeoTitle, globalSeoBlock, inheritedSeo } from "./inherited-seo";
import { CreatePageDialog, PagePicker, emptyPageBody, newPageKey, newPagePathError, type PickerPage } from "./page-picker";
import { blockLabel, pagesOf } from "./cms";
import { useDecofile } from "./decofile";
import { contentChangeTracker, EDITOR_BACKEND, previewLoadTracker, previewMount, previewPageProps, PREVIEW_READY_GRACE_MS, previewRenderPageProps, previewPickOpens, previewRenderTracker, reportSectionOpen, swapEndProps, swapStageProps, type EditorFlowProps, type PreviewFinalStep, type PreviewLoadOpts } from "./perf";
import { CHANNEL_MESSAGE } from "@/studio-modules/channel";
import { followItem } from "./conflict";
import { useGrowingRows } from "./growing-rows";
import { useListBlocks } from "./list-blocks";
import { FormPanel, useHeldBlock, type HeldBlock } from "./form-panel";
import { previewEditOf, sectionFormOf, withSectionAt } from "./section-form";
import { usePreviewEdit, type PreviewEditState } from "./preview-edit";
import type { EditFrame } from "./preview-edit-protocol";
import { BlockForm, FormCrumbs } from "./schema-form";
import { crumbLabel, type Crumb } from "@/components/sections-editor/schema-form-breadcrumb";
import { editCycleRunning, type SaveState, useEditor } from "./store";
import { isTemplatePath, pageAt, sitePathOf } from "./preview-link";
import { NoPreviewUrl } from "./settings-link";
import { SETTLE_MS } from "./ui/settled";
import { Notice, useFocus } from "./focus";
import { BigButton, Group, Label, PillOver, PillPanel, REST_HEIGHT, Row, SearchField as PillSearch, usePill } from "./pill";
import { usePaneHome } from "./pane-home";
import { PhoneSectionList } from "./phone-sections";
import { findPages, Marked } from "./page-search";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/** What the pill at rest covers of the page, with some air: the page can scroll that much more. */
const PILL_FOOT = REST_HEIGHT + 32;

/** With more pages than this, the phone's page list has a search and groups. */
const SEARCH_PAGES_FROM = 8;

interface PhonePages {
  key: string;
  title: string | null;
  pages: PickerPage[];
  words: readonly string[];
  /** The address that these pages open at. */
  address?: string;
}

/** The phone's page list. Long: the open page, the pages changed in the draft, the others. With a search: what it finds,
 * a pasted link's page first. */
function phonePages(all: PickerPage[], query: string, open: string | null, long: boolean): PhonePages[] {
  const none: string[] = [];
  if (long && query) {
    const { address, at, rest, words } = findPages(all, query);
    return [
      { key: "at", title: address && tr("pathParams.pagesFor", { address }), pages: at, words, address: address ?? undefined },
      { key: "found", title: at.length ? tr("content.otherPages", { count: rest.length }) : tr("content.pagesFound", { count: rest.length }), pages: rest, words },
    ];
  }
  if (!long) return [{ key: "all", title: null, pages: all, words: none }];
  const now = all.filter((p) => p.name === open);
  const others = all.filter((p) => p.name !== open);
  const rest = others.filter((p) => !p.changed);
  return [
    { key: "open", title: tr("content.pageOpenNow"), pages: now, words: none },
    { key: "changed", title: tr("content.changedPages"), pages: others.filter((p) => p.changed), words: none },
    { key: "rest", title: rest.length < all.length ? tr("content.otherPages", { count: rest.length }) : null, pages: rest, words: none },
  ];
}

/** `editor`: pages, their sections and form, and the draft preview (Studio's page editor). `content`: every page and saved
 * block as forms only, with no preview (bulk content). */
export function ContentView({ mode = "content" }: { mode?: "editor" | "content" }) {
  const ed = useEditor();
  const openLink = useOpenLink();
  // The page the person picked; until then, the home page (derived, not set in an effect, so the first render with the
  // index already shows it instead of "Pick a page").
  const pages = useMemo(() => (ed.index ? pagesOf(ed.index, ed.meta) : []), [ed.index, ed.meta]);
  // Focus mode (a phone, a narrow panel): the page under the pill, and the page list and the form in its panels.
  const focus = useFocus();
  const pill = usePill();
  const focused = focus.on && mode === "editor";
  // The way back from another screen: the page that was open, if it is still there.
  const [kept] = useState(() => {
    const p = focused ? focus.page : null;
    return p && (p.name === null || pages.some((x) => x.name === p.name)) ? p : null;
  });
  const [chosen, setSelected] = useState<string | null>(kept?.name ?? null);
  // The address the preview shows after a link: its page (a real product for `/:slug/p`, or a search's query), or no page
  // (`page: null`) for an address the store answers by itself, without one in the CMS.
  const [visited, setVisited] = useState<{ page: string | null; path: string } | null>(kept?.visited ?? null);
  const offCms = visited?.page === null ? visited.path : null;
  /** A link's page that is not in this draft: no page is open, and never the home page in its place. */
  const [lost, setLost] = useState(false);
  const selected = offCms || lost ? null : chosen ?? (pages.find((p) => p.path === "/") ?? pages[0])?.name ?? null;
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<"pages" | "blocks">("pages");
  const [screen, setScreen] = useState<Screen>({ kind: "list" });
  const [trail, setTrail] = useState<Trail>({ label: null, global: false, fields: false, key: null });
  const [wideViewport, setViewport] = useState<Viewport>("desktop");
  const viewport = focused ? focus.viewport : wideViewport;
  const [pageQuery, setPageQuery] = useState("");
  const [nonce, setNonce] = useState(0);
  const [json, setJson] = useState(false);
  const [openedAt] = useState(() => performance.now());
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<PageToDelete | null>(null);
  const [dock, setDock] = useState(true);
  // The variant the panel edits and the preview shows, per page (`variantKey`); missing is the first.
  const [variantSel, setVariantSel] = useState<VariantSel>({});
  const setVariant = (key: string, index: number) => setVariantSel((s) => (s[key] === index ? s : { ...s, [key]: index }));
  // The open form's drill-down (array items, objects), shown in the pane header as the one breadcrumb.
  const [crumbs, setCrumbs] = useState<Crumb[]>([]);
  useEffect(() => setCrumbs([]), [selected, screen]);
  const formCrumbs = useMemo(() => ({ crumbs, setCrumbs }), [crumbs]);
  // The open page's sections for the preview's wireframe (Studio's channel): each one's label (a global section's name),
  // kind (its outline color) and the manifest keys it may render, aligned with the page's DOM.
  const blockNames = useMemo(() => Object.keys(ed.index?.entries ?? {}), [ed.index]);
  const decofile = useDecofile(blockNames, selected, false);
  const pageBody = selected ? ed.blocks[selected]?.body : undefined;
  const pageVariant = selected && isObj(pageBody) ? selectedPageVariant(variantSel, selected, pageBody.sections) : 0;
  const active = useMemo<{ wire: WireSections; raw: RawSection[]; parsed: ParsedSection[]; names: string[] } | null>(() => {
    const raw = isObj(pageBody) ? pageSectionsAt(pageBody.sections, pageVariant) : null;
    if (!raw || !ed.index) return null;
    const parsed = parseSections(raw, decofile, true, ed.meta);
    const wire: WireSections = {
      labels: parsed.map((p) => (p.isSavedBlock ? p.label : "")),
      kinds: parsed.map((p): WireframeSectionKind => (p.isSavedBlock ? "global" : p.isMultivariate ? "variant" : "normal")),
      keys: raw.map((r) => resolveSectionCandidates(r as Obj, decofile, true)),
    };
    // The names of the section list, for the outlines on a phone.
    const names = parsed.map((p, i) => sectionDisplayLabel({ ...p, label: sectionListLabel(p, raw[i]!) }, raw[i], ed.meta));
    return { wire, raw, parsed, names };
  }, [pageBody, pageVariant, !ed.index, decofile, ed.meta]);
  const { on: addressed, arrival, setArrival, settle, cancel, say } = useArrival();
  const sayLost = useSayLost();
  const linkNow = useRef<Pick<LinkPlace, "open" | "section">>(null!);
  const linkPlace = useMemo<LinkPlace>(() => ({ tab: "editor", open: () => linkNow.current.open(), section: (i) => linkNow.current.section(i) }), []);
  const linkOf = useContentLink(linkPlace);
  const copyLink = useCopyContentLink();
  /** The field of a link, for the form that opens. */
  const [field, setField] = useState<string | null>(null);
  const pendingField = useMemo(() => (field ? { path: field, done: () => setField(null) } : null), [field]);
  /** The section that a link opened, for the preview to scroll to and outline. */
  const [arrived, setArrived] = useState<{ section: number } | null>(null);
  const open = (n: string, path: string | null = null) => {
    cancel();
    setLost(false);
    setArrived(null);
    setSelected(n);
    setVisited(path ? { page: n, path } : null);
    setScreen({ kind: "list" });
  };
  const withPreview = mode === "editor";
  const others = useMemo(() => {
    if (!ed.index || withPreview) return [];
    const pageNames = new Set(pages.map((p) => p.name));
    return Object.entries(ed.index.entries)
      .filter(([n]) => !pageNames.has(n) && ed.index!.draft[n]?.operation !== "delete")
      .map(([name, e]) => ({ name, type: e.meta?.type ?? "" }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [ed.index, pages, withPreview]);
  // The selected section for the page's own editor in the preview: while the pane shows its form (not JSON).
  const inEdit = focus.nav.panel === "edit";
  const editIndex = withPreview && (focused ? inEdit : dock) && !json && screen.kind === "section" ? screen.index : null;
  const draftNow = useRef<string | null>(null);
  draftNow.current = ed.draft?.name ?? null;
  const previewEdit = useMemo<PreviewEditState>(() => {
    if (editIndex === null || !selected || !ed.meta) return null;
    // The page is read again (someone else changed it): the page keeps its edit until it is back.
    if (!isObj(pageBody) || !active) return "hold";
    return previewEditOf({
      draft: ed.draft?.name ?? null,
      page: selected,
      body: pageBody,
      pv: pageVariant,
      raw: active.raw,
      parsed: active.parsed,
      index: editIndex,
      variants: variantSel,
      decofile,
      meta: ed.meta,
      blocks: ed.blocks,
      edit: ed.edit,
      draftNow: () => draftNow.current,
    });
  }, [editIndex, selected, pageBody, active, pageVariant, variantSel, decofile, ed.meta, ed.draft?.name, ed.blocks, ed.edit]);
  // What is open, for the address and for a copied link.
  const openPage = pages.find((p) => p.name === selected);
  const herePath = offCms ?? (visited && visited.page === selected && visited.path !== openPage?.path ? visited.path : null);
  const pageKey = selected ? pageVariantKey(selected) : null;
  const hereVariant = pageKey ? (variantSel[pageKey] ?? 0) : 0;
  const hereBase = (): Place => ({
    ...(selected ? { block: selected } : {}),
    ...(hereVariant && pageVariant === hereVariant ? { variant: hereVariant } : {}),
    ...(herePath ? { path: herePath } : {}),
    ...(viewport === "mobile" ? { mobile: true } : {}),
    ...(ed.draft ? { draft: ed.draft.name } : {}),
  });
  const openSection = screen.kind === "section" && !offCms ? screen.index : null;
  linkNow.current = { open: hereBase, section: (i) => (active ? sectionRef(active.raw, i) : undefined) };
  /** The place that the address has, or the one that this draft does not have. */
  const placeNow = useRef<Place>({});
  // The address says what is open.
  const hereKey = `${selected}\n${herePath}\n${openSection}\n${hereVariant}\n${viewport}\n${ed.draft?.name}\n${lost}`;
  const sayable = addressed && withPreview && ed.indexReady && !arrival && !lost && (openSection === null || !!active);
  useEffect(() => {
    if (!sayable) return;
    const section = openSection !== null && active ? sectionRef(active.raw, openSection) : undefined;
    placeNow.current = { ...hereBase(), ...(section ? { section } : {}) };
    say(placeNow.current);
  }, [sayable, hereKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => void (focus.link.current = null), [focus.link]);
  // Once an edit is saved, the address has the new mark of the open section: a reload and a link still find it.
  const savedAt = ed.save.kind === "saved" ? ed.save.at : 0;
  useEffect(() => {
    const was = placeNow.current;
    const section = openSection !== null ? linkNow.current.section(openSection) : undefined;
    if (!savedAt || !sayable || !section || was.section?.index !== section.index || was.section.mark === section.mark) return;
    placeNow.current = { ...was, section };
    say(placeNow.current);
  }, [savedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  // The person's own draft took the place of a link's: the same place, in it.
  const { leftLinked } = ed;
  useEffect(() => {
    if (addressed && withPreview && leftLinked) setArrival({ place: placeNow.current, by: "draft" });
  }, [leftLinked]); // eslint-disable-line react-hooks/exhaustive-deps
  // Opens the place of a link (or of Back): its page, once the index of the open draft is here; then its variant and its
  // section, once the page's body is.
  useEffect(() => {
    if (!arrival || !withPreview || !ed.indexReady) return;
    const { place, by, inBlock } = arrival;
    if (!inBlock) {
      if (by === "link" && place.mobile) {
        setViewport("mobile");
        focus.setViewport("mobile");
      }
      setArrived(null);
      if (place.block && !pages.some((p) => p.name === place.block)) {
        placeNow.current = place;
        setLost(true);
        setVisited(null);
        setScreen({ kind: "list" });
        // After "Open in my draft", the empty preview says it, with the way back (PageNotHere).
        focus.setPage(null);
        if (ed.leftFrom) focus.send({ type: "done" });
        else {
          if (focused) focus.open("pages");
          sayLost("pageNotHere");
        }
        return settle();
      }
      // An address that another page answers is not this page's: the page opens as itself.
      const at = place.path ? pageAt(pages, place.path)?.name : undefined;
      const name = place.block ?? at ?? null;
      setLost(false);
      setSelected(name);
      setVisited(!place.path ? null : at && at === name ? { page: name, path: place.path } : place.block ? null : { page: null, path: place.path });
      // Back keeps the variant that is picked now.
      if (name && place.variant && by !== "back") setVariant(pageVariantKey(name), place.variant);
      if (name && (place.section || (place.variant && by !== "back"))) {
        if (name !== selected) setScreen({ kind: "list" });
        return setArrival({ place: { ...place, block: name }, by, inBlock: true });
      }
      setScreen({ kind: "list" });
      if (focused && by === "back") focus.send({ type: "close" });
      return settle();
    }
    if (selected !== place.block || !selected || pageBody === undefined) return;
    const sections = isObj(pageBody) ? pageBody.sections : undefined;
    const stop = (what?: LostPlace) => {
      setScreen({ kind: "list" });
      if (what) sayLost(what);
      settle();
    };
    if (place.variant && by !== "back" && place.variant >= (pageMultivariate(sections)?.variants.length ?? 1)) {
      setVariant(pageVariantKey(selected), 0);
      return stop("variantGone");
    }
    if (!place.section) return stop();
    const to = findSection(place.section, pageSectionsAt(sections, pageVariant) ?? []);
    if (focused) focus.open("edit");
    else setDock(true);
    if (typeof to === "string") return stop(to === "moved" ? "sectionMoved" : "sectionGone");
    if (!to.sure && by !== "back") sayLost("sectionChanged");
    setJson(false);
    setScreen({ kind: "section", index: to.index });
    setField(place.field ?? null);
    if (by !== "back") setArrived({ section: to.index });
    settle(focused);
  }, [arrival, ed.indexReady, selected, pageBody]); // eslint-disable-line react-hooks/exhaustive-deps
  // The picker's rows: again when a page or the changes do, not on each edit (a site can have thousands of pages).
  const openName = blockLabel(selected ?? "", pageBody);
  const pickerPages = useMemo(
    () => pages.map((p) => ({ name: p.name, path: p.path, label: p.name === selected ? openName : blockLabel(p.name, decofile[p.name]), changed: !!ed.changes?.[p.name] })),
    [pages, decofile, selected, openName, ed.changes],
  );

  useEffect(() => {
    void ed.ensureDraft({ auto: true }).catch(() => {});
  }, [ed.ensureDraft]);

  // Focus mode's page list.
  const inPages = focused && focus.nav.panel === "pages";
  useEffect(() => {
    if (!inPages) setPageQuery("");
  }, [inPages]);
  const pq = pageQuery.trim();
  // The field stays while it has text, also when the list gets short under it (someone deleted a page).
  const manyPages = pickerPages.length > SEARCH_PAGES_FROM || !!pq;
  const pageSearch = useRef<HTMLDivElement>(null);
  // The best result is the first one: a list that was scrolled starts again.
  useLayoutEffect(() => {
    if (pageSearch.current?.parentElement) pageSearch.current.parentElement.scrollTop = 0;
  }, [pq]);
  const phoneList = useMemo(() => (inPages ? phonePages(pickerPages, pq, manyPages ? selected : null, manyPages) : []), [inPages, pickerPages, pq, selected, manyPages]);
  const phoneTotal = phoneList.reduce((n, g) => n + g.pages.length, 0);
  const phoneRows = useGrowingRows(phoneTotal, pq);
  // Over the keyboard of a small phone the button would take the room of the results: there it is after them.
  const lowPages = manyPages && !!pill && pill.sizes.tall < 400;
  const newPage = ed.canWrite && (
    <BigButton quiet onClick={() => setCreating(true)}>
      <Plus size={20} /> {tr("common.newPage")}
    </BigButton>
  );
  // What the pill says is open, also from another screen.
  const { setPage, setPageHere } = focus;
  const pageLabel = selected ? openName : offCms ? tr("content.notInTheCms") : null;
  useEffect(() => {
    if (focused && pageLabel !== null) setPage({ name: selected, visited, label: pageLabel });
  }, [focused, selected, visited, pageLabel, setPage]);
  const here = focused && !!ed.index && !ed.error;
  useEffect(() => {
    if (!here) return;
    setPageHere(true);
    return () => setPageHere(false);
  }, [here, setPageHere]);
  // The form that was open is not where the next "Sections" starts. After the panel has faded, so that it does not change on its way out.
  useEffect(() => {
    if (!focused || inEdit) return;
    const t = setTimeout(() => {
      setScreen({ kind: "list" });
      setJson(false);
    }, 200);
    return () => clearTimeout(t);
  }, [focused, inEdit]);
  // Across 640px with a form open (a turned phone, a wider panel), it stays open: in the pill, or in the pane.
  const wasFocused = useRef(focused);
  const { open: openPanel } = focus;
  useLayoutEffect(() => {
    if (focused && !wasFocused.current && dock && screen.kind !== "list") openPanel("edit");
    wasFocused.current = focused;
  }, [focused, dock, screen, openPanel]);
  useEffect(() => {
    if (focused && inEdit) setDock(true);
  }, [focused, inEdit]);
  // A closed panel of the pill keeps its form until it has faded.
  const paneOpen = focused ? inEdit : dock;
  const [lingers, setLingers] = useState(paneOpen);
  if (paneOpen && !lingers) setLingers(true);
  useEffect(() => {
    if (paneOpen || !lingers) return;
    const t = setTimeout(() => setLingers(false), 200);
    return () => clearTimeout(t);
  }, [paneOpen, lingers]);
  const home = usePaneHome(focused);

  const pickerBar = useRef<HTMLDivElement>(null);
  if (ed.error) return <p className="p-6 text-sm text-destructive">{ed.error}</p>;
  if (!ed.index && ed.draftFailed) return <DraftFailed />;
  if (!ed.index) return !ed.canWrite && ed.draftStatus === "none" ? <ViewOnlyNoDraft /> : <ContentSkeleton mode={mode} />;
  const q = query.trim().toLowerCase();
  const changed = (n: string) => !!ed.changes?.[n];
  const page = pages.find((p) => p.name === selected);
  const visitedHere = visited && visited.page === page?.name ? visited.path : null;
  // A template page (`/:slug/p`) has no address of its own: the preview shows the home page, and the bar its template,
  // until a link is pasted in the page picker or followed in the preview (Gimenes, deco.chat message 3431).
  const previewPath = offCms ?? visitedHere ?? (!page || isTemplatePath(page.path) ? "/" : page.path);
  const barPath = offCms ?? visitedHere ?? page?.path ?? "/";
  const src = ed.previewFromSettings && !lost ? ed.previewOf(previewPath) : null;
  // A link followed in the preview: the panel opens the page that answers it, and the preview goes to the link's address.
  const followLink = (href: string) => {
    const path = sitePathOf(href, [ed.previewOf("/"), ed.productionUrl]);
    const target = path ? pageAt(pages, path) : null;
    if (path && target) return open(target.name, path);
    if (path) {
      cancel();
      setLost(false);
      setVisited({ page: null, path });
      return setScreen({ kind: "list" });
    }
    toast.info(tr("content.thisLinkGoesToAnotherSite"), {
      action: { label: tr("common.open"), onClick: () => openLink(href) },
    });
  };
  const createPage = async ({ name, path, templateKey }: { name: string; path: string; templateKey: string | null }) => {
    const pathError = newPagePathError(path, pages);
    if (pathError) throw new Error(pathError);
    const draftName = ed.draft?.name;
    if (!draftName) throw new Error(tr("common.noDraftOpen"));
    let body: Record<string, unknown>;
    if (templateKey) {
      // A page not opened yet is listed without its body: read it.
      const template = ed.blocks[templateKey]?.body ?? (await ed.client.blocks(draftName, [templateKey])).blocks[templateKey];
      if (!isObj(template)) throw new Error(tr("content.selectedTemplateNoLongerExists"));
      body = { ...template, name, path };
    } else body = emptyPageBody(name, path, ed.meta, ed.schemaStatus);
    const key = newPageKey(name);
    await ed.create(key, body);
    setCreating(false);
    toast.success(tr("content.pageCreated", { name }));
    open(key);
    // On a phone: ready for its first section.
    if (focused) focus.open("edit");
  };
  const pagePicker = (
    <PagePicker
      pages={pickerPages}
      current={page?.name ?? null}
      label={page ? blockLabel(page.name, ed.blocks[page.name]?.body) : selected ? blockLabel(selected) : offCms ? tr("content.notInTheCms") : tr("content.pickAPage")}
      path={barPath}
      onPick={(n) => open(n)}
      onAdd={() => setCreating(true)}
      anchor={pickerBar}
      onOpenAddress={(n, address) => open(n, address)}
    />
  );
  const title = selected ? blockLabel(selected, ed.blocks[selected]?.body) : null;
    // The pane's own header, one breadcrumb for every level: back (up one level) and the open level's name (the whole
  // path in its tooltip).
  const path = (offCms ? [tr("content.notInTheCms")] : [title, trail.label, ...crumbs.map(crumbLabel)]).filter((l): l is string => !!l).map((label) => ({ label }));
  const current = path.at(-1);
  const back = crumbs.length
    ? () => setCrumbs(crumbs.slice(0, -1))
    : screen.kind === "section" && screen.manage
      ? () => setScreen({ kind: "section", index: screen.index })
      : screen.kind !== "list"
        ? () => setScreen({ kind: "list" })
        : null;
  // The variants the preview shows: the page's, the open section's and every section's picked in the panel.
  // Before the page's body arrives: the page variant, when this browser read this version of the page before and it
  // had one, or else the last body of this page read here had one (the first address is then already the right one,
  // and the preview loads once; a wrong guess loads the body's address after, as with no guess).
  const forced =
    selected && isObj(pageBody) && active
      ? forcedVariantsOf(selected, pageBody.sections, pageVariant, active.raw, active.parsed, variantSel, screen.kind === "section" ? screen.index : null)
      : selected && pageBody === undefined
        ? forcedVariantsBeforeBody(selected, ed.client.hasPageVariants(versionNow(ed.index, selected), selected), variantSel)
        : [];
  // The pill's menu copies the same.
  focus.link.current = withPreview && linkOf && page ? () => linkOf({ block: page.name, ...(openSection !== null ? { section: openSection } : {}) }) : null;
  /** Copies the address of what is open: the page, or the section with its form. */
  const copyHere = (size: string) =>
    withPreview &&
    linkOf &&
    page && (
      <button
        type="button"
        onClick={() => copyLink(linkOf({ block: page.name, ...(openSection !== null ? { section: openSection } : {}) }))}
        aria-label={tr("contentLink.copyLink")}
        title={tr("contentLink.copyLink")}
        className={cn(PILL_ICON_OUTLINE, "inline-flex shrink-0 items-center justify-center px-0", size)}
      >
        <Link01 className="size-3.5" />
      </button>
    );
  const paneHeader = (
    <header className={TOPBAR}>
      <nav aria-label={tr("content.breadcrumb")} className="flex min-w-20 flex-1 items-center gap-1 text-sm">
        {back && (
          <button
            type="button"
            onClick={back}
            title={tr("common.back")}
            aria-label={tr("common.back")}
            className="inline-flex size-6 shrink-0 items-center justify-center rounded-[var(--studio-control-radius,var(--radius-md))] text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
          >
            <ChevronLeft className="size-4" />
          </button>
        )}
        {current && !offCms && trail.global && trail.label && <Globe01 className="size-4 shrink-0 text-global-section-fg dark:text-global-section-fg-dark" />}
        {current && <span className="truncate px-1 font-semibold" title={path.map((p) => p.label).join(" › ")}>{current.label}</span>}
      </nav>
      {!json && <HeaderSlotTarget />}
      {copyHere("size-7")}
      {page && screen.kind === "list" && crumbs.length === 0 && <PageMenu page={{ name: page.name, label: title ?? page.name, path: page.path }} onDelete={setDeleting} onSettings={() => setScreen({ kind: "settings" })} className={PILL_ICON_OUTLINE} />}
    </header>
  );
  const topbar = (
    <header className={TOPBAR}>
      <div className="flex shrink-0 items-center">
        <PaneToggle
          mode={paneModeOf(dock, json)}
          onChange={(m) => {
            const next = applyPaneMode(m, json);
            setDock(next.dock);
            setJson(next.json);
          }}
        />
      </div>
      {withPreview && (
        <div ref={pickerBar} className={PICKER_BAR}>
          {pagePicker}
          <CreatePageDialog open={creating} onOpenChange={setCreating} templates={pickerPages} initialPath={offCms?.split("?")[0]} onSubmit={createPage} />
          <Button variant="ghost" size="icon-xs" className="rounded-full" aria-label={tr("content.reloadThePreview")} onClick={() => {
            setNonce(nonce + 1);
            // Nothing reads the draft on a timer: this is where other people's changes show without a save.
            void ed.refresh().catch(() => {});
          }} disabled={!src}>
            <RefreshCw01 size={14} />
          </Button>
          <Button variant="ghost" size="icon-xs" className="hidden rounded-full md:inline-flex" aria-label={tr("content.openInANewTab")} asChild disabled={!src}>
            <a href={withForcedVariants(src, forced) ?? undefined} target="_blank" rel="noreferrer">
              <LinkExternal01 size={14} />
            </a>
          </Button>
        </div>
      )}
      <div className="flex shrink-0 items-center justify-end gap-2">
        {withPreview && (
          <div className={VIEWPORT_TOGGLE}>
            {(Object.keys(VIEWPORTS) as Viewport[]).map((v) => {
              const Icon = VIEWPORTS[v].icon;
              return (
                <Tooltip key={v}>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      aria-label={VIEWPORTS[v].label}
                      aria-pressed={viewport === v}
                      onClick={() => setViewport(v)}
                      className={cn("inline-flex size-6 items-center justify-center rounded-md", viewport === v ? "bg-background text-foreground shadow-xs" : "text-muted-foreground")}
                    >
                      <Icon size={14} />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">{VIEWPORTS[v].label}</TooltipContent>
                </Tooltip>
              );
            })}
          </div>
        )}
        <DraftBar />
      </div>
    </header>
  );
  // JSON shows the open level's own block: a global section's saved block (its own file), else the page.
  const jsonKey = (screen.kind === "section" && trail.key && ed.blocks[trail.key] ? trail.key : selected) ?? "";
  const pane = (
    <HeaderSlotProvider>
    <DeletePageDialog
      page={deleting}
      onClose={() => setDeleting(null)}
      onDeleted={(name) => {
        // Back to the home page when the open page is the one deleted.
        if (name !== selected) return;
        setSelected(null);
        setVisited(null);
        setScreen({ kind: "list" });
      }}
    />
    <section className={focused ? "flex min-h-0 min-w-0 flex-1 flex-col" : withPreview ? PANE : "flex min-w-0 flex-1 flex-col"}>
      {focused ? (
        <div className="pill-scale hidden shrink-0 items-center justify-end gap-2 px-4 pb-2 has-[button]:flex [&_button]:min-h-11">
          {!json && <HeaderSlotTarget />}
          {openSection !== null && copyHere("size-11")}
          {page && !json && screen.kind === "list" && crumbs.length === 0 && (
            <PageMenu
              page={{ name: page.name, label: title ?? page.name, path: page.path }}
              onDelete={setDeleting}
              onSettings={() => setScreen({ kind: "settings" })}
              onCopyLink={linkOf ? () => copyLink(linkOf({ block: page.name })) : undefined}
              onJson={() => setJson(true)}
              className={cn(PILL_ICON_OUTLINE, "size-11")}
            />
          )}
        </div>
      ) : (
        paneHeader
      )}
      <FormCrumbs.Provider value={formCrumbs}>
      <div className={cn("flex min-h-0 flex-1 flex-col", !withPreview && "mx-auto w-full max-w-3xl")}>
        {offCms ? (
          <Empty
            kind="none"
            title={tr("content.thisPageIsNotInThe")}
            body={tr("content.theStoreAnswersByItselfCreate", { path: offCms.split("?")[0] })}
            actions={[{ label: tr("content.createPage"), onClick: () => setCreating(true) }]}
          />
        ) : !selected ? (
          <Empty kind="pick" title={tr("content.pickAPage")} body={tr("content.chooseAPageInTheAddress")} />
        ) : json ? (
          <>
            {jsonKey !== selected && <GlobalNote />}
            <JsonPanel
              key={jsonKey}
              value={ed.blocks[jsonKey]?.body ?? null}
              onSave={ed.draft && ed.canWrite ? (next) => ed.edit(jsonKey, next) : undefined}
              monacoPath={MONACO_PATH}
            />
          </>
        ) : (
          <PendingFieldProvider value={pendingField}>
            <BlockEditor key={selected} name={selected} isPage={!!page} screen={screen} setScreen={setScreen} onTrail={setTrail} variants={variantSel} setVariant={setVariant} />
          </PendingFieldProvider>
        )}
      </div>
      </FormCrumbs.Provider>
    </section>
    </HeaderSlotProvider>
  );
  const inForm = screen.kind !== "list" || crumbs.length > 0;
  const closePanel = () => focus.send({ type: "close" });
  const panels = () => {
    const parent = screen.kind === "section" && screen.manage && !crumbs.length ? tr("common.back") : path.length > 2 ? path.at(-2)!.label : tr("common.sections");
    const saved = ed.save.kind === "error" ? tr("draftBar.notSaved") : editCycleRunning(ed.save, false) ? tr("common.saving") : ed.canWrite ? tr("pill.savedInTheDraft") : tr("draftBar.viewOnly");
    return (
      <>
        <PillPanel
          id="edit"
          nav={focus.nav}
          send={focus.send}
          size="form"
          bare
          title={json ? "JSON" : (inForm && current?.label) || tr("common.sections")}
          subtitle={json || inForm ? saved : (title ?? undefined)}
          back={json ? { label: tr("common.sections"), go: () => setJson(false) } : inForm && back ? { label: parent, go: back } : null}
          end={{ label: tr("common.done"), go: closePanel }}
          view={`${selected} ${JSON.stringify(screen)} ${crumbs.length} ${json}`}
        >
          {home.slot}
        </PillPanel>
        <PillPanel
          id="pages"
          nav={focus.nav}
          send={focus.send}
          title={tr("publishDialog.pages")}
          // One height: the field stays in its place while the results get fewer.
          size={manyPages ? "tall" : "fit"}
          footer={!lowPages && newPage}
        >
          {manyPages && (
            <div ref={pageSearch} className="sticky -top-1 z-10 -mx-4 -mt-1 bg-background px-4 pt-1">
              <PillSearch value={pageQuery} onChange={setPageQuery} placeholder={tr("content.searchPages")} />
            </div>
          )}
          <p role="status" className={cn("px-1 text-[15px] text-muted-foreground", phoneTotal ? "sr-only" : "py-2")}>
            {phoneTotal === 0 ? (pq ? tr("content.noPageMatches", { query: pq }) : tr("content.nothingHereYet")) : pq ? tr("content.pagesFound", { count: phoneTotal }) : null}
          </p>
          {phoneList.map((g, i) => {
            const rows = g.pages.slice(0, Math.max(0, phoneRows.count - phoneList.slice(0, i).reduce((n, x) => n + x.pages.length, 0)));
            return (
              rows.length > 0 && (
                <Fragment key={g.key}>
                  {g.title && <Label>{g.title}</Label>}
                  <Group>
                    {rows.map((p) => (
                      <Row
                        key={p.name}
                        selected={p.name === page?.name}
                        onClick={() => {
                          open(p.name, g.address);
                          closePanel();
                        }}
                        sub={<Marked text={p.path} words={g.words} />}
                        end={p.changed && <span role="img" aria-label={tr("common.changedInThisDraft")} className="size-2 shrink-0 rounded-full bg-warning" />}
                      >
                        <Marked text={p.label} words={g.words} />
                      </Row>
                    ))}
                  </Group>
                </Fragment>
              )
            );
          })}
          {phoneRows.count < phoneTotal && (
            <div className="mt-3">
              <Group>
                <Row onClick={phoneRows.more}>{tr("content.showMore", { count: phoneTotal - phoneRows.count })}</Row>
              </Group>
            </div>
          )}
          {lowPages && newPage && <div className="mt-3">{newPage}</div>}
        </PillPanel>
        <CreatePageDialog open={creating} onOpenChange={setCreating} templates={pickerPages} initialPath={offCms?.split("?")[0]} onSubmit={createPage} back={focus.nav.panel === "pages" ? tr("publishDialog.pages") : tr("common.back")} />
      </>
    );
  };
  // One tree for both layouts: the page's frame would load again in another place, and the form would start again.
  if (withPreview)
    return (
      <LinkPlaceProvider value={linkPlace}>
      <div className="flex min-h-0 min-w-0 flex-1">
        {!focused && dock && home.slot}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {focused ? selected && !inEdit && <PreviewNotice name={selected} isPage={!!page} variants={variantSel} /> : topbar}
          {lost ? (
            <PageNotHere />
          ) : arrival?.by === "link" && !arrival.inBlock ? (
            // The page of the link is chosen in a moment: no other page loads before it.
            <div className="min-h-0 flex-1" />
          ) : (
          <DraftPreview
            path={previewPath}
            page={selected}
            nonce={nonce}
            viewport={viewport}
            variants={forced}
            variantsPending={!!selected && pageBody === undefined}
            sections={active?.wire ?? null}
            editing={focused ? focus.nav.editing : dock}
            focus={(focused ? inEdit : true) && screen.kind === "section" ? screen.index : null}
            arrived={arrived}
            edit={previewEdit}
            phone={focused ? { names: active?.names ?? null, foot: focus.nav.mini ? 64 : inEdit && pill ? pill.sizes.form + 32 : PILL_FOOT } : null}
            onPick={(index) => {
              // The second tap of the double tap that opened this screen lands in the page, before the drawer covers it.
              if (focused && performance.now() - openedAt < SETTLE_MS) return;
              const shown = editIndex !== null && screen.kind === "section" && !screen.manage && !crumbs.length ? editIndex : null;
              if (previewPickOpens(index, shown)) reportSectionOpen({ source: "preview", backend: EDITOR_BACKEND });
              cancel();
              setArrived(null);
              setJson(false);
              setScreen({ kind: "section", index });
              if (focused) focus.open("edit");
              else setDock(true);
            }}
            // On a phone, while editing, a tap on a link picks its section, and a link outside the sections does nothing.
            onLink={focused && focus.nav.editing ? undefined : followLink}
          />
          )}
        </div>
        {focused && panels()}
        {(paneOpen || (focused && lingers)) && home.draw(pane)}
      </div>
      </LinkPlaceProvider>
    );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
    {topbar}
    <div className="flex min-h-0 flex-1">
      {!withPreview && (
      <aside className="flex w-60 shrink-0 flex-col border-r border-border">
        <div className="flex flex-col gap-2 p-3">
          {!withPreview && (
          <div className="flex rounded-lg bg-muted p-0.5 text-sm">
            {(["pages", "blocks"] as const).map((t) => (
              <button
                key={t}
                className={cn("flex-1 rounded-md px-2 py-1 capitalize", tab === t ? "bg-background font-medium text-foreground shadow-xs" : "text-muted-foreground")}
                onClick={() => setTab(t)}
              >
                {t}
              </button>
            ))}
          </div>
          )}
          <div className="relative">
            <SearchMd size={14} className="absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground" />
            <Input className="h-8 pl-8" placeholder={tr("common.search")} value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
        </div>
        <ul className="min-h-0 flex-1 overflow-auto px-2 pb-2">
          {(tab === "pages"
            ? pages.filter((p) => !q || p.path.toLowerCase().includes(q) || blockLabel(p.name).toLowerCase().includes(q)).map((p) => ({ name: p.name, title: blockLabel(p.name, ed.blocks[p.name]?.body), sub: p.path }))
            : others.filter((b) => !q || b.name.toLowerCase().includes(q)).map((b) => ({ name: b.name, title: blockLabel(b.name), sub: b.type }))
          ).map((row) => (
            <li key={row.name}>
              <button
                onClick={() => open(row.name)}
                className={cn(
                  "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm transition-colors",
                  row.name === selected ? "bg-accent text-accent-foreground" : "hover:bg-accent/60",
                )}
              >
                {tab === "pages" ? <File06 size={14} className="shrink-0 text-muted-foreground" /> : <LayoutAlt01 size={14} className="shrink-0 text-muted-foreground" />}
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{row.title}</span>
                  <span className="block truncate text-xs text-muted-foreground">{row.sub}</span>
                </span>
                {changed(row.name) && <span className="size-1.5 shrink-0 rounded-full bg-warning" title={tr("common.changedInThisDraft")} />}
              </button>
            </li>
          ))}
        </ul>
      </aside>
      )}
      {pane}
    </div>
    </div>
  );
}

/** Tells the panel which saved block has its own form open, so the panel shows that block's notice and no other. */
const OpenBlock = createContext<(name: string | null) => void>(() => {});

/** A saved block's own form (a global section): loads it, a skeleton meanwhile. */
function SavedBlockForm({ name, savedBlocks, meta, assetBase }: { name: string; savedBlocks: string[]; meta: LiveMeta; assetBase: string | null }) {
  const ed = useEditor();
  const { block, reading, reads } = useHeldBlock(name);
  const setOpenBlock = useContext(OpenBlock);
  useEffect(() => {
    setOpenBlock(name);
    return () => setOpenBlock(null);
  }, [name, setOpenBlock]);
  if (!isObj(block?.body))
    return (
      <div className="p-4">
        <Skeleton className="h-32" />
      </div>
    );
  return (
    <div className="contents" inert={reading}>
      <FormPanel block={name} reads={reads}>
        <SavedBlockScope name={name}>
          <BlockForm block={name} meta={meta} assetBase={assetBase} savedBlocks={savedBlocks} value={block.body} omit={["name"]} onChange={(v) => !reading && ed.edit(name, v)} />
        </SavedBlockScope>
      </FormPanel>
    </div>
  );
}

/** The strip over a global section's form or JSON. */
export function GlobalNote() {
  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-global-section/22 bg-global-section/12 px-3 py-2 text-xs dark:bg-global-section/16">
      <Globe01 className="size-4 shrink-0 text-global-section-fg dark:text-global-section-fg-dark" />
      {tr("content.globalSectionChangesApplyToEvery")}
    </div>
  );
}

/** `manage`: the open section's variants screen; `variants`: the page's. */
export type Screen = { kind: "list" } | { kind: "section"; index: number; manage?: boolean } | { kind: "settings" } | { kind: "seo" } | { kind: "variants" };
/** The open level of the panel, for the top bar's breadcrumb. `fields`: the block has sections, so its own fields are a
 * separate screen (SEO). */
export type Trail = {
  label: string | null;
  global: boolean;
  fields: boolean;
  /** The saved block the open level edits (a global section), so JSON shows that block instead of the page. */
  key: string | null;
};

// The Editor's frame, shared by the loaded view and its skeleton so the two cannot drift apart.
const TOPBAR = "flex h-12 shrink-0 items-center gap-2 border-b border-border px-3";
const PICKER_BAR = "mx-auto flex h-8 w-full max-w-[480px] min-w-0 items-center gap-0.5 rounded-full border border-border bg-muted p-0.5";
const VIEWPORT_TOGGLE = "hidden h-8 items-center rounded-lg bg-muted p-1 md:flex";
const PANE = "flex flex-col w-[400px] shrink-0 border-r border-border";
const PREVIEW_AREA = "relative flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden bg-muted/40 p-2";

/** The pane's section list while the page loads: the settings row, the "Sections" label, the rows and the Add section
 * footer, at the sizes of the loaded list. */
export function SectionListSkeleton() {
  return (
    <div className="flex min-h-0 flex-1 flex-col" aria-hidden>
      <div className="min-h-0 flex-1 overflow-hidden py-2">
        <div className="px-2">
          {/* The sections with no label, as a page shows them. */}
          <div className="space-y-1">
            {[60, 44, 72, 52, 64, 40, 56].map((w, i) => (
              <div key={i} className={editorRowClassName()}>
                <Skeleton className="size-4 shrink-0 rounded" />
                <Skeleton className="h-3.5" style={{ width: `${w * 2}px` }} />
                <span className="h-7" />
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5 border-t p-2">
        <Skeleton className="h-8 flex-1 rounded-[var(--studio-button-radius)]" />
      </div>
    </div>
  );
}

/** The loading state of the Editor (`editor`) and Content (`content`) views, also shown while the site opens: the same
 * frame as the loaded Editor (pane, top bar with the address bar, viewport toggle and draft pill, preview). */
export function ContentSkeleton({ mode = "content" }: { mode?: "editor" | "content" }) {
  const focused = useFocus().on;
  // Focus mode: only the page, which fills the screen; the pill is FocusFrame's.
  if (mode === "editor" && focused)
    return (
      <div className={cn(PREVIEW_AREA, "p-0")} aria-busy>
        <Skeleton className="size-full rounded-none" />
      </div>
    );
  if (mode === "editor")
    return (
      <div className="flex min-h-0 flex-1" aria-busy>
        <section className={PANE}>
          <header className={TOPBAR}>
            <div className="flex min-w-0 flex-1 items-center px-1">
              <Skeleton className="h-4 w-24" />
            </div>
          </header>
          <SectionListSkeleton />
        </section>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <header className={TOPBAR}>
            <div className="flex shrink-0 items-center">
              <div className="pointer-events-none" aria-hidden>
                <PaneToggle mode="form" onChange={() => {}} />
              </div>
            </div>
            <div className={PICKER_BAR}>
              <div className="flex h-7 min-w-0 flex-1 items-center gap-1.5 pr-2.5 pl-2">
                <Skeleton className="size-3.5 shrink-0 rounded" />
                <Skeleton className="h-3 w-28" />
              </div>
              <Button variant="ghost" size="icon-xs" className="rounded-full" aria-label={tr("content.reloadThePreview")} disabled>
                <RefreshCw01 size={14} />
              </Button>
              <Button variant="ghost" size="icon-xs" className="hidden rounded-full md:inline-flex" aria-label={tr("content.openInANewTab")} disabled>
                <LinkExternal01 size={14} />
              </Button>
            </div>
            <div className="flex shrink-0 items-center justify-end gap-2">
              <div className={VIEWPORT_TOGGLE}>
                <span className="inline-flex size-6 items-center justify-center rounded-md bg-background text-foreground shadow-xs">
                  <Laptop01 size={14} />
                </span>
                <span className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground">
                  <Phone01 size={14} />
                </span>
              </div>
              <DraftBarSkeleton />
            </div>
          </header>
          <div className={PREVIEW_AREA}>
            <Skeleton className="absolute inset-2 rounded-lg" />
          </div>
        </div>
      </div>
    );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className={TOPBAR}>
        <div className="flex flex-1">
          <Skeleton className="h-4 w-32" />
        </div>
        <DraftBarSkeleton />
      </header>
      <div className="flex min-h-0 flex-1">
        <div className="flex w-60 shrink-0 flex-col gap-2 border-r border-border p-3">
          <Skeleton className="h-8" />
          <Skeleton className="h-8" />
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-10" />
          ))}
        </div>
        <section className="flex min-w-0 flex-1 flex-col">
          <header className={TOPBAR}>
            <Skeleton className="h-4 w-24" />
          </header>
          <div className="mx-auto flex w-full max-w-3xl min-h-0 flex-1 flex-col">
            <SectionListSkeleton />
          </div>
        </section>
      </div>
    </div>
  );
}

/** The left panel of a page or block, laid out like Studio's compact editor: one header row, then the section list (with
 * the add button at its foot), a section's form, or the page's own fields. Uses Studio's SectionList, AddSectionModal,
 * MakeReusableModal, PageHeaderInputs and SchemaFormPanel padding; the writes go through our draft store. */
export function BlockEditor(props: BlockEditorProps) {
  const held = useHeldBlock(props.name);
  // While the block is read again (someone else changed it), the panel stays as it was, without taking edits: they would
  // be made on the old body.
  const body = held.block?.body;
  const [openBlock, setOpenBlock] = useState<string | null>(null);
  // One notice: the open global section's own, else the page's (which also tells about the saved blocks it uses).
  const ed = useEditor();
  const own = openBlock && ed.stale[openBlock] ? openBlock : null;
  return (
    <OpenBlock.Provider value={setOpenBlock}>
      {own ? (
        <StaleNotice name={own} isPage={false} className="mx-2 mt-2 shrink-0" />
      ) : (
        <StaleNotice name={props.name} isPage={props.isPage} variant={selectedPageVariant(props.variants ?? {}, props.name, isObj(body) ? body.sections : undefined)} className="mx-2 mt-2 shrink-0" />
      )}
      {props.isPage && props.screen.kind === "list" && <SamePageNote name={props.name} className="mx-2 mt-2 shrink-0" />}
      <div className="contents" inert={held.reading}>
        <BlockPanel {...props} held={held} />
      </div>
    </OpenBlock.Provider>
  );
}

/** The stale notice over the preview, on a phone: the page's panel is closed there. Loads the page, so that this
 * tab knows which version it has. */
function PreviewNotice({ name, isPage, variants }: { name: string; isPage: boolean; variants: BlockEditorProps["variants"] }) {
  const body = useHeldBlock(name).block?.body;
  return <StaleNotice name={name} isPage={isPage} variant={selectedPageVariant(variants ?? {}, name, isObj(body) ? body.sections : undefined)} className="mx-2 mt-2 shrink-0" />;
}

interface BlockEditorProps {
  name: string;
  isPage: boolean;
  screen: Screen;
  setScreen(s: Screen): void;
  onTrail(t: Trail): void;
  /** The variant picked for each page and section (variants.ts), and how to pick one. */
  variants?: VariantSel;
  setVariant?(key: string, index: number): void;
  /** Opens (or closes) the JSON panel of this block. */
  onJson?(): void;
}

function BlockPanel({
  held,
  name,
  isPage,
  screen,
  setScreen,
  onTrail,
  onJson: _onJson,
  variants = {},
  setVariant = () => {},
}: BlockEditorProps & { held: HeldBlock }) {
  const ed = useEditor();
  const [adding, setAdding] = useState(false);
  const [reusable, setReusable] = useState<number | null>(null);
  const { block: loaded, reading, reads } = held;
  const savedBlocks = useMemo(() => Object.keys(ed.index?.entries ?? {}), [ed.index]);
  const decofile = useDecofile(savedBlocks, name, false);
  // The list's copy marks the blocks that aren't loaded, so a row does not say their fields are empty while
  // useListBlocks loads them. Only the list gets it: detach, make reusable and the variants copy values out of
  // `decofile` into a save.
  const listDecofile = useDecofile(savedBlocks, name, true);
  const body = loaded && isObj(loaded.body) ? loaded.body : {};
  // A page with variants edits the list of the picked one.
  const pageMv = pageMultivariate(body.sections);
  const pv = selectedPageVariant(variants, name, body.sections);
  const raw = pageSectionsAt(body.sections, pv);
  useListBlocks(raw, listDecofile);
  const parsed = useMemo(() => (raw ? parseSections(raw, decofile, true, ed.meta) : []), [raw, decofile, ed.meta]);
  const locale = useLocale();
  const listed = useMemo(() => (raw ? parsed.map((p, i) => ({ ...p, label: sectionListLabel(p, raw[i]!) })) : []), [raw, parsed, locale]);
  // A drilled-in field owns the header slot (Studio's multivariate fields put their own select there).
  const drilled = (useContext(FormCrumbs)?.crumbs.length ?? 0) > 0;
  const current = screen.kind === "section" ? parsed[screen.index] : undefined;
  const sharedKey = current?.isSavedBlock && raw ? savedBlockKey(raw[(screen as { index: number }).index]!, current) : null;
  // What the top bar shows after the page name: the open section (or SEO), and whether the list has an SEO screen.
  const label =
    screen.kind === "section"
      ? (current ? (screen.manage ? tr("content.variants", { variantOf: current.variantOf ?? current.label }) : (current.variantOf ?? sectionDisplayLabel(current, raw?.[screen.index], ed.meta))) : null)
      : screen.kind === "seo"
        ? tr("content.seo")
        : screen.kind === "variants"
          ? tr("content.pageVariants")
          : screen.kind === "settings" && raw
            ? isPage
              ? tr("content.pageSettings")
              : tr("common.settings")
            : null;
  // Where this tab is, for the others; and who is in each section of this list.
  usePlace(ed.room, name, screen.kind === "section" && current && listed[screen.index] ? { i: screen.index, name: sectionDisplayLabel(listed[screen.index]!, raw?.[screen.index], ed.meta) } : null);
  const inSections = bySection(
    useRoom(ed.room).onPage(ed.draft?.name ?? null, name),
    listed.map((p, i) => sectionDisplayLabel(p, raw?.[i], ed.meta)),
  );
  useEffect(() => onTrail({ label, global: !!sharedKey, fields: !!raw, key: sharedKey }), [label, sharedKey, !!raw]);
  // Someone else's sections were merged in, or the page was read again (added, moved,
  // removed): the open section is followed to its new place.
  const lastRaw = useRef({ reads, raw });
  useEffect(() => {
    const was = lastRaw.current;
    lastRaw.current = { reads, raw };
    if (was.reads === reads || screen.kind !== "section" || !was.raw || !raw) return;
    const to = followItem(was.raw, raw, screen.index);
    if (to === null) setScreen({ kind: "list" });
    else if (to !== screen.index) setScreen({ ...screen, index: to });
  }, [reads, raw]); // eslint-disable-line react-hooks/exhaustive-deps
  // What the page's empty SEO fields inherit: the global SEO block, read here (never written to the page).
  const globalSeoName = globalSeoBlock(savedBlocks, body.seo);
  const globalSeoBody = globalSeoName ? ed.blocks[globalSeoName]?.body : undefined;
  useEffect(() => {
    if (globalSeoName && globalSeoBody === undefined) void ed.load([globalSeoName]).catch(() => {});
  }, [globalSeoName, globalSeoBody === undefined]); // eslint-disable-line react-hooks/exhaustive-deps
  const inherited = useMemo(() => inheritedSeo(globalSeoBody), [globalSeoBody]);
  const seoTitle = isPage ? effectiveSeoTitle(body.seo, inherited) : undefined;
  const linkOf = useContentLink();
  const copyLink = useCopyContentLink();
  const { on: phone, notify, notice } = useFocus();
  // An open form is a new piece of work: the change before it is not offered to undo over it.
  useEffect(() => {
    // Nor in the sections of another page: it is about a section that is not there.
    if (phone && (screen.kind !== "list" || (notice && notice.undo.block !== name))) notify(null);
  }, [phone, screen, name, notify]); // eslint-disable-line react-hooks/exhaustive-deps
  // No hook below: the returns that follow depend on what has loaded.

  if (!ed.meta) return <NoSchema />;
  if (!loaded) return <SectionListSkeleton />;
  const meta = ed.meta;
  const assetBase = ed.draft?.previewUrl ? new URL(ed.draft.previewUrl).origin : null;
  // The header's controls are outside the panel: they can still ask for a change while the block is read again.
  const save = (next: Obj) => !reading && ed.edit(name, next);
  const withSections = (next: RawSection[]): Obj => ({ ...body, sections: withPageSectionsAt(body.sections, pv, next) });
  const saveSections = (next: RawSection[]) => save(withSections(next));
  // A change of the list on a phone, where a tap can miss: it can be taken back for some seconds (web/editor/focus.tsx).
  const undoing = (text: string, next: Obj) => {
    save(next);
    if (phone && !reading) notify({ text, undo: { block: name, before: body, after: next } });
  };
  const nameAt = (i: number) => (listed[i] ? sectionDisplayLabel(listed[i]!, raw?.[i], meta) : "");
  const at = (i: number) => (raw && parsed[i] ? { r: raw[i]!, p: parsed[i]! } : null);
  const replace = (i: number, next: RawSection) => raw && save(withSectionAt(body, pv, raw, i, next));
  const writeSection = (i: number, next: RawSection | null) => (next ? replace(i, next) : void toast.error(tr("content.thisChangeCantBeSaved")));
  const title = blockLabel(name, body);
  // Undo for "Remove all": the body as it was.
  const undoable = (message: string, before: Obj) => toast.success(message, { action: { label: tr("content.undo"), onClick: () => save(before) } });

  // SEO (the header's button opens it): the page's `seo` value. A section of its own (SeoV2…) gets its own form; otherwise the field in the page's form.
  const seoSchema = resolveSchema(typeof body.__resolveType === "string" ? body.__resolveType : "", meta)?.properties?.seo;
  const hasSeo = !!seoSchema || body.seo !== undefined;
  // The header's one variant control: the page's at the panel's root, the open section's inside it.
  const pageVariants = () => {
    if (!raw || !isPage) return null;
    const add = () => {
      const res = appendPageVariantSections(body.sections, raw, meta, true);
      if (!res) return void toast.error(tr("content.thisPagesSectionsCantHaveVariants"));
      save({ ...body, sections: res.sections });
      setVariant(pageVariantKey(name), res.newVariantIndex);
    };
    if (!pageMv) return <AddVariantPill onAdd={add} disabled={!ed.canWrite} />;
    return (
      <VariantPill
        readOnly={!ed.canWrite}
        entries={variantEntries(pageMv, decofile, meta)}
        active={pv}
        onSelect={(i) => setVariant(pageVariantKey(name), i)}
        onAdd={add}
        onManage={() => setScreen({ kind: "variants" })}
        onRemoveAll={() => {
          const keep = readVariantValue(pageMv.variants[Math.max(0, pickVariantToKeepIndex(pageMv))]);
          save({ ...body, sections: Array.isArray(keep) ? keep : [] });
          setVariant(pageVariantKey(name), 0);
          undoable(tr("content.pageVariantsRemoved"), body);
        }}
      />
    );
  };
  const sectionVariants = (i: number) => {
    const x = at(i);
    if (!x || x.p.isSavedBlock) return null;
    const mv = sectionMultivariate(x.r, x.p);
    const key = sectionVariantKey(name, pv, i);
    const sv = mv ? selectedSectionVariant(variants, name, pv, i, mv) : 0;
    const add = () => {
      const seed = mv ? readVariantValue(mv.variants[sv]) : undefined;
      const res = appendSectionVariant(x.r, x.p, isObj(seed) ? seed : undefined, meta, true);
      if (!res) return void toast.error(tr("content.thisSectionCantHaveVariants"));
      replace(i, res.section);
      setVariant(key, res.newVariantIndex);
    };
    if (!mv) return canAddSectionVariant(x.p) ? <AddVariantPill onAdd={add} disabled={!ed.canWrite} /> : null;
    return (
      <VariantPill
        readOnly={!ed.canWrite}
        entries={variantEntries(mv, decofile, meta)}
        active={sv}
        onSelect={(n) => setVariant(key, n)}
        onAdd={add}
        onManage={() => setScreen({ kind: "section", index: i, manage: true })}
        onRemoveAll={() => {
          const flat = flattenMultivariateSection(x.r, x.p, mv);
          if (!flat) return void toast.error(tr("content.thisSectionsVariantsCantBeRemoved"));
          replace(i, flat);
          setVariant(key, 0);
          undoable(tr("content.sectionVariantsRemoved"), body);
        }}
      />
    );
  };
  const control = drilled
    ? null
    : screen.kind === "list"
      ? (
          <>
            {pageVariants()}
            {isPage && hasSeo && <SeoPill title={seoTitle} onOpen={() => setScreen({ kind: "seo" })} />}
          </>
        )
      : screen.kind === "section" && !screen.manage && !sharedKey
        ? sectionVariants(screen.index)
        : null;
  const slot = control && <HeaderSlotPortal>{control}</HeaderSlotPortal>;

  // A section's form links to its fields only where a link opens it: the section's first variant.
  const linkable = (i: number, sv: number, form: ReactNode) =>
    sv === 0 ? (
      <LinkScopeProvider block={name} section={i}>
        {form}
      </LinkScopeProvider>
    ) : (
      form
    );
  const panel = (key: string, children: ReactNode) => (
    <FormPanel key={key} block={name} reads={reads}>
      {children}
    </FormPanel>
  );

  // A section's form; a shared (saved) section edits the saved block itself, as Studio's global mode does.
  if (screen.kind === "section" && raw && current) {
    const i = screen.index;
    if (sharedKey)
      return (
        <>
          <GlobalNote />
          {linkable(i, 0, <SavedBlockForm key={sharedKey} name={sharedKey} meta={meta} assetBase={assetBase} savedBlocks={savedBlocks} />)}
        </>
      );
    const r = raw[i]!;
    const mv = sectionMultivariate(r, current);
    if (mv) {
      const key = sectionVariantKey(name, pv, i);
      const sv = selectedSectionVariant(variants, name, pv, i, mv);
      const writeMv = (next: unknown) => writeSection(i, withSectionMultivariate(r, current, next));
      if (screen.manage)
        return (
          <ScrollArea className="min-h-0 flex-1 [&_[data-slot=scroll-area-viewport]>div]:!block">
            <VariantManager key={reads} listKey={`${name}#${pv}#${i}`} value={mv} index={sv} onIndex={(n) => setVariant(key, n)} onChange={writeMv} meta={meta} decofile={decofile} assetBase={assetBase} onSaveBlock={(k, b) => ed.edit(k, b)} />
          </ScrollArea>
        );
      // The picked variant's section (sectionFormOf): a saved block of its own, or a value in the page.
      const form = sectionFormOf(r, current, sv, decofile);
      return (
        <>
          {slot}
          {form.kind === "saved" && <GlobalNote />}
          {form.kind === "saved" ? (
            <SavedBlockForm key={`${name}#${pv}#${i}#${sv}#${form.key}`} name={form.key} meta={meta} assetBase={assetBase} savedBlocks={savedBlocks} />
          ) : (
            panel(`${name}#${pv}#${i}#${sv}`, linkable(i, sv, <BlockForm block={name} meta={meta} assetBase={assetBase} savedBlocks={savedBlocks} value={form.value} onChange={(next) => writeSection(i, form.toRaw(next))} />))
          )}
        </>
      );
    }
    const form = sectionFormOf(r, current, 0, decofile);
    if (form.kind === "saved") return null;
    return (
      <>
        {slot}
        {panel(`${name}#${pv}#${i}`, linkable(i, 0, <BlockForm block={name} meta={meta} assetBase={assetBase} savedBlocks={savedBlocks} value={form.value} onChange={(v) => writeSection(i, form.toRaw(v))} />))}
      </>
    );
  }

  // SEO: the page's `seo` value. A section of its own (SeoV2…) gets its own form; otherwise the field in the page's form.
  if (screen.kind === "seo" && hasSeo) {
    const seo = body.seo;
    const own = isObj(seo) && typeof seo.__resolveType === "string" && !!resolveSchema(seo.__resolveType, meta);
    return (
      <>
        {panel(
          `${name}#seo`,
          own ? (
            <BlockForm block={name} meta={meta} assetBase={assetBase} savedBlocks={savedBlocks} value={seo as Obj} onChange={(v) => save({ ...body, seo: v })} inherited={inherited} />
          ) : (
            <BlockForm block={name} meta={meta} assetBase={assetBase} savedBlocks={savedBlocks} value={body} onChange={save} only={["seo"]} />
          ),
        )}
      </>
    );
  }

  // The page's variants: Studio's list and rule editor around the page's variants block.
  if (screen.kind === "variants" && pageMv) {
    return (
      <ScrollArea className="min-h-0 flex-1 [&_[data-slot=scroll-area-viewport]>div]:!block">
        <VariantManager
          key={reads}
          listKey={name}
          value={pageMv}
          index={pv}
          onIndex={(n) => setVariant(pageVariantKey(name), n)}
          onChange={(next) => {
            if (!isObj(next) && !Array.isArray(next)) return void toast.error(tr("content.thisChangeCantBeSaved"));
            save({ ...body, sections: next });
            if (Array.isArray(next)) setScreen({ kind: "list" });
          }}
          meta={meta}
          decofile={decofile}
          assetBase={assetBase}
          onSaveBlock={(k, b) => ed.edit(k, b)}
        />
      </ScrollArea>
    );
  }

  // The page's own settings: name, path and the rest of its form, sections and SEO excluded (they have their own rows).
  if (screen.kind === "settings" || screen.kind === "seo" || !raw) {
    const page = isPage ? pagesOf(ed.index!, meta).find((p) => p.name === name) : undefined;
    return (
      <>
        {panel(
          `${name}#settings`,
          <div className="space-y-4">
            {page && (
              <PageHeaderInputs
                pageKey={name}
                initialName={String(body.name ?? title)}
                initialPath={String(body.path ?? page.path)}
                onFieldChange={(field, value) => save({ ...body, [field]: value })}
              />
            )}
            {(() => {
              const omit = ["sections", ...(raw && hasSeo ? ["seo"] : []), ...(page ? ["name", "path"] : [])];
              const props = resolveSchema(typeof body.__resolveType === "string" ? body.__resolveType : "", meta)?.properties ?? {};
              // A page with only name and path has nothing more: no "No editable fields" under them.
              if (page && !Object.keys(props).some((k) => !omit.includes(k) && !k.startsWith("__"))) return null;
              return <BlockForm block={name} meta={meta} assetBase={assetBase} savedBlocks={savedBlocks} value={body} onChange={save} omit={omit} />;
            })()}
          </div>,
        )}
      </>
    );
  }

  const Sections = phone ? PhoneSectionList : SectionList;
  return (
    <>
      {slot}
      <div className="flex min-h-0 flex-1 flex-col">
        <ScrollArea className="min-h-0 flex-1 [&_[data-slot=scroll-area-viewport]>div]:!block">
          <div key={reads} className={phone ? "px-[16px] pt-1 pb-3" : "py-2"}>
            <div className={phone ? undefined : "px-2"}>
              {!ed.canWrite && <ViewOnlyNotice className="mx-2 mb-2" />}
              {/* A page's settings are in its "⋯" menu; a block that is not a page keeps the row. */}
              {!isPage && (
                <button type="button" className={cn(editorRowClassName(), "w-full text-left")} onClick={() => setScreen({ kind: "settings" })}>
                  <Settings01 size={16} className="shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate text-sm">{tr("common.settings")}</span>
                  <ChevronRight size={14} className="shrink-0 text-muted-foreground" />
                </button>
              )}
              {/* A page lists its sections with no label, as Studio's page editor does; another block keeps the label. */}
              {!isPage && <p className="px-2 pt-4 pb-1.5 text-xs text-muted-foreground">{tr("common.sections")}</p>}
              <Sections
                listKey={name}
                rawSections={raw}
                sections={listed}
                meta={meta}
                decofile={listDecofile}
                selectedIndex={null}
                onSelect={(index) => {
                  reportSectionOpen({ source: "list", backend: EDITOR_BACKEND });
                  setScreen({ kind: "section", index });
                }}
                onReorder={(from, to) => undoing(tr("pill.moved", { name: nameAt(from) }), withSections(arrayMove([...raw], from, to)))}
                onDelete={(index) => undoing(tr("pill.removed", { name: nameAt(index) }), withSections(raw.filter((_, j) => j !== index)))}
                onDuplicate={(index) => {
                  const next = [...raw];
                  next.splice(index + 1, 0, cloneSection(raw[index]!));
                  saveSections(next);
                }}
                onMakeReusable={setReusable}
                onToggleHidden={(index) => {
                  const x = at(index);
                  const next = x && (x.p.isHidden ? showSection(x.r, true) : hideSection(x.r, meta));
                  if (next) undoing(tr(x.p.isHidden ? "pill.shown" : "pill.hid", { name: nameAt(index) }), withSectionAt(body, pv, raw, index, next));
                }}
                onAddVariant={(index) => {
                  const x = at(index);
                  const res = x && appendSectionVariant(x.r, x.p, undefined, meta, true);
                  if (!res) return void toast.error(tr("content.thisSectionCantHaveVariants"));
                  replace(index, res.section);
                  setVariant(sectionVariantKey(name, pv, index), res.newVariantIndex);
                  setScreen({ kind: "section", index });
                }}
                onDetach={(index) => {
                  const x = at(index);
                  const un = x?.p.isSavedBlock ? unwrapSection(x.r, x.p, decofile, true) : null;
                  if (!x || !un?.data) return;
                  const { name: _n, ...inline } = un.data as Obj;
                  replace(index, (x.p.isLazy ? { ...x.r, section: inline } : inline) as RawSection);
                }}
                onAddSection={() => setAdding(true)}
                onCopyLink={linkOf ? (index) => copyLink(linkOf({ block: name, section: index })) : undefined}
                readOnly={!ed.canWrite}
                markOf={(index) => {
                  const others = inSections.get(index);
                  return others && <SectionPeople others={others} />;
                }}
              />
            </div>
          </div>
        </ScrollArea>
        {phone && ed.canWrite && (
          <div className="pill-scale shrink-0 px-4 pt-2 pb-4">
            {notice ? (
              <Notice />
            ) : (
              <BigButton quiet onClick={() => setAdding(true)}>
                <Plus size={20} /> {tr("sectionsEditor.sectionList.addSectionButton")}
              </BigButton>
            )}
          </div>
        )}
        {!phone && ed.canWrite && <div className="flex shrink-0 items-center gap-1.5 border-t p-2">
          <AddSectionButton canAddSection onAddSection={() => setAdding(true)} className="flex-1" />
        </div>}
      </div>
      <AddSectionModal
        open={adding && !reading}
        onOpenChange={setAdding}
        meta={meta}
        decofile={decofile}
        previewBaseUrl={null}
        frame={
          phone
            ? ({ search, grid }) => (
                <PillOver open={adding && !reading} onClose={() => setAdding(false)} title={tr("sectionsEditor.addSectionModal.title")} back={{ label: tr("common.sections"), go: () => setAdding(false) }} size="form" bare>
                  <div className="shrink-0 px-4">{search}</div>
                  {grid}
                </PillOver>
              )
            : undefined
        }
        onSelect={(entry) => {
          const at = newSectionIndex(parsed);
          saveSections([...raw.slice(0, at), { __resolveType: entry.resolveType } as RawSection, ...raw.slice(at)]);
          setAdding(false);
          setScreen({ kind: "section", index: at });
        }}
      />
      <MakeReusableModal
        open={reusable !== null && !reading}
        onOpenChange={(v) => !v && setReusable(null)}
        defaultBlockId={reusable !== null ? suggestBlockId(parsed[reusable]?.label ?? "") : ""}
        onSubmit={(blockId) => {
          const x = reusable !== null ? at(reusable) : null;
          if (!x || reusable === null) return;
          const problem = validateBlockId(blockId, decofile, meta);
          if (problem) return void toast.error(problem);
          const un = unwrapSection(x.r, x.p, decofile, true);
          if (!un) return void toast.error(tr("content.thisSectionCantBeSavedAs"));
          ed.edit(blockId, { ...(un.data as Obj), name: blockId });
          replace(reusable, { __resolveType: blockId } as RawSection);
          setReusable(null);
        }}
      />
    </>
  );
}

/** The Form | JSON tabs at the top of the Content editor column: JSON puts the block's JSON editor in place of the form. */
export function PaneTabs({ json, onChange }: { json: boolean; onChange(json: boolean): void }) {
  return (
    <Tabs variant="underline" value={json ? "json" : "form"} onValueChange={(v) => onChange(v === "json")} className="shrink-0 border-b border-border px-3">
      <TabsList variant="underline">
        <TabsTrigger variant="underline" value="form" className="gap-1.5">
          <List size={14} /> {tr("content.form")}
        </TabsTrigger>
        <TabsTrigger variant="underline" value="json" className="gap-1.5">
          <Code01 size={14} /> JSON
        </TabsTrigger>
      </TabsList>
    </Tabs>
  );
}

const PANE_MODES: { mode: PaneMode; label: string; icon: typeof List }[] = [
  { mode: "none", get label() {
      return tr("content.hideTheEditor");
    }, icon: EyeOff },
  { mode: "form", get label() {
      return tr("content.form");
    }, icon: List },
  { mode: "json", label: "JSON", icon: Code01 },
];

/** The editor's tri-state at the top bar's left: hidden (preview full width), Form or JSON; icon-only, 28px tall. */
export function PaneToggle({ mode, onChange }: { mode: PaneMode; onChange(mode: PaneMode): void }) {
  return (
    <div role="radiogroup" aria-label="Editor" className="flex h-7 shrink-0 items-center rounded-md bg-muted p-0.5">
      {PANE_MODES.map(({ mode: m, label, icon: Icon }) => (
        <Tooltip key={m}>
          <TooltipTrigger asChild>
            <button
              type="button"
              role="radio"
              aria-checked={mode === m}
              aria-label={label}
              onClick={() => onChange(m)}
              className={cn(
                "inline-flex size-6 items-center justify-center rounded-[5px] transition-colors",
                mode === m ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon size={14} />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{label}</TooltipContent>
        </Tooltip>
      ))}
    </div>
  );
}

/** The preview sizes, as in Studio's preview: desktop and the newest iPhone (iPhone 18 Pro, 402×874 points). Desktop
 * is the legacy admin's (v7) 1280px layout, scaled down to the panel's width and filling its height (see desktopFit), so
 * a narrow panel never shows the site's tablet or mobile layout; the phone renders at its real size, scaled down to fit. */
export type Viewport = "desktop" | "mobile";
const VIEWPORTS: Record<Viewport, { label: string; icon: typeof Monitor01; size?: { w: number; h: number } }> = {
  desktop: { get label() {
      return tr("content.desktop1280px");
    }, icon: Laptop01 },
  mobile: { get label() {
      return tr("content.iphone18Pro402874");
    }, icon: Phone01, size: { w: 402, h: 874 } },
};

/** The desktop width, as the legacy admin (v7) and Studio's preview render it. */
export const DESKTOP_WIDTH = 1280;

/** Desktop in a panel of `room`: the page lays out at DESKTOP_WIDTH and is scaled down (transform-origin top left)
 * to the panel's width, as tall as the panel over the scale so it fills it and scrolls inside. A panel at least as wide
 * never scales up: the page just takes the panel's natural size. */
export function desktopFit(room: { w: number; h: number }, width = DESKTOP_WIDTH): { scale: number; w: number; h: number } | null {
  if (!room.w || !room.h || room.w >= width) return null;
  const scale = room.w / width;
  return { scale, w: width, h: room.h / scale };
}

/** The desktop preview, scaled by `fit` or at the panel's natural size (scale 1) without one. The same elements either
 * way: a different tree would remount the iframe, and a remounted iframe loads its page again (on open, when the panel
 * is first measured, and whenever the panel crosses DESKTOP_WIDTH: the editor hidden or shown, a window resize).
 * `full`: on a phone, from edge to edge; there `mobile` is the page at the phone's own width, with no drawing of a phone. */
export function DesktopFrame({ fit, full, children }: { fit: ReturnType<typeof desktopFit>; full?: "desktop" | "mobile"; children: ReactNode }) {
  return (
    // The wireframe runs inside the frame, in its own coordinates, so its outlines and clicks scale with the page.
    <div className={fit ? cn("absolute overflow-hidden", full ? "inset-0" : "inset-2") : cn("size-full", full === "mobile" && "max-w-[430px]")} data-testid={fit ? "preview-desktop-fit" : undefined}>
      <div className="origin-top-left" style={fit ? { width: fit.w, height: fit.h, transform: `scale(${fit.scale})` } : { width: "100%", height: "100%" }}>
        {children}
      </div>
    </div>
  );
}

/** One preview frame: what it loads, and its React key (a new key is a new document). */
export type PreviewFrame = { url: string; key: string; of?: PreviewOf };
/** The page a frame was asked for: its block (null: not known yet) and its path. The address alone can't tell. */
export type PreviewOf = { page: string | null; path: string };
/** Whether `frame` was loaded for the page that is `open`. */
export const isFrameOf = (frame: PreviewFrame | null, open: PreviewOf): boolean =>
  !!frame?.of && frame.of.path === open.path && (frame.of.page === null || frame.of.page === open.page);
/** The frame on screen, and the one loading behind it (it replaces the shown one once loaded). */
export type PreviewFrames = { shown: PreviewFrame | null; incoming: PreviewFrame | null };
/** A frame that never says it loaded still replaces the shown one after this long. */
export const INCOMING_FRAME_TIMEOUT_MS = 15_000;

/** Ask for `want`: shown at once when nothing is, else loaded behind the shown frame (a newer ask replaces it). */
export function requestFrame(f: PreviewFrames, want: PreviewFrame | null): PreviewFrames {
  if (!want) return { shown: null, incoming: null };
  if (!f.shown) return { shown: want, incoming: null };
  if (want.key === f.shown.key) return f.incoming ? { shown: f.shown, incoming: null } : f;
  if (want.key === f.incoming?.key) return f;
  return { shown: f.shown, incoming: want };
}

/** The incoming frame loaded: it is the shown one now. */
export function promoteFrame(f: PreviewFrames): PreviewFrames {
  return f.incoming ? { shown: f.incoming, incoming: null } : f;
}

/**
 * The `preview_load` flow of one preview (perf.ts `previewLoadTracker`): asked for once a frame is shown, ended by the
 * first load of ANY of its frames. Its address can change before the first frame loads (an edit, a variant): the
 * frame loading behind it then comes on screen first, and its load is the preview's first load, not a timeout. Its
 * deco:ready counts from any of `frames` too. Returns what the frames' `load` (true) and `error` (false) call, and
 * `final`: the preview shows the page asked for (`final_ms`).
 */
export function usePreviewLoadFlow(
  shown: boolean,
  frames: () => readonly (Window | null | undefined)[],
  props: () => EditorFlowProps,
  opts?: PreviewLoadOpts,
): { loaded: (ok: boolean) => void; final: (at?: number, step?: PreviewFinalStep | null) => void; again: (extra: EditorFlowProps) => void } {
  const [t, setT] = useState(() => previewLoadTracker(props, opts));
  const framesNow = useRef(frames);
  framesNow.current = frames;
  const propsNow = useRef(props);
  propsNow.current = props;
  useEffect(() => {
    const listen = (e: MessageEvent) => {
      if ((e.data as { type?: unknown } | null)?.type !== CHANNEL_MESSAGE.ready || !e.source) return;
      if (framesNow.current().includes(e.source as Window)) t.ready();
    };
    window.addEventListener("message", listen);
    return () => {
      window.removeEventListener("message", listen);
      t.dispose();
    };
  }, [t]);
  useEffect(() => {
    if (shown) t.requested();
  }, [shown, t]);
  // `again`: a new flow (a new row) from now on, with `extra` (the automatic retry's `retried: true`). The one before
  // already sent its outcome, or sends it as it is (perf.ts `dispose`).
  return { loaded: t.loaded, final: t.final, again: (extra) => setT(previewLoadTracker(() => ({ ...propsNow.current(), ...extra }), opts)) };
}

/** Past this the pending bar goes away even if nothing said the preview is done (a load or swap that never reports). */
export const PREVIEW_BUSY_TIMEOUT_MS = 15_000;


/**
 * What the preview does when its address becomes `src`, `asked` being the address the frame was last asked to show
 * (its load, or an HTML swap): nothing when it is the same; else an HTML swap when it is the same page, and otherwise
 * (no swap, or another page) a reload when the frame's own src is already `src` (a swap moved it away: a variant
 * picked and then picked back), or a load of `src`. Before, an address back to the frame's src did nothing, so the
 * preview kept the variant swapped in last.
 */
export function previewAddressStep(asked: string | null | undefined, src: string | null | undefined, frameSrc: string | null | undefined): { swap: boolean; otherwise: "reload" | "load" } | null {
  if (!src || src === asked) return null;
  const samePage = !!asked && new URL(src).pathname === new URL(asked).pathname;
  return { swap: samePage, otherwise: src === frameSrc ? "reload" : "load" };
}

/** A new pointer this soon after a save ended is the save's (RUM's own grouping of `preview_render` uses 3 s too). */
export const SAVE_TRIGGER_MS = 3_000;

/** Whether a new pointer now is a save's: one is running, or one ended at most SAVE_TRIGGER_MS ago. */
export function fromSaveNow(save: SaveState, now = Date.now()): boolean {
  return save.kind === "saving" || (save.kind === "saved" && now - save.at <= SAVE_TRIGGER_MS);
}

/**
 * How long the pointer recorded after this tab's own publish (`EditorState.ownPublishPointer`) counts. The store records
 * it as the read answers and shows it in the same render, so the preview sees it at once; this only bounds a record
 * that nothing used (a safety: a pointer never comes back once the draft moved on).
 */
export const OWN_PUBLISH_TRIGGER_MS = 5_000;

/**
 * Whether `src` carries the very pointer that the read after this tab's own publish brought (`own`, null: none),
 * recorded at most OWN_PUBLISH_TRIGGER_MS ago. That pointer is live over the draft the publish emptied: the same content
 * as the frame shows, so the preview does not swap it in (a swap there waited on the site's cold draft render, and often
 * hung until the bar's timeout and a reload).
 */
export function isOwnPublishPointer(own: { pointer: string; at: number } | null, src: string, now = Date.now()): boolean {
  if (!own || now < own.at || now - own.at > OWN_PUBLISH_TRIGGER_MS) return false;
  const at = own.pointer.lastIndexOf("@");
  const version = at > 0 ? own.pointer.slice(at + 1) : null;
  return !!version && draftParts(src)?.version === version;
}

/** The `__draft` pointer of a preview address split in its location (variants included) and its version. */
function draftParts(url: string): { location: string; version: string } | null {
  try {
    const pointer = new URL(url).searchParams.get("__draft");
    const at = pointer ? pointer.lastIndexOf("@") : -1;
    return pointer && at > 0 ? { location: pointer.slice(0, at), version: pointer.slice(at + 1) } : null;
  } catch {
    return null;
  }
}

/** Whether `next` is `prev` with only its draft version moved: the same page, query and location (variants included). */
export function onlyDraftVersionMoved(prev: string, next: string): boolean {
  const a = draftParts(prev);
  const b = draftParts(next);
  if (!a || !b || a.location !== b.location || a.version === b.version) return false;
  const rest = (url: string) => {
    const u = new URL(url);
    u.searchParams.delete("__draft");
    return u.toString();
  };
  return rest(prev) === rest(next);
}

/**
 * What asked the preview for an HTML swap from `prev` to `next` (the `trigger` of `preview_render`): a new draft
 * version right after a save (`save`) or without one (`pointer`: a publish, a refresh that read another person's
 * change), the same version with other forced variants (`variant`), or anything else (`other`).
 */
export function swapTrigger(prev: string, next: string, fromSave: boolean): "save" | "variant" | "pointer" | "other" {
  const a = draftParts(prev);
  const b = draftParts(next);
  if (!a || !b) return "other";
  if (a.version !== b.version) return fromSave ? "save" : "pointer";
  return a.location !== b.location ? "variant" : "other";
}

/**
 * The bar gave up (PREVIEW_BUSY_TIMEOUT_MS) on an HTML swap that started in the page and never ended (the page's fetch
 * of the new draft, its stylesheets or its own router hung): the frame then still shows the content from before the
 * save, and nothing else brings it. Reload it, as for a failed swap, unless a frame with the address asked for is
 * already loading behind it (restarting it would only lose its progress).
 */
export function reloadAfterStuckSwap(s: { swapPending: boolean; src: string | null; incomingUrl: string | null }): boolean {
  return s.swapPending && !!s.src && s.incomingUrl !== s.src;
}

/** Whether the preview is pending (Studio's progress bar): a save in flight, an HTML swap asked for and not yet ended,
 * a frame loading behind the shown one, or the shown frame's first load. A failed save is not pending. */
export function previewBusy(s: { saving: boolean; swapping: boolean; frames: PreviewFrames; loadedKey: string | null }): boolean {
  return s.saving || s.swapping || !!s.frames.incoming || (!!s.frames.shown && s.frames.shown.key !== s.loadedKey);
}

/** The frames that answered: they loaded, or their page said deco:ready (its HTML arrived; images may still load).
 * Only the last few keys: older frames are gone. */
export function withAnswer(answered: readonly string[], key: string | null | undefined): readonly string[] {
  return !key || answered.includes(key) ? answered : [...answered, key].slice(-4);
}

/**
 * Whether the site did not respond: the shown frame did not answer in `timeoutMs` (when the bar gives up too) since it
 * was asked for, on screen or behind another frame. The frame keeps loading, so a late answer ends this. A frame
 * loading behind the shown one (an edit, a reload) hides it until that one is late too.
 *
 * `noChannel`: the shown frame loaded (its `load` fired: the page is there) but its page did not say deco:ready in
 * `graceMs` (the `no_channel` of `preview_load`, perf.ts): it does not talk to the editor (not a v8 page with the
 * editor's integration, or it does not trust this editor's address). A late deco:ready ends it. `dismiss` hides it for
 * the shown frame only: a reload, a new frame or Try again shows it again if that page does not connect either.
 *
 * `auto`: the first silent page of a `target` (perf.ts: these often answer in under a second, a transient error page
 * or a draft preview still starting, and a reload connects) is loaded again by itself once, `delayMs` after the grace,
 * with no message. Only if that page is silent too does `noChannel` show. One automatic retry per target: a new
 * target (another draft, site or page) gets its own. A page that never loads (`noResponse`) is not retried, and no retry
 * starts while a new frame loads behind the silent one.
 */
export function usePreviewNoResponse(
  frames: PreviewFrames,
  windows: () => { shown?: Window | null; incoming?: Window | null },
  timeoutMs = PREVIEW_BUSY_TIMEOUT_MS,
  graceMs = PREVIEW_READY_GRACE_MS,
  auto?: { target: string; retry: () => void; delayMs?: number },
) {
  const [answered, setAnswered] = useState<readonly string[]>([]);
  // The frames whose page said deco:ready (an `answer` may be only a load).
  const [ready, setReady] = useState<readonly string[]>([]);
  const [silent, setSilent] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [late, setLate] = useState<string | null>(null);
  const askedAt = useRef(new Map<string, number>());
  const now = useRef({ frames, windows });
  now.current = { frames, windows };
  const answer = (key: string | null | undefined) => setAnswered((a) => withAnswer(a, key));
  useEffect(() => {
    const listen = (e: MessageEvent) => {
      if ((e.data as { type?: unknown } | null)?.type !== CHANNEL_MESSAGE.ready || !e.source) return;
      const { frames: f, windows: w } = now.current;
      const key = e.source === w().shown ? f.shown?.key : e.source === w().incoming ? f.incoming?.key : null;
      answer(key);
      setReady((r) => withAnswer(r, key));
    };
    window.addEventListener("message", listen);
    return () => window.removeEventListener("message", listen);
  }, []);
  const shown = frames.shown?.key ?? null;
  const incoming = frames.incoming?.key ?? null;
  // The newest frame: the one that can still bring the page asked for.
  const newest = incoming ?? shown;
  useEffect(() => {
    const at = performance.now();
    askedAt.current = new Map([shown, incoming].flatMap((k) => (k ? [[k, askedAt.current.get(k) ?? at] as const] : [])));
    if (!newest) return;
    const t = setTimeout(() => setLate(newest), Math.max(0, askedAt.current.get(newest)! + timeoutMs - at));
    return () => clearTimeout(t);
  }, [shown, incoming, timeoutMs]); // eslint-disable-line react-hooks/exhaustive-deps
  const shownLoaded = !!shown && answered.includes(shown);
  const shownReady = !!shown && ready.includes(shown);
  useEffect(() => {
    if (!shown || !shownLoaded || shownReady) return;
    const t = setTimeout(() => setSilent(shown), graceMs);
    return () => clearTimeout(t);
  }, [shown, shownLoaded, shownReady, graceMs]);
  const noResponse = !!shown && late === newest && !answered.includes(shown);
  const quiet = !noResponse && !!shown && silent === shown && !shownReady;
  // The target whose silent page was already loaded again by itself.
  const [retriedFor, setRetriedFor] = useState<string | null>(null);
  const target = auto?.target ?? null;
  const willRetry = target !== null && retriedFor !== target;
  const autoNow = useRef(auto);
  autoNow.current = auto;
  // Not while another frame loads behind the silent one: `target` is already that frame's page, and a retry would blank
  // it and restart its load. Once it comes on screen, its own silence (if any) starts its own retry.
  useEffect(() => {
    if (!quiet || !willRetry || incoming) return;
    const t = setTimeout(() => {
      setRetriedFor(target);
      autoNow.current?.retry();
    }, autoNow.current?.delayMs ?? PREVIEW_AUTO_RETRY_MS);
    return () => clearTimeout(t);
  }, [quiet, willRetry, shown, incoming, target]);
  const dismiss = () => setDismissed(now.current.frames.shown?.key ?? null);
  return { answer, dismiss, noResponse, noChannel: quiet && !willRetry && dismissed !== shown };
}

/** After the grace of a silent page (`usePreviewNoResponse`), the wait before its one automatic retry. */
export const PREVIEW_AUTO_RETRY_MS = 2_000;

/** What the automatic retry of a silent page counts once for: the preview's site, page and draft; not the draft
 * version (a save) or the variants of the address. */
export function previewRetryTarget(src: string, draft: string | null): string {
  try {
    const u = new URL(src);
    return [u.origin + u.pathname, draftParts(src)?.location ?? "", draft ?? ""].join("\n");
  } catch {
    return [src, draft ?? ""].join("\n");
  }
}

/** Over the blank frame, at the panel's own scale (the frame inside is scaled down). */
function PreviewNoResponse({ onRetry, className, style }: { onRetry(): void; className?: string; style?: CSSProperties }) {
  return (
    <div role="status" data-testid="preview-no-response" className={cn("absolute z-10 flex overflow-auto bg-background", className)} style={style}>
      <Empty kind="error" title={tr("content.siteDidNotRespond")} body={tr("content.siteDidNotRespondBody")} actions={[{ label: tr("form.tryAgain"), onClick: onRetry }]} />
    </div>
  );
}

/** Over the top of a page that loaded but does not talk to the editor: the page stays readable under it. */
export function PreviewNoChannel({ onRetry, onDismiss }: { onRetry(): void; onDismiss(): void }) {
  return (
    <div role="status" data-testid="preview-no-channel" className="absolute inset-x-2 top-2 z-10 flex items-start rounded-lg border border-border bg-background shadow-sm">
      <Empty kind="error" size="inline" className="min-w-0 flex-1" title={tr("content.pageDidNotConnect")} body={tr("content.pageDidNotConnectBody")} actions={[{ label: tr("form.tryAgain"), onClick: onRetry }]} />
      <Button variant="ghost" size="icon-sm" className="m-2 shrink-0" aria-label={tr("content.hidePageDidNotConnect")} onClick={onDismiss}>
        <XClose className="size-4" />
      </Button>
    </div>
  );
}

/** How long the bar stays after the preview stops being pending: one edit's steps (save, then swap or reload) leave
 * short gaps between them, and the bar must run through them as one, never restarting its ramp. */
export const PREVIEW_BAR_GRACE_MS = 600;
/** A save that ended waits this long at most for the draft's new pointer (a Studio without cms.draft reads it after). */
export const PREVIEW_POINTER_WAIT_MS = 5_000;

/** The bar's state: on, and since when the preview is no longer pending (null while it is). */
export type BarState = { on: boolean; idleSince: number | null };
/** One step of the bar: on as soon as the preview is pending, off only after it stayed idle for the grace period. */
export function stepBar(s: BarState, busy: boolean, now: number, grace = PREVIEW_BAR_GRACE_MS): BarState {
  if (busy) return s.on && s.idleSince === null ? s : { on: true, idleSince: null };
  if (!s.on) return s;
  const since = s.idleSince ?? now;
  return now - since >= grace ? { on: false, idleSince: null } : since === s.idleSince ? s : { on: true, idleSince: since };
}

/** Whether the bar is on, for a preview that is `pending` or not. The idle time and its end come from one reading of the
 * clock: a second one in the timer can fall short of the grace (React runs an updater later than the effect that sets
 * it), and with no other timer the bar, "Saving…" and the disabled Publish stayed until the next edit. */
export function usePreviewBar(pending: boolean): boolean {
  const [bar, setBar] = useState<BarState>({ on: false, idleSince: null });
  useEffect(() => {
    const now = Date.now();
    setBar((b) => stepBar(b, pending, now));
    if (pending) return;
    const t = setTimeout(() => setBar((b) => stepBar(b, false, now + PREVIEW_BAR_GRACE_MS)), PREVIEW_BAR_GRACE_MS);
    return () => clearTimeout(t);
  }, [pending]);
  return bar.on;
}

/** Studio's preview pending bar (apps/web/src/components/sandbox/preview/preview-progress-bar.tsx): a thin brand-lime
 * ramp at the top of the preview, over the page and out of the layout. */
export function PreviewProgressBar() {
  return (
    <div
      role="progressbar"
      aria-label={tr("content.loadingThePreview")}
      aria-busy="true"
      data-testid="preview-progress"
      className="pointer-events-none absolute inset-x-0 top-0 z-40 h-0.5 overflow-hidden"
    >
      <div className="absolute inset-y-0 left-0 rounded-r-full bg-brand shadow-[0_0_2px] shadow-brand/30 animate-preview-ramp" />
    </div>
  );
}

/** The site on the current draft (`?__draft=<pointer>`); it reloads after each save, when the pointer moves. The top bar
 * holds its controls (size, reload, open). */
export type WireSections = { labels: string[]; kinds: WireframeSectionKind[]; keys: (string[] | null)[] };

/** The preview's frames for the page's own editor: each window, at the origin of the address it loaded. */
export function editFrames(pairs: [HTMLIFrameElement | null, PreviewFrame | null][]): EditFrame[] {
  const out: EditFrame[] = [];
  for (const [el, frame] of pairs) {
    const win = el?.contentWindow;
    if (!win || !frame) continue;
    try {
      out.push({ window: win, origin: new URL(frame.url).origin });
    } catch {
      // An address that is not a URL: nothing there to trust.
    }
  }
  return out;
}

/** The draft preview. A v8 page that trusts our origin loads Studio's modules from us through its Studio channel: the
 * wireframe (outlines on hover; a click picks the section; the page scrolls to the section picked in the panel) and
 * the HTML swap (a save shows in place, without reloading the frame). A page without the channel just loads. */
export function DraftPreview({
  path,
  page = null,
  nonce = 0,
  viewport = "desktop",
  sections = null,
  editing = false,
  focus = null,
  variants = NO_VARIANTS,
  onPick,
  onLink,
  edit = null,
  variantsPending = false,
  phone = null,
  arrived = null,
}: {
  path: string;
  /** The section that a link opened: the page scrolls to it and outlines it for a moment, once it is there. */
  arrived?: { section: number } | null;
  /** The open page's block name (RUM's `preview_load` and `preview_render` say which page); null: none. */
  page?: string | null;
  /** The page's variants are not known yet (its block has not arrived): `variants` may still change. */
  variantsPending?: boolean;
  /** The selected section for the page's own editor (preview-edit.tsx); null: none. */
  edit?: PreviewEditState;
  /** Variants the preview shows whatever their rules (the ones the panel edits). */
  variants?: readonly ForcedVariant[];
  nonce?: number;
  viewport?: Viewport;
  sections?: WireSections | null;
  editing?: boolean;
  focus?: number | null;
  onPick?(index: number): void;
  /** A link clicked in the page, to follow: the page itself stayed where it was. */
  onLink?(href: string): void;
  /** Focus mode: the page fills the screen under the pill. While editing, every section has an outline with its name
   * (`names`). `foot`: how much of the page's foot is covered, so its last section can scroll above it. */
  phone?: { names: string[] | null; foot: number } | null;
}) {
  const ed = useEditor();
  const src = withForcedVariants(ed.previewOf(path), variants);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const incomingRef = useRef<HTMLIFrameElement | null>(null);
  // What the frame loaded; a save that HTML swap shows keeps it (the new draft pointer goes to the swap instead).
  const [frameSrc, setFrameSrc] = useState(src);
  const asking = useRef(src);
  const [reloads, setReloads] = useState(0);
  const live = useRef({ src, sections, editing, focus, onPick, onLink, viewport, variantsPending, path, page });
  live.current = { src, sections, editing, focus, onPick, onLink, viewport, variantsPending, path, page };
  // Whether an earlier preview of this tab came before this one, and what changed since (perf.ts previewMount).
  const draftName = ed.draft?.name ?? null;
  const [mount] = useState(() => previewMount({ draft: draftName, page }));
  useEffect(mount.on, [mount]);
  const draftNow = useRef(draftName);
  draftNow.current = draftName;
  const openPage = (): PreviewOf => ({ page: live.current.page ?? null, path: live.current.path });
  const hostRef = useRef<StudioChannelHost | null>(null);
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const [room, setRoom] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = box;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => e && setRoom({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [box]);
  const fit = viewport === "desktop" ? desktopFit(room) : null;
  /** The section that the page's own editor edits now (preview-edit.tsx). */
  const editingRef = useRef<() => number | null>(() => null);
  // An HTML swap asked for and not yet ended (or failed: the reload that follows takes over).
  const [swapping, setSwapping] = useState(false);
  // The shown frame's key once its document loaded.
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  // The address on screen and since when: a frame's load (the one shown, or the one behind it once it comes on screen)
  // or an HTML swap's end. `preview_load`'s `final_ms` is when it is the address asked for, its variants known.
  // `step`: how it came on screen (`final_step`): the preview's first frame load, a later one, or a swap.
  const onScreen = useRef<{ url: string; at: number; step: PreviewFinalStep } | null>(null);
  const loadFlow = useRef<{ final: (at?: number, step?: PreviewFinalStep | null) => void } | null>(null);
  const swapTo = useRef<string | null>(null);
  // Frame loads (and load errors) so far: the first one is the preview's first load.
  const frameLoads = useRef(0);
  // The own publish's pointer the preview did not swap in: the address it kept from (`from`) shows the same as the new
  // one (`to`), so a load or swap of `from` that ends later is `to` on screen.
  const kept = useRef<{ from: string; to: string } | null>(null);
  const settled = () => {
    const now = onScreen.current;
    if (now && !live.current.variantsPending && now.url === live.current.src) loadFlow.current?.final(now.at, now.step);
  };
  const showing = (shown: string | null | undefined, step: PreviewFinalStep) => {
    const url = shown && shown === kept.current?.from ? kept.current.to : shown;
    if (!url) return;
    onScreen.current = { url, at: performance.now(), step };
    mount.shows({ draft: draftNow.current, page: live.current.page });
    settled();
  };
  /** A frame loaded (or failed to): the first one is the preview's first load. */
  const loadStep = (): PreviewFinalStep => (frameLoads.current++ === 0 ? "first_load" : "reload");
  const flowProps = () => ({ surface: "draft", backend: EDITOR_BACKEND, viewport: live.current.viewport });
  // The `preview_render` flow (perf.ts): the HTML swap asked last.
  const [render] = useState(() => previewRenderTracker(flowProps));
  const arriving = useRef<number | null>(null);
  const sync = () => {
    const host = hostRef.current;
    if (!host) return;
    const { sections: wire, editing: on } = live.current;
    if (wire) host.wireframe({ type: "wireframe:sections", ...wire });
    host.wireframe({ type: on && wire ? "wireframe:activate" : "wireframe:deactivate" });
    syncPhone.current();
    if (wire && arriving.current !== null) {
      // To each document that says it is ready (the page loads again when its variants arrive), until one says it landed.
      host.wireframe({ type: "wireframe:scroll-to", sectionIndex: arriving.current, flash: true });
    }
  };
  useEffect(() => {
    arriving.current = arrived?.section ?? null;
    if (arrived) sync();
  }, [arrived]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    // Inside Studio's sandboxed app iframe location.origin is "null": new URL() on it threw here and React unmounted
    // the whole app (a blank page). Without a usable origin the preview runs without the wireframe and HTML swap.
    const studioOrigin = studioModulesOrigin();
    if (!studioOrigin) return;
    const host = new StudioChannelHost({
      studioOrigin,
      build: process.env.EDITOR_BUILD ?? "",
      // The newest document: a frame loading behind the shown one says deco:ready first, so its modules load.
      frame: () => (incomingRef.current ?? frameRef.current)?.contentWindow ?? null,
      // The person still uses the page on screen meanwhile: its taps select, and it gets the outlines. Not when another
      // page was opened: its sections are not the ones of the form.
      shown: () => (isFrameOf(framesNow.current.shown, openPage()) ? (frameRef.current?.contentWindow ?? null) : null),
      onWireframeReady: sync,
      onWireframe: (m, old) => {
        const { focus: open, onPick: pick, onLink: follow, sections: wire } = live.current;
        // The page from before a delete, a move or another variant: its section with this index can be another one.
        if (old && (m.type === "wireframe:select" || m.type === "wireframe:link") && m.sectionIndex !== null && !(m.manifestKey && wire?.keys[m.sectionIndex]?.includes(m.manifestKey))) return;
        if (m.type === "wireframe:hover") return;
        if (m.type === "wireframe:landed") {
          if (arriving.current === m.sectionIndex) arriving.current = null;
          return;
        }
        // The page edits the open section itself: a click on a link in it is the person editing its text, not leaving.
        if (m.type === "wireframe:link" && m.sectionIndex !== null && m.sectionIndex === open && editingRef.current() === open) return;
        // Banners and cards are links as a whole: the first click selects their section, a click in the open one follows.
        if (m.type === "wireframe:link" && (m.sectionIndex === null || m.sectionIndex === open)) follow?.(m.href);
        else if (m.sectionIndex !== null) pick?.(m.sectionIndex);
      },
      onSwapEnd: (info) => {
        render.ended("ok", swapEndProps(info));
        setSwapping(false);
        showing(swapTo.current, "swap");
      },
      onSwapFailed: (reason, info) => {
        render.ended("error", { ...swapEndProps(info), error_kind: reason, frame_loading: !!framesNow.current.incoming });
        setSwapping(false);
        setFrameSrc(live.current.src);
        setReloads((n) => n + 1);
      },
      onLateStart: (ms) => render.lateStart(ms),
    });
    hostRef.current = host;
    const listen = (e: MessageEvent) => void host.handle(e);
    window.addEventListener("message", listen);
    return () => {
      window.removeEventListener("message", listen);
      const progress = host.swapProgress;
      host.dispose();
      hostRef.current = null;
      render.dispose(swapStageProps(progress));
    };
  }, []);
  useEffect(sync, [sections, editing]);
  // Before the scroll to the section: the room under the page must be there first.
  const names = editing && sections && phone?.names ? phone.names : null;
  const outlined = names ? names.join("\n") : null;
  const foot = phone ? Math.round(phone.foot / (fit?.scale ?? 1)) : null;
  const hadPhone = useRef(false);
  const syncPhone = useRef(() => {});
  syncPhone.current = () => {
    // Back on a wide screen: the outlines and the room go once; a page that never had them gets nothing.
    if (foot === null && !hadPhone.current) return;
    hadPhone.current = foot !== null;
    hostRef.current?.wireframe({ type: "wireframe:inset", bottom: foot ?? 0 });
    hostRef.current?.wireframe({ type: "wireframe:outlines", names, selected: focus, scale: fit?.scale ?? 1 });
  };
  useEffect(() => syncPhone.current(), [foot, outlined, focus, fit?.scale]);
  useEffect(() => {
    // The section of a link: `sync` scrolls to it, with its outline. Another one ends that.
    if (focus === null || arriving.current === focus) return;
    arriving.current = null;
    hostRef.current?.wireframe({ type: "wireframe:scroll-to", sectionIndex: focus });
  }, [focus]);
  // A new draft pointer for the same page (a save) or a variant picked: HTML swap shows it in place when the page has
  // it; anything else loads. `asking`: the address the frame was last asked to show (its load or a swap), so a variant
  // picked back after a swap is shown again (the frame's own src is still the one it loaded).
  useEffect(() => {
    const prev = asking.current;
    const step = previewAddressStep(prev, src, frameSrc);
    if (!step || !src) return;
    asking.current = src;
    const host = hostRef.current;
    const trigger = prev ? swapTrigger(prev, src, fromSaveNow(ed.save)) : "other";
    // The very pointer the read after this tab's own publish brought, on the same page: the frame already shows that
    // content (what it showed, now live, over an emptied draft). Nothing to swap or load; the next change starts from
    // this address. A save's pointer (`save`), a variant (also one picked with the pointer in the same render), and any
    // other pointer still go to the page as before.
    if (step.swap && trigger === "pointer" && prev && onlyDraftVersionMoved(prev, src) && kept.current?.to !== src && isOwnPublishPointer(ed.ownPublishPointer(), src)) {
      kept.current = { from: prev, to: src };
      // On screen it is this address now (the preview_load flow's `settled` compares with it); a load or swap of `prev`
      // still under way counts as this address when it ends (`showing`).
      if (onScreen.current?.url === prev) onScreen.current = { ...onScreen.current, url: src };
      return;
    }
    // Where the swap this one replaces had stopped: `refresh` forgets it.
    const replaced = swapStageProps(host?.swapProgress ?? null);
    if (prev && step.swap && host?.refresh(src)) {
      const readyAt = host.readyAt;
      render.asked({
        ...previewRenderPageProps(live.current.page, live.current.path, live.current.sections?.labels.length),
        trigger,
        since_ready_ms: readyAt === null ? null : Math.round(performance.now() - readyAt),
      }, replaced);
      swapTo.current = src;
      return setSwapping(true);
    }
    if (step.otherwise === "reload") setReloads((n) => n + 1);
    else setFrameSrc(src);
  }, [src]);
  // The address asked for, or what is known of it, changed: it may be the one already on screen.
  useEffect(settled, [src, variantsPending]); // eslint-disable-line react-hooks/exhaustive-deps
  // A reload (a save the page can't swap in, a manual reload) loads behind the page on screen and replaces it once
  // loaded: the preview never blanks, and the old page stays readable for the second or two the new one takes.
  const [frames, setFrames] = useState<PreviewFrames>({ shown: null, incoming: null });
  // The page's own editor of the selected section talks to both frames: the one on screen, and the one loading behind it.
  const framesNow = useRef(frames);
  framesNow.current = frames;
  const pageEdit = usePreviewEdit(() => editFrames([
    [frameRef.current, framesNow.current.shown],
    [incomingRef.current, framesNow.current.incoming],
  ]), edit);
  editingRef.current = pageEdit.editing;
  const wantUrl = frameSrc ?? src;
  const want = wantUrl ? { url: wantUrl, key: `${wantUrl}#${nonce}#${reloads}`, of: openPage() } : null;
  useEffect(() => {
    render.frameLoad();
    setFrames((f) => requestFrame(f, want));
  }, [want?.key]); // eslint-disable-line react-hooks/exhaustive-deps
  // Another page loads behind this one: this one stops its outlines.
  useEffect(() => {
    const win = frameRef.current?.contentWindow;
    if (win && frames.incoming && !isFrameOf(frames.shown, openPage())) hostRef.current?.leave(win);
  }, [frames.incoming?.key]); // eslint-disable-line react-hooks/exhaustive-deps
  const loadFlowNow = usePreviewLoadFlow(!!frames.shown, () => [frameRef.current?.contentWindow, incomingRef.current?.contentWindow], () => ({ ...flowProps(), ...mount.props }), {
    page: () => previewPageProps(live.current.page, live.current.path),
  });
  loadFlow.current = loadFlowNow;
  // A page that loaded without connecting is loaded again once by itself (a new `preview_load` row with `retried`); the
  // message shows only if that one does not connect either.
  const autoRetry = () => {
    frameLoads.current = 0;
    onScreen.current = null;
    loadFlowNow.again({ retried: true });
    retry();
  };
  const { answer, dismiss: dismissNoChannel, noResponse, noChannel } = usePreviewNoResponse(
    frames,
    () => ({ shown: frameRef.current?.contentWindow, incoming: incomingRef.current?.contentWindow }),
    undefined,
    undefined,
    src ? { target: previewRetryTarget(src, draftName), retry: autoRetry } : undefined,
  );
  // The blank frame goes first: the browser holds a second request for the same address until the first one answers, so a
  // frame loading behind it would wait with it.
  const retry = () => {
    setFrames({ shown: null, incoming: null });
    setFrameSrc(live.current.src);
    setReloads((n) => n + 1);
  };
  const firstLoaded = loadFlowNow.loaded;
  useEffect(() => {
    if (!frames.incoming) return;
    const key = frames.incoming.key;
    const t = setTimeout(() => {
      setLoadedKey(key);
      setFrames(promoteFrame);
    }, INCOMING_FRAME_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [frames.incoming?.key]); // eslint-disable-line react-hooks/exhaustive-deps
  // A save that ended and whose new pointer has not reached the preview yet: the swap or load it starts is still to come.
  const [awaitingPointer, setAwaitingPointer] = useState(false);
  const srcAtSave = useRef(src);
  useEffect(() => {
    if (ed.save.kind === "saving") srcAtSave.current = live.current.src;
    else if (ed.save.kind === "saved" && live.current.src === srcAtSave.current) {
      setAwaitingPointer(true);
      const t = setTimeout(() => setAwaitingPointer(false), PREVIEW_POINTER_WAIT_MS);
      return () => clearTimeout(t);
    }
    setAwaitingPointer(false);
  }, [ed.save.kind]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setAwaitingPointer(false), [src]);
  const busy =
    !!src && (awaitingPointer || previewBusy({ saving: ed.save.kind === "saving", swapping, frames, loadedKey }));
  // A safety net: the bar never stays on forever (a load that never fires, a swap that never ends).
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    setStuck(false);
    if (!busy) return;
    const t = setTimeout(() => {
      setStuck(true);
      const { src: want } = live.current;
      const reload = reloadAfterStuckSwap({ swapPending: render.pending, src: want, incomingUrl: framesNow.current.incoming?.url ?? null });
      render.ended("timeout", { ...swapStageProps(hostRef.current?.swapProgress ?? null), frame_loading: !!framesNow.current.incoming });
      setSwapping(false);
      if (reload) {
        // Its late end (or the reload's deco:ready) must not end anything now.
        hostRef.current?.abandonSwap();
        setFrameSrc(want);
        setReloads((n) => n + 1);
      }
    }, PREVIEW_BUSY_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [busy, frames.shown?.key, frames.incoming?.key]); // eslint-disable-line react-hooks/exhaustive-deps
  // One edit is one bar: it stays mounted through the gaps between save, swap and reload, so its ramp never restarts.
  const pending = busy && !stuck;
  // The `content_change` flow (perf.ts): the first save of an edit until the preview is idle again.
  const [change] = useState(() => contentChangeTracker(flowProps));
  useEffect(() => change.save(ed.save.kind), [ed.save.kind]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => ed.onSaveCall((call) => change.saveCall(call)), []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => change.settle(pending, stuck), [pending, stuck]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => change.abandon(), []); // eslint-disable-line react-hooks/exhaustive-deps
  const barOn = usePreviewBar(pending);
  // The toolbar (Saving…, Publish) reads the same cycle, so it ends with the bar.
  // Only a cycle a save started: a page navigation or a manual reload runs the bar but is not an edit.
  const cycle = barOn || pending;
  const fromSave = useRef(false);
  if (!cycle) fromSave.current = false;
  else if (ed.save.kind === "saving") fromSave.current = true;
  const editCycle = cycle && fromSave.current;
  useEffect(() => ed.setPreviewCycle(editCycle), [editCycle]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => ed.setPreviewCycle(false), []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!ed.previewFromSettings) return <NoPreviewUrl />;
  if (!src && ed.draft)
    return <EmptyWithPrompt title={tr("content.noPreviewServer")} body={tr("content.setOneInSettingsToSee")} docs={[DOCS.drafts]} task="Set up draft previews (a preview server) for {site}" />;
  const size = phone ? undefined : VIEWPORTS[viewport].size;
  // The phone's bezel around the page.
  const bezel = 12;
  const label = 24;
  const scale = size && room.w && room.h ? Math.min(1, room.w / (size.w + bezel * 2), (room.h - label) / (size.h + bezel * 2)) : 1;
  const frameClass = cn("size-full bg-white", size || phone ? "" : "rounded-lg border border-border");
  const frame = (
    src && frames.shown ? (
      <div className="relative isolate size-full">
        <iframe
          ref={frameRef}
          key={frames.shown.key}
          src={frames.shown.url}
          title={tr("content.draftPreview")}
          onLoad={() => {
            showing(frames.shown?.url, loadStep());
            firstLoaded(true);
            answer(frames.shown?.key);
            setLoadedKey(frames.shown?.key ?? null);
          }}
          onError={() => {
            loadStep();
            firstLoaded(false);
            setLoadedKey(frames.shown?.key ?? null);
          }}
          onMouseLeave={() => hostRef.current?.wireframe({ type: "wireframe:clear-hover" })}
          className={frameClass}
        />
        {frames.incoming && (
          <iframe
            ref={incomingRef}
            key={frames.incoming.key}
            src={frames.incoming.url}
            title={tr("content.draftPreviewLoading")}
            aria-hidden
            tabIndex={-1}
            onLoad={() => {
              showing(frames.incoming?.url, loadStep());
              firstLoaded(true);
              answer(frames.incoming?.key);
              setLoadedKey(frames.incoming?.key ?? null);
              setFrames(promoteFrame);
            }}
            onError={() => {
              loadStep();
              firstLoaded(false);
              setLoadedKey(frames.incoming?.key ?? null);
              setFrames(promoteFrame);
            }}
            // Under the page on screen: over it, a swipe could scroll this one, also with no pointer events.
            className={cn(frameClass, "pointer-events-none absolute inset-0 -z-10 opacity-0")}
          />
        )}
      </div>
    ) : (
      <Skeleton className={cn("size-full", phone ? "rounded-none" : "rounded-lg")} />
    )
  );
  return (
    <div ref={setBox} className={cn(PREVIEW_AREA, phone && "p-0")}>
      {pageEdit.picker}
      {cycle && <PreviewProgressBar />}
      {noChannel && <PreviewNoChannel onRetry={retry} onDismiss={dismissNoChannel} />}
      {!size ? (
        <>
          <DesktopFrame fit={fit} full={phone ? viewport : undefined}>{frame}</DesktopFrame>
          {noResponse && <PreviewNoResponse onRetry={retry} className={phone ? "inset-0" : "inset-2 rounded-lg border border-border"} />}
        </>
      ) : (
        <div className="flex flex-col items-center" style={{ width: (size.w + bezel * 2) * scale }}>
          <div className="relative" style={{ width: (size.w + bezel * 2) * scale, height: (size.h + bezel * 2) * scale }}>
            <div
              className="origin-top-left rounded-[56px] bg-neutral-900 shadow-lg dark:bg-neutral-700"
              style={{ width: size.w + bezel * 2, height: size.h + bezel * 2, padding: bezel, transform: `scale(${scale})` }}
            >
              <div className="size-full overflow-hidden rounded-[44px] bg-white">{frame}</div>
            </div>
            {noResponse && <PreviewNoResponse onRetry={retry} style={{ inset: bezel * scale, borderRadius: 44 * scale }} />}
          </div>
          <span className="mt-1.5 text-xs text-muted-foreground tabular-nums">
            {VIEWPORTS[viewport].label}
            {scale < 1 && ` · ${Math.round(scale * 100)}%`}
          </span>
        </div>
      )}
    </div>
  );
}
