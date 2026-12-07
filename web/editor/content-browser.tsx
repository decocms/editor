// Content: Studio's three columns for a v8 site. 1) the content types the site has saved blocks of (Studio's
// ContentTypesSidebar and buildContentTypes: Pages, Redirects, collections, singletons like Header and Footer); 2) the
// entries of the chosen type, with search and their draft status; 3) the entry's editor (the same panel as the Editor's
// left column: a page's SEO row and sections, or a block's form), with View JSON beside it. No preview here.
import { Empty } from "./empty";
import { buildContentTypes, entryMatches, entryName, pagePathOf, summaryFieldsOf, summaryValue, type ContentEntry, type ContentType } from "@/components/sandbox/content/content-types";
import { ContentTypesSidebar, useTypeLabel, type ContentTypesView } from "@/components/sandbox/content/content-types-sidebar";
import { Skeleton } from "@decocms/ui/components/skeleton.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { ChevronLeft, ChevronRight, Globe01, SearchMd } from "@untitledui/icons";
import { useEffect, useMemo, useState } from "react";
import { BlockEditor, GlobalNote, MONACO_PATH, PaneTabs, type Screen, type Trail } from "./content";
import { blockLabel } from "./cms";
import { DraftBar } from "./draft-bar";
import { JsonPanel } from "./json-panel";
import { useEditor } from "./store";
import { CMS_SETTINGS_BLOCK_KEY, hasCmsSettingsType, readCmsSettingsBlock } from "@/components/sandbox/content/cms-settings";
import { SiteDraftViewHeader } from "@/components/site-draft-bar/view-header";
import { CmsSettingsPage } from "./cms-settings-page";

const STATUS_DOT: Record<ContentEntry["status"], string | null> = {
  published: null,
  changed: "bg-warning",
  new: "bg-success",
  deleted: "bg-destructive",
};
const STATUS_TEXT: Record<ContentEntry["status"], string> = {
  published: "Published",
  changed: "Changed in draft",
  new: "New in draft",
  deleted: "Deleted in draft",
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
  // Settings: the block's generic form, for what the Settings page shows read-only (Studio's "Open block form").
  const [settingsForm, setSettingsForm] = useState(false);
  // The Settings part shows when the site's framework has the CMS settings type, saved or not (Studio).
  const showSettings = hasCmsSettingsType(ed.meta ?? undefined);
  const settingsSaved = !!ed.index && (Object.hasOwn(ed.index.entries, CMS_SETTINGS_BLOCK_KEY) || Object.hasOwn(ed.index.draft, CMS_SETTINGS_BLOCK_KEY));
  const settingsLoaded = !!ed.blocks[CMS_SETTINGS_BLOCK_KEY];
  useEffect(() => {
    if (view.kind === "settings" && settingsSaved && !settingsLoaded) void ed.load([CMS_SETTINGS_BLOCK_KEY]).catch(() => {});
  }, [view.kind, settingsSaved, settingsLoaded, ed.load]);

  useEffect(() => {
    void ed.ensureDraft().catch(() => {});
  }, [ed.ensureDraft]);

  // Every saved block, loaded or not: one not loaded yet is filed by its type from the index.
  const tree = useMemo(() => {
    if (!ed.index) return null;
    const blocks: Record<string, unknown> = {};
    for (const [n, e] of Object.entries(ed.index.entries)) {
      if (ed.index.draft[n]?.operation === "delete") continue;
      blocks[n] = ed.blocks[n]?.body ?? { __resolveType: e.meta?.type, ...(e.meta?.path ? { path: e.meta.path } : {}) };
    }
    return buildContentTypes({ blocks, meta: ed.meta, changes: ed.changes ?? null });
  }, [ed.index, ed.blocks, ed.meta, ed.changes]);

  // The first type when the default one (Pages) isn't there.
  useEffect(() => {
    if (tree && view.kind === "type" && !tree.all.some((t) => t.id === view.id) && tree.collections[0]) setView({ kind: "type", id: tree.collections[0].id });
  }, [tree]);

  if (ed.error) return <p className="p-6 text-sm text-destructive">{ed.error}</p>;
  if (!tree) return <ContentSkeleton />;

  const type: ContentType | null = view.kind === "type" ? (tree.all.find((t) => t.id === view.id) ?? null) : view.kind === "seo" ? tree.pages : null;
  const rows: Array<{ type: ContentType; entry: ContentEntry }> =
    view.kind === "changes" ? tree.changed : type ? type.entries.map((entry) => ({ type, entry })) : [];
  const q = query.trim().toLowerCase();
  const shown = rows.filter((r) => entryMatches(r.entry, q, summaryFieldsOf(r.type)));
  const openRow = openKey ? (rows.find((r) => r.entry.key === openKey) ?? tree.all.flatMap((t) => t.entries.map((entry) => ({ type: t, entry }))).find((r) => r.entry.key === openKey)) : undefined;
  const isPage = !!openRow && openRow.type.id === tree.pages?.id;
  const open = (key: string, seo = false) => {
    setOpenKey(key);
    setScreen(seo ? { kind: "seo" } : { kind: "list" });
  };
  const listTitle = view.kind === "settings" ? label({ id: "cms-settings", title: "Settings" }) : view.kind === "changes" ? "Changes in draft" : view.kind === "seo" ? "SEO" : type ? label(type) : "";
  const entryTitle = openKey ? blockLabel(openKey, ed.blocks[openKey]?.body) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 text-sm">
          {openKey && screen.kind !== "list" && (
            <button
              type="button"
              onClick={() => setScreen({ kind: "list" })}
              aria-label="Back"
              className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground"
            >
              <ChevronLeft className="size-4" />
            </button>
          )}
          <span className={cn("truncate", openKey ? "text-muted-foreground" : "font-semibold")}>{listTitle || "Content"}</span>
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
            setSettingsForm(false);
          }}
          onOpenEntry={(t, entry) => {
            setQuery("");
            setSettingsForm(false);
            // The CMS settings (a change in the draft's list): their own page.
            if (t.id === "cms-settings") {
              setOpenKey(null);
              setView({ kind: "settings" });
              return;
            }
            setView({ kind: "type", id: t.id });
            open(entry.key);
          }}
          settings={showSettings ? { changed: (tree.settings?.changed ?? 0) > 0 } : null}
        />
        {view.kind === "settings" ? (
          <div className="flex min-w-0 flex-1 flex-col">
            <SettingsPart loaded={!settingsSaved || settingsLoaded} form={settingsForm} onForm={setSettingsForm} />
          </div>
        ) : (
        <>
        <div className="flex w-[300px] shrink-0 flex-col border-r border-border">
          <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-3">
            <SearchMd size={14} className="shrink-0 text-muted-foreground" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={listTitle ? `Search ${listTitle.toLowerCase()}` : "Search"}
              aria-label="Search entries"
              className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            />
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{shown.length}</span>
          </div>
          <ul className="min-h-0 flex-1 overflow-y-auto p-1.5">
            {shown.map(({ type: t, entry }) => {
              const sub = pagePathOf(entry) || summaryFieldsOf(t).map((f) => summaryValue(entry, f)).find(Boolean) || (view.kind === "changes" ? label(t) : "");
              const dot = STATUS_DOT[entry.status];
              return (
                <li key={entry.key}>
                  <button
                    type="button"
                    disabled={entry.status === "deleted" || entry.orphan}
                    onClick={() => open(entry.key, view.kind === "seo")}
                    aria-current={entry.key === openKey ? "true" : undefined}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors disabled:opacity-60",
                      entry.key === openKey ? "bg-accent text-accent-foreground" : "hover:bg-accent/60",
                    )}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{blockLabel(entry.key, ed.blocks[entry.key]?.body) || entryName(entry)}</span>
                      {sub && <span className="block truncate text-xs text-muted-foreground">{sub}</span>}
                    </span>
                    {dot && <span className={cn("size-1.5 shrink-0 rounded-full", dot)} title={STATUS_TEXT[entry.status]} />}
                  </button>
                </li>
              );
            })}
            {shown.length === 0 && (
              <li>
                <Empty size="inline" kind={q ? "results" : "none"} title={q ? "Nothing matches your search." : "Nothing here yet."} />
              </li>
            )}
          </ul>
        </div>
        <section className="flex min-w-0 flex-1">
          <div className="flex min-w-0 flex-1 flex-col">
            {openKey && <PaneTabs json={json} onChange={setJson} />}
            {!openKey ? (
              <Empty kind="pick" title="Pick an entry" body="Choose an entry in the list to edit it." />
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
              <BlockEditor key={openKey} name={openKey} isPage={isPage} screen={screen} setScreen={setScreen} onTrail={setTrail} />
            )}
          </div>
        </section>
        </>
        )}
      </div>
    </div>
  );
}

/** Studio's CmsSettingsEditor (standalone): the Settings page, a conflict message, or the block's generic form. */
function SettingsPart({ loaded, form, onForm }: { loaded: boolean; form: boolean; onForm(on: boolean): void }) {
  const ed = useEditor();
  const [screen, setScreen] = useState<Screen>({ kind: "list" });
  if (!loaded) return <ContentSkeletonPane />;
  const body = ed.blocks[CMS_SETTINGS_BLOCK_KEY]?.body;
  const target = readCmsSettingsBlock(body === undefined ? {} : { [CMS_SETTINGS_BLOCK_KEY]: body });
  if (target.kind === "conflict")
    return (
      <Empty
        kind="error"
        title="CMS settings unavailable"
        body={`A block named CMS already exists with type "${target.resolveType || "?"}". Rename it to edit the CMS settings here.`}
      />
    );
  if (!form || target.kind === "absent") return <CmsSettingsPage block={target.block} onOpenForm={() => onForm(true)} />;
  return (
    <>
      <SiteDraftViewHeader back={{ label: "Back to Settings", onClick: () => onForm(false) }} />
      <div className="flex min-h-0 flex-1 flex-col">
        <BlockEditor name={CMS_SETTINGS_BLOCK_KEY} isPage={false} screen={screen} setScreen={setScreen} onTrail={() => {}} />
      </div>
    </>
  );
}

function ContentSkeletonPane() {
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-2 p-4">
      <Skeleton className="h-5 w-32" />
      {Array.from({ length: 6 }, (_, i) => (
        <Skeleton key={i} className="h-9" />
      ))}
    </div>
  );
}

/** Follows the layout: top bar with the draft pill, the types column, the entries column and the editor. */
export function ContentSkeleton() {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">
        <div className="flex flex-1">
          <Skeleton className="h-3.5 w-32" />
        </div>
        <Skeleton className="h-8 w-56 rounded-full" />
      </header>
      <div className="flex min-h-0 flex-1">
        <div className="flex w-[232px] shrink-0 flex-col gap-1.5 border-r border-border p-2.5">
          <Skeleton className="h-8" />
          <Skeleton className="mt-3 h-3 w-20" />
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-7" />
          ))}
        </div>
        <div className="flex w-[300px] shrink-0 flex-col gap-1.5 border-r border-border p-2">
          <Skeleton className="h-8" />
          {Array.from({ length: 8 }, (_, i) => (
            <Skeleton key={i} className="h-11" />
          ))}
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-2 p-4">
          <Skeleton className="h-5 w-32" />
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-9" />
          ))}
        </div>
      </div>
    </div>
  );
}
