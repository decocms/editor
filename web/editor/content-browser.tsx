// Content: Studio's three columns for a v8 site. 1) the content types the site has saved blocks of (Studio's
// ContentTypesSidebar and buildContentTypes: Pages, Redirects, collections, singletons like Header and Footer); 2) the
// entries of the chosen type, with search and their draft status; 3) the entry's editor (the same panel as the Editor's
// left column: a page's SEO row and sections, or a block's form), with View JSON beside it. No preview here.
import { tr } from "@/i18n/use-t.ts";
import { Empty } from "./empty";
import { buildContentTypes, entryHaystack, entryName, pagePathOf, summaryFieldsOf, summaryValue, type ContentEntry, type ContentType } from "@/components/sandbox/content/content-types";
import { ContentTypesSidebar, useTypeLabel, type ContentTypesView } from "@/components/sandbox/content/content-types-sidebar";
import { Skeleton } from "@decocms/ui/components/skeleton.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { ChevronLeft, ChevronRight, Globe01, Link01, Plus, SearchMd } from "@untitledui/icons";
import { useCopyContentLink } from "@/components/sections-editor/content-link";
import { PendingFieldProvider, takeContentLink, useContentLink } from "./content-link";
import { useFocusAction } from "./focus";
import { Button } from "@decocms/ui/components/button.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@decocms/ui/components/tooltip.tsx";
import { MakeReusableModal } from "@/components/sections-editor/make-reusable-modal";
import { validateBlockId } from "@/components/sections-editor/page-sections";
import { applySchemaDefaults } from "@/components/sections-editor/schema-defaults";
import { resolveSchema } from "@/components/sections-editor/resolve-schema";
import { manifestGroupOf } from "@/components/sandbox/content/content-types";
import { toast } from "sonner";
import { DeletePageDialog, PageMenu, type PageToDelete } from "./delete-page";
import { CreatePageDialog, emptyPageBody, newPageKey, newPagePathError } from "./page-picker";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { BlockEditor, GlobalNote, MONACO_PATH, PaneTabs, type Screen, type Trail } from "./content";
import { blockLabel } from "./cms";
import { DraftBar, DraftBarSkeleton, ViewOnlyNoDraft } from "./draft-bar";
import { indexRows, pickRows } from "./entry-list";
import { JsonPanel } from "./json-panel";
import { REDIRECTS_RESOLVE_TYPE } from "./redirects-data";
import { useEditor } from "./store";

/** Rows the entries column renders at once (a site can have thousands of pages): search finds the rest. */
const LIST_LIMIT = 50;

const STATUS_DOT: Record<ContentEntry["status"], string | null> = {
  published: null,
  changed: "bg-warning",
  new: "bg-success",
  deleted: "bg-destructive",
};
const STATUS_TEXT: Record<ContentEntry["status"], string> = {
  get published() {
      return tr("common.published");
    },
  get changed() {
      return tr("content.changedInDraft");
    },
  get new() {
      return tr("content.newInDraft");
    },
  get deleted() {
      return tr("content.deletedInDraft");
    },
};

export function ContentBrowser() {
  const ed = useEditor();
  const label = useTypeLabel();
  const [view, setView] = useState<ContentTypesView>({ kind: "type", id: "page" });
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [screen, setScreen] = useState<Screen>({ kind: "list" });
  const [trail, setTrail] = useState<Trail>({ label: null, global: false, fields: false, key: null });
  const [json, setJson] = useState(false);
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState<"page" | "block" | null>(null);
  const [deleting, setDeleting] = useState<PageToDelete | null>(null);

  useEffect(() => {
    void ed.ensureDraft().catch(() => {});
  }, [ed.ensureDraft]);

  // Every saved block, loaded or not: one not loaded yet is filed by its type from the index.
  const tree = useMemo(() => {
    if (!ed.index) return null;
    const blocks: Record<string, unknown> = {};
    for (const [n, e] of Object.entries(ed.index.entries)) {
      if (ed.index.draft[n]?.operation === "delete") continue;
      // The redirects block has its own section (./redirects.tsx). Here its index stub (no body, no rules) made the
      // type vanish, and a loaded body listed its rules as entries (`Redirects#0`) that opened the generic form.
      if (e.meta?.type === REDIRECTS_RESOLVE_TYPE) continue;
      blocks[n] = ed.blocks[n]?.body ?? { __resolveType: e.meta?.type, ...(e.meta?.path ? { path: e.meta.path } : {}) };
    }
    return buildContentTypes({ blocks, meta: ed.meta, changes: ed.changes ?? null });
  }, [ed.index, ed.blocks, ed.meta, ed.changes]);

  // A content link (./content-link.tsx) in the address: its block opens once the tree is there; its field once the form
  // that holds it draws (PendingFieldProvider). A key the site does not have leaves the list as it is.
  const [field, setField] = useState<string | null>(null);
  const pendingField = useMemo(() => (field ? { path: field, done: () => setField(null) } : null), [field]);
  const linkOf = useContentLink();
  const copyLink = useCopyContentLink();
  useEffect(() => {
    if (!tree) return;
    const link = takeContentLink();
    if (!link) return;
    const type = tree.all.find((t) => t.entries.some((e) => e.key === link.block));
    if (!type) return;
    setView({ kind: "type", id: type.id });
    setOpenKey(link.block);
    setJson(false);
    setScreen(link.section !== undefined ? { kind: "section", index: link.section } : { kind: "list" });
    setField(link.field ?? null);
  }, [!!tree]); // eslint-disable-line react-hooks/exhaustive-deps

  // The first type when the default one (Pages) isn't there.
  useEffect(() => {
    if (tree && view.kind === "type" && !tree.all.some((t) => t.id === view.id) && tree.collections[0]) setView({ kind: "type", id: tree.collections[0].id });
  }, [tree]);

  // Hooks stay above the early returns. The entries of the chosen view, indexed once: changed first, lowercase text.
  const type: ContentType | null = !tree ? null : view.kind === "type" ? (tree.all.find((t) => t.id === view.id) ?? null) : view.kind === "seo" ? tree.pages : null;
  const rows = useMemo<Array<{ type: ContentType; entry: ContentEntry }>>(
    () => (!tree ? [] : view.kind === "changes" ? tree.changed : type ? type.entries.map((entry) => ({ type, entry })) : []),
    [tree, view.kind, type],
  );
  const index = useMemo(() => {
    const fields = new Map<ContentType, string[]>();
    const fieldsOf = (t: ContentType) => fields.get(t) ?? (fields.set(t, summaryFieldsOf(t)), fields.get(t)!);
    return indexRows(
      rows,
      (r) => `${blockLabel(r.entry.key, ed.blocks[r.entry.key]?.body)}\n${entryHaystack(r.entry, fieldsOf(r.type))}`,
      (r) => r.entry.status !== "published",
    );
  }, [rows, ed.blocks]);
  const deferredQuery = useDeferredValue(query);
  const picked = useMemo(() => pickRows(index, deferredQuery, LIST_LIMIT), [index, deferredQuery]);
  // Focus mode's action item: the list's "New …" (set below, once the type is known).
  const createNow = useRef<(() => void) | null>(null);
  useFocusAction({ label: tr("common.new"), icon: Plus, run: () => createNow.current?.(), disabled: view.kind !== "type" || !type });

  if (ed.error) return <p className="p-6 text-sm text-destructive">{ed.error}</p>;
  if (!tree) return !ed.canWrite && ed.draftStatus === "none" ? <ViewOnlyNoDraft /> : <ContentSkeleton />;

  const q = deferredQuery.trim();
  const { shown, total } = picked;
  const openRow = openKey ? (rows.find((r) => r.entry.key === openKey) ?? tree.all.flatMap((t) => t.entries.map((entry) => ({ type: t, entry }))).find((r) => r.entry.key === openKey)) : undefined;
  const isPage = !!openRow && openRow.type.id === tree.pages?.id;
  const open = (key: string, seo = false) => {
    setOpenKey(key);
    setScreen(seo ? { kind: "seo" } : { kind: "list" });
  };
  // The list header's "New …" button creates an entry of the chosen type: a page through the page picker's create-page dialog; a block of any
  // other schema type (not redirects, whose entries are rules inside one block) named in the global-block dialog.
  const pagesType = tree.pages;
  const createKind: "page" | "block" | null =
    view.kind !== "type" || !type
      ? null
      : type.id === pagesType?.id
        ? "page"
        : ed.meta && type.id !== tree.redirects?.id && (manifestGroupOf(ed.meta, type.id) ?? "pages") !== "pages"
          ? "block"
          : null;
  const pageTemplates = (pagesType?.entries ?? [])
    .filter((e) => e.status !== "deleted" && !e.orphan)
    .map((e) => ({ name: e.key, label: blockLabel(e.key, ed.blocks[e.key]?.body) || entryName(e), path: pagePathOf(e) }));
  const created = (key: string) => {
    setCreating(null);
    setQuery("");
    open(key);
  };
  const createPage = async ({ name, path, templateKey }: { name: string; path: string; templateKey: string | null }) => {
    const pathError = newPagePathError(path, pageTemplates);
    if (pathError) throw new Error(pathError);
    const draftName = ed.draft?.name;
    if (!draftName) throw new Error(tr("common.noDraftOpen"));
    let body: Record<string, unknown>;
    if (templateKey) {
      const template = ed.blocks[templateKey]?.body ?? (await ed.client.blocks(draftName, [templateKey])).blocks[templateKey];
      if (!template || typeof template !== "object" || Array.isArray(template)) throw new Error(tr("content.selectedTemplateNoLongerExists"));
      body = { ...(template as Record<string, unknown>), name, path };
    } else body = emptyPageBody(name, path, ed.meta, ed.schemaStatus);
    const key = newPageKey(name);
    await ed.create(key, body);
    toast.success(tr("content.pageCreated", { name }));
    created(key);
  };
  const createBlock = async (name: string) => {
    if (!type || !ed.meta || !ed.index) return;
    const problem = validateBlockId(name, ed.index.entries, ed.meta);
    if (problem) return void toast.error(problem);
    const body = applySchemaDefaults(resolveSchema(type.id, ed.meta), { __resolveType: type.id }, ed.meta);
    try {
      await ed.create(name, body);
      toast.success(tr("content.created", { name }));
      created(name);
    } catch (e) {
      toast.error(tr("content.couldNotCreate", { name }), { description: e instanceof Error ? e.message : String(e) });
    }
  };
  const listTitle = view.kind === "changes" ? tr("content.changesInDraft") : view.kind === "seo" ? tr("content.seo") : type ? label(type) : "";
  const newLabel = createKind === "page" ? tr("common.newPage") : listTitle ? tr("content.newIn", { type: listTitle }) : tr("content.newEntry");
  createNow.current = createKind ? () => (ed.draft ? setCreating(createKind) : toast.error(tr("common.noDraftOpen"))) : null;
  const entryTitle = openKey ? blockLabel(openKey, ed.blocks[openKey]?.body) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 text-sm">
          {openKey && screen.kind !== "list" && (
            <button
              type="button"
              onClick={() => setScreen({ kind: "list" })}
              aria-label={tr("common.back")}
              className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground"
            >
              <ChevronLeft className="size-4" />
            </button>
          )}
          <span className={cn("truncate", openKey ? "text-muted-foreground" : "font-semibold")}>{listTitle || tr("common.content")}</span>
          {entryTitle && (
            <>
              <ChevronRight size={14} className="shrink-0 text-muted-foreground" />
              <button type="button" className={cn("truncate", trail.label ? "text-muted-foreground hover:text-foreground" : "font-semibold")} onClick={() => setScreen({ kind: "list" })}>
                {entryTitle}
              </button>
            </>
          )}
          {entryTitle && trail.label && (
            <>
              <ChevronRight size={14} className="shrink-0 text-muted-foreground" />
              {trail.global && <Globe01 className="size-4 shrink-0 text-global-section-fg dark:text-global-section-fg-dark" />}
              <span className="truncate font-semibold">{trail.label}</span>
            </>
          )}
        </div>
        {openKey && linkOf && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={tr("contentLink.copyLink")}
                onClick={() => copyLink(linkOf({ block: openKey, ...(screen.kind === "section" ? { section: screen.index } : {}) }))}
              >
                <Link01 size={14} />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">{tr("contentLink.copyLink")}</TooltipContent>
          </Tooltip>
        )}
        <DraftBar />
      </header>
      <div className="flex min-h-0 flex-1">
        <ContentTypesSidebar
          tree={tree}
          view={view}
          openTypeId={openRow && view.kind === "type" && openRow.type.id !== view.id ? openRow.type.id : null}
          onSelect={(v) => {
            setView(v);
            setOpenKey(null);
            setJson(false);
            setQuery("");
          }}
          onOpenEntry={(t, entry) => {
            setView({ kind: "type", id: t.id });
            setQuery("");
            open(entry.key);
          }}
          settings={null}
        />
        <div className="flex w-[300px] shrink-0 flex-col border-r border-border">
          <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border pr-3 pl-3.5">
            <span className="truncate text-sm font-semibold">{listTitle || tr("common.content")}</span>
            {createKind && ed.canWrite && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    aria-label={newLabel}
                    onClick={() => (ed.draft ? setCreating(createKind) : toast.error(tr("common.noDraftOpen")))}
                    className="shrink-0"
                  >
                    <Plus size={16} />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">{newLabel}</TooltipContent>
              </Tooltip>
            )}
          </div>
          <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-3">
            <SearchMd size={14} className="shrink-0 text-muted-foreground" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={listTitle ? tr("content.search", { listTitle: listTitle.toLowerCase() }) : tr("common.search")}
              aria-label={tr("content.searchEntries")}
              className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            />
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{total}</span>
          </div>
          <ul className="min-h-0 flex-1 overflow-y-auto p-1.5">
            {shown.map(({ type: t, entry }) => {
              const sub = pagePathOf(entry) || summaryFieldsOf(t).map((f) => summaryValue(entry, f)).find(Boolean) || (view.kind === "changes" ? label(t) : "");
              const dot = STATUS_DOT[entry.status];
              const gone = entry.status === "deleted" || entry.orphan;
              const title = blockLabel(entry.key, ed.blocks[entry.key]?.body) || entryName(entry);
              const menu = t.id === pagesType?.id && view.kind !== "seo" && !gone;
              return (
                <li
                  key={entry.key}
                  className={cn("group flex items-center rounded-lg transition-colors", entry.key === openKey ? "bg-accent text-accent-foreground" : "hover:bg-accent/60")}
                >
                  <button
                    type="button"
                    disabled={gone}
                    onClick={() => open(entry.key, view.kind === "seo")}
                    aria-current={entry.key === openKey ? "true" : undefined}
                    className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2.5 py-2 text-left disabled:opacity-60"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{title}</span>
                      {sub && <span className="block truncate text-xs text-muted-foreground">{sub}</span>}
                    </span>
                    {dot && <span className={cn("size-1.5 shrink-0 rounded-full", dot)} title={STATUS_TEXT[entry.status]} />}
                  </button>
                  {menu && (
                    <PageMenu
                      page={{ name: entry.key, label: title, path: pagePathOf(entry) ?? "" }}
                      onDelete={setDeleting}
                      className={cn("mr-1 shrink-0 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100", entry.key === openKey && "opacity-100")}
                    />
                  )}
                </li>
              );
            })}
            {total > shown.length && (
              <li className="px-2.5 py-2 text-xs text-muted-foreground">
                {tr("content.moreSearchToFind", { count: total - shown.length })}
              </li>
            )}
            {shown.length === 0 && (
              <li>
                <Empty size="inline" kind={q ? "results" : "none"} title={q ? tr("common.nothingMatchesYourSearch") : tr("content.nothingHereYet")} />
              </li>
            )}
          </ul>
        </div>
        <section className="flex min-w-0 flex-1">
          <div className="flex min-w-0 flex-1 flex-col">
            {openKey && <PaneTabs json={json} onChange={setJson} />}
            {!openKey ? (
              <Empty kind="pick" title={tr("content.pickAnEntry")} body={tr("content.chooseAnEntryInTheList")} />
            ) : json ? (
              (() => {
                // A global section's JSON is its saved block (its own file), not the page's.
                const k = screen.kind === "section" && trail.key && ed.blocks[trail.key] ? trail.key : openKey;
                return (
                  <>
                    {k !== openKey && <GlobalNote />}
                    <JsonPanel key={k} value={ed.blocks[k]?.body ?? null} onSave={ed.draft ? (next) => ed.edit(k, next) : undefined} monacoPath={MONACO_PATH} />
                  </>
                );
              })()
            ) : (
              <PendingFieldProvider value={pendingField}>
                <BlockEditor key={openKey} name={openKey} isPage={isPage} screen={screen} setScreen={setScreen} onTrail={setTrail} />
              </PendingFieldProvider>
            )}
          </div>
        </section>
      </div>
      <DeletePageDialog page={deleting} onClose={() => setDeleting(null)} onDeleted={(name) => name === openKey && setOpenKey(null)} />
      <CreatePageDialog open={creating === "page"} onOpenChange={(o) => !o && setCreating(null)} templates={pageTemplates} onSubmit={createPage} />
      <MakeReusableModal
        open={creating === "block"}
        onOpenChange={(o) => !o && setCreating(null)}
        title={newLabel}
        description={tr("content.nameTheNewEntryItIs")}
        submitLabel={tr("common.create")}
        onSubmit={createBlock}
      />
    </div>
  );
}

/** Follows the layout, box for box: the header with the draft pill, the types column (search, Changes, groups of
 * types), the entries column (search bar, two-line rows) and the empty editor. */
export function ContentSkeleton() {
  const type = (w: number) => (
    <div className="flex h-[30px] items-center gap-2.5 rounded-lg px-2.5">
      <Skeleton className="size-2 shrink-0 rounded-full" />
      <Skeleton className="h-3" style={{ width: w }} />
    </div>
  );
  const group = (
    <div className="flex h-9 items-end px-2.5 pb-1.5">
      <Skeleton className="h-2.5 w-16" />
    </div>
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col" aria-busy>
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">
        <div className="flex min-w-0 flex-1 items-center">
          <Skeleton className="h-3.5 w-16" />
        </div>
        <DraftBarSkeleton />
      </header>
      <div className="flex min-h-0 flex-1">
        <nav className="flex min-h-0 w-[232px] shrink-0 flex-col border-r">
          <div className="shrink-0 px-2.5 pt-3 pb-1">
            <div className="h-8 w-full rounded-lg bg-muted/60" />
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-px overflow-hidden px-2.5 pb-4">
            <div className="mt-1.5 mb-0.5">{type(110)}</div>
            {group}
            {type(56)}
            {type(80)}
            {group}
            {type(40)}
            {type(64)}
          </div>
        </nav>
        <div className="flex w-[300px] shrink-0 flex-col border-r border-border">
          <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-3">
            <SearchMd size={14} className="shrink-0 text-muted-foreground" />
            <Skeleton className="h-3 w-24" />
          </div>
          <ul className="min-h-0 flex-1 overflow-hidden p-1.5">
            {[96, 80, 72, 104, 64].map((w, i) => (
              <li key={i} className="flex h-[50px] flex-col justify-center gap-1.5 rounded-lg px-2.5 py-2">
                <Skeleton className="h-3.5" style={{ width: w }} />
                <Skeleton className="h-3 w-12" />
              </li>
            ))}
          </ul>
        </div>
        <section className="flex min-w-0 flex-1" />
      </div>
    </div>
  );
}
