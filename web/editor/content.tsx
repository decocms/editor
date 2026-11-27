// Editor and Content: pages (and, in Content, saved blocks) on the left, the selected block's sections and form in the middle, and in the Editor the draft preview
// on the right. Every edit autosaves into the current draft (see store.tsx).
import { parseSections } from "@/components/sections-editor/parse-sections";
import { resolveSchema } from "@/components/sections-editor/resolve-schema";
import { applySchemaDefaults } from "@/components/sections-editor/schema-defaults";
import { isLazyWrapper, unwrapLazy, wrapLazy } from "@/components/sections-editor/lazy-value";
import { Badge } from "@decocms/ui/components/badge.tsx";
import { Button } from "@decocms/ui/components/button.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@decocms/ui/components/dropdown-menu.tsx";
import { Input } from "@decocms/ui/components/input.tsx";
import { Skeleton } from "@decocms/ui/components/skeleton.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { ChevronLeft, CreditCardSearch, File06, Globe01, LayoutAlt01, LinkExternal01, RefreshCw01, SearchMd } from "@untitledui/icons";
import { AddSectionModal } from "@/components/sections-editor/add-section-modal";
import { MakeReusableModal } from "@/components/sections-editor/make-reusable-modal";
import { cloneSection, suggestBlockId, validateBlockId } from "@/components/sections-editor/page-sections";
import { newSectionIndex } from "@/components/sections-editor/parse-sections";
import { AddSectionButton, SectionList, type RawSection } from "@/components/sections-editor/section-list";
import { PageHeaderInputs } from "@/components/sections-editor/sections-editor-panels";
import { appendSectionVariant, hideSection, showSection } from "@/components/sections-editor/section-variants";
import { savedBlockKey, unwrapSection } from "@/components/sections-editor/unwrap-section";
import { ScrollArea } from "@decocms/ui/components/scroll-area.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@decocms/ui/components/tooltip.tsx";
import { arrayMove } from "@dnd-kit/sortable";
import { toast } from "sonner";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@decocms/ui/components/select.tsx";
import { blockLabel, pagesOf } from "./cms";
import { BlockForm } from "./schema-form";
import { useEditor } from "./store";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/** `editor`: pages, their sections and form, and the draft preview (Studio's page editor). `content`: every page and saved
 * block as forms only, with no preview (bulk content). */
export function ContentView({ mode = "content" }: { mode?: "editor" | "content" }) {
  const ed = useEditor();
  const [selected, setSelected] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<"pages" | "blocks">("pages");
  const withPreview = mode === "editor";
  const pages = useMemo(() => (ed.index ? pagesOf(ed.index, ed.meta) : []), [ed.index, ed.meta]);
  const others = useMemo(() => {
    if (!ed.index) return [];
    const pageNames = new Set(pages.map((p) => p.name));
    return Object.entries(ed.index.entries)
      .filter(([n]) => !pageNames.has(n) && ed.index!.draft[n]?.operation !== "delete")
      .map(([name, e]) => ({ name, type: e.meta?.type ?? "" }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [ed.index, pages]);

  useEffect(() => {
    void ed.ensureDraft().catch(() => {});
  }, [ed.ensureDraft]);

  // Open the home page first.
  useEffect(() => {
    if (!selected && pages[0]) setSelected(pages.find((p) => p.path === "/")?.name ?? pages[0].name);
  }, [pages, selected]);

  if (ed.error) return <p className="p-6 text-sm text-destructive">{ed.error}</p>;
  if (!ed.index)
    return (
      withPreview ? (
        <div className="flex min-h-0 flex-1">
          <div className="flex w-[400px] shrink-0 flex-col gap-2 border-r border-border p-4">
            <Skeleton className="h-5 w-32" />
            <Skeleton className="mt-2 h-4 w-20" />
            {Array.from({ length: 8 }, (_, i) => (
              <Skeleton key={i} className="h-7" />
            ))}
          </div>
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex h-10 shrink-0 items-center justify-center border-b border-border px-3">
              <Skeleton className="h-7 w-72" />
            </div>
            <div className="min-h-0 flex-1 bg-muted/40 p-2">
              <Skeleton className="size-full rounded-lg" />
            </div>
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          <div className="flex w-60 shrink-0 flex-col gap-2 border-r border-border p-3">
            <Skeleton className="h-8" />
            <Skeleton className="h-8" />
            {Array.from({ length: 6 }, (_, i) => (
              <Skeleton key={i} className="h-10" />
            ))}
          </div>
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 p-4">
            <Skeleton className="h-5 w-32" />
            {Array.from({ length: 8 }, (_, i) => (
              <Skeleton key={i} className="h-7" />
            ))}
          </div>
        </div>
      )
    );
  const q = query.trim().toLowerCase();
  const changed = (n: string) => !!ed.changes?.[n];
  const page = pages.find((p) => p.name === selected);
  return (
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
            <Input className="h-8 pl-8" placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
        </div>
        <ul className="min-h-0 flex-1 overflow-auto px-2 pb-2">
          {(tab === "pages"
            ? pages.filter((p) => !q || p.path.toLowerCase().includes(q) || blockLabel(p.name).toLowerCase().includes(q)).map((p) => ({ name: p.name, title: blockLabel(p.name, ed.blocks[p.name]?.body), sub: p.path }))
            : others.filter((b) => !q || b.name.toLowerCase().includes(q)).map((b) => ({ name: b.name, title: blockLabel(b.name), sub: b.type }))
          ).map((row) => (
            <li key={row.name}>
              <button
                onClick={() => setSelected(row.name)}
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
                {changed(row.name) && <span className="size-1.5 shrink-0 rounded-full bg-warning" title="Changed in this draft" />}
              </button>
            </li>
          ))}
        </ul>
      </aside>
      )}
      <section className={cn("flex flex-col", withPreview ? "w-[400px] shrink-0 border-r border-border" : "min-w-0 flex-1")}>
        <div className={cn("flex min-h-0 flex-1 flex-col", !withPreview && "mx-auto w-full max-w-3xl")}>
          {selected ? <BlockEditor key={selected} name={selected} isPage={!!page} onOpen={setSelected} /> : <p className="p-6 text-sm text-muted-foreground">Pick a page or a block.</p>}
        </div>
      </section>
      {withPreview && (
        <DraftPreview
          path={page?.path.includes(":") || page?.path.includes("*") ? "/" : (page?.path ?? "/")}
          picker={
            <Select value={page ? page.name : ""} onValueChange={setSelected}>
              <SelectTrigger size="xs" className="w-72 max-w-full bg-background text-xs" aria-label="Page">
                <SelectValue placeholder={selected ? blockLabel(selected) : "Pick a page"} />
              </SelectTrigger>
              <SelectContent>
                {pages.map((p) => (
                  <SelectItem key={p.name} value={p.name}>
                    <span className="font-medium">{blockLabel(p.name, ed.blocks[p.name]?.body)}</span>
                    <span className="text-muted-foreground">{p.path}</span>
                    {changed(p.name) && <span className="size-1.5 rounded-full bg-warning" title="Changed in this draft" />}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
      )}
    </div>
  );
}

type Screen = { kind: "list" } | { kind: "section"; index: number } | { kind: "seo" };

/** The left panel of a page or block, laid out like Studio's compact editor: one header row, then the section list (with
 * the add button at its foot), a section's form, or the page's own fields. Uses Studio's SectionList, AddSectionModal,
 * MakeReusableModal, PageHeaderInputs and SchemaFormPanel padding; the writes go through our draft store. */
function BlockEditor({ name, isPage, onOpen }: { name: string; isPage: boolean; onOpen(name: string): void }) {
  const ed = useEditor();
  const [screen, setScreen] = useState<Screen>({ kind: "list" });
  const [adding, setAdding] = useState(false);
  const [reusable, setReusable] = useState<number | null>(null);
  const loaded = ed.blocks[name];
  useEffect(() => {
    if (!loaded) void ed.load([name]).catch(() => {});
  }, [name, loaded]);
  const savedBlocks = useMemo(() => Object.keys(ed.index?.entries ?? {}), [ed.index]);
  const decofile = useMemo(() => {
    const out: Obj = {};
    for (const n of savedBlocks) out[n] = ed.blocks[n]?.body ?? { __resolveType: ed.index?.entries[n]?.meta?.type };
    return out;
  }, [savedBlocks, ed.blocks, ed.index]);
  const body = loaded && isObj(loaded.body) ? loaded.body : {};
  const raw = (Array.isArray(body.sections) ? body.sections : null) as RawSection[] | null;
  const parsed = useMemo(() => (raw ? parseSections(raw, decofile, true) : []), [raw, decofile]);
  const current = screen.kind === "section" ? parsed[screen.index] : undefined;
  const sharedKey = current?.isSavedBlock && raw ? savedBlockKey(raw[(screen as { index: number }).index]!, current) : null;
  useEffect(() => {
    if (sharedKey && !ed.blocks[sharedKey]) void ed.load([sharedKey]).catch(() => {});
  }, [sharedKey]);

  if (!ed.meta) return <p className="p-6 text-sm text-muted-foreground">This site has no schema yet. Publish the site's schema to edit its content.</p>;
  if (!loaded)
    return (
      <div className="flex flex-col gap-2 p-4">
        <Skeleton className="h-5 w-32" />
        <Skeleton className="mt-2 h-4 w-20" />
        {Array.from({ length: 8 }, (_, i) => (
          <Skeleton key={i} className="h-7" />
        ))}
      </div>
    );
  const meta = ed.meta;
  const assetBase = ed.draft?.previewUrl ? new URL(ed.draft.previewUrl).origin : null;
  const save = (next: Obj) => ed.edit(name, next);
  const saveSections = (next: RawSection[]) => save({ ...body, sections: next });
  const at = (i: number) => (raw && parsed[i] ? { r: raw[i]!, p: parsed[i]! } : null);
  const replace = (i: number, next: RawSection) => raw && saveSections(raw.map((s, j) => (j === i ? next : s)));
  const title = blockLabel(name, body);

  const back = (
    <button
      type="button"
      onClick={() => setScreen({ kind: "list" })}
      title="Back"
      aria-label="Back"
      className="inline-flex size-6 shrink-0 items-center justify-center rounded-[var(--studio-control-radius,var(--radius-md))] text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
    >
      <ChevronLeft className="size-4" />
    </button>
  );
  const header = (titleText: string, subtitle?: string, actions?: ReactNode, global?: boolean) => (
    <div className={cn("flex shrink-0 items-center gap-2 border-b px-3 py-2.5", global && "border-global-section/22 bg-global-section/12 dark:bg-global-section/16")}>
      {screen.kind !== "list" && back}
      {global && <Globe01 className="size-4 shrink-0 text-global-section-fg dark:text-global-section-fg-dark" />}
      <div className="flex min-w-0 flex-1 flex-col leading-tight">
        <span className="truncate text-sm font-semibold">{titleText}</span>
        {subtitle && <span className="truncate text-xs text-muted-foreground">{subtitle}</span>}
      </div>
      {actions}
    </div>
  );
  const panel = (children: ReactNode) => (
    <ScrollArea className="min-h-0 flex-1 [&_[data-slot=scroll-area-viewport]>div]:!block">
      <div className="min-w-0 max-w-full overflow-x-hidden px-6 py-4">
        <div className="mx-auto max-w-2xl">{children}</div>
      </div>
    </ScrollArea>
  );

  // A section's form; a shared (saved) section edits the saved block itself, as Studio's global mode does.
  if (screen.kind === "section" && raw && current) {
    const i = screen.index;
    if (sharedKey) {
      const shared = ed.blocks[sharedKey];
      return (
        <>
          {header(current.label, "Global section: changes apply to every page that uses it", undefined, true)}
          {shared && isObj(shared.body) ? (
            panel(<BlockForm key={sharedKey} meta={meta} assetBase={assetBase} savedBlocks={savedBlocks} value={shared.body} omit={["name"]} onChange={(v) => ed.edit(sharedKey, v)} />)
          ) : (
            <div className="p-4">
              <Skeleton className="h-32" />
            </div>
          )}
        </>
      );
    }
    const r = raw[i]!;
    const lazy = isLazyWrapper(r);
    const inner = (lazy ? unwrapLazy(r) : r) as Obj;
    return (
      <>
        {header(current.label, title)}
        {panel(<BlockForm key={`${name}#${i}`} meta={meta} assetBase={assetBase} savedBlocks={savedBlocks} value={inner} onChange={(v) => replace(i, (lazy ? wrapLazy(v) : v) as RawSection)} />)}
      </>
    );
  }

  // The page's own fields: name, path and the rest of its form (SEO…), sections excluded.
  if (screen.kind === "seo" || !raw) {
    const page = isPage ? pagesOf(ed.index!, meta).find((p) => p.name === name) : undefined;
    return (
      <>
        {header(raw ? "SEO" : title, raw ? title : undefined)}
        {panel(
          <div className="space-y-4">
            {page && (
              <PageHeaderInputs
                pageKey={name}
                initialName={String(body.name ?? title)}
                initialPath={String(body.path ?? page.path)}
                onFieldChange={(field, value) => save({ ...body, [field]: value })}
              />
            )}
            <BlockForm meta={meta} assetBase={assetBase} savedBlocks={savedBlocks} value={body} onChange={save} omit={["sections", ...(page ? ["name", "path"] : [])]} />
          </div>,
        )}
      </>
    );
  }

  return (
    <>
      {header(
        title,
        isPage ? String(body.path ?? "") : undefined,
        <Tooltip>
          <TooltipTrigger asChild>
            <Button type="button" variant="outline" size="icon-sm" aria-label={isPage ? "Edit SEO" : "Edit fields"} className="shrink-0" onClick={() => setScreen({ kind: "seo" })}>
              <CreditCardSearch size={14} />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{isPage ? "Edit SEO" : "Edit fields"}</TooltipContent>
        </Tooltip>,
      )}
      <div className="flex min-h-0 flex-1 flex-col">
        <ScrollArea className="min-h-0 flex-1 [&_[data-slot=scroll-area-viewport]>div]:!block">
          <div className="py-2">
            <div className="px-2">
              <SectionList
                listKey={name}
                rawSections={raw}
                sections={parsed}
                meta={meta}
                decofile={decofile}
                selectedIndex={null}
                onSelect={(index) => setScreen({ kind: "section", index })}
                onReorder={(from, to) => saveSections(arrayMove([...raw], from, to))}
                onDelete={(index) => saveSections(raw.filter((_, j) => j !== index))}
                onDuplicate={(index) => {
                  const next = [...raw];
                  next.splice(index + 1, 0, cloneSection(raw[index]!));
                  saveSections(next);
                }}
                onMakeReusable={setReusable}
                onToggleHidden={(index) => {
                  const x = at(index);
                  const next = x && (x.p.isHidden ? showSection(x.r, true) : hideSection(x.r, meta));
                  if (next) replace(index, next);
                }}
                onAddVariant={(index) => {
                  const x = at(index);
                  const res = x && appendSectionVariant(x.r, x.p, undefined, meta, true);
                  if (!res) return void toast.error("This section can't have variants.");
                  replace(index, res.section);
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
              />
            </div>
          </div>
        </ScrollArea>
        <div className="shrink-0 border-t p-2">
          <AddSectionButton canAddSection onAddSection={() => setAdding(true)} />
        </div>
      </div>
      <AddSectionModal
        open={adding}
        onOpenChange={setAdding}
        meta={meta}
        decofile={decofile}
        previewBaseUrl={null}
        onSelect={(entry) => {
          const at = newSectionIndex(parsed);
          saveSections([...raw.slice(0, at), { __resolveType: entry.resolveType } as RawSection, ...raw.slice(at)]);
          setAdding(false);
          setScreen({ kind: "section", index: at });
        }}
      />
      <MakeReusableModal
        open={reusable !== null}
        onOpenChange={(v) => !v && setReusable(null)}
        defaultBlockId={reusable !== null ? suggestBlockId(parsed[reusable]?.label ?? "") : ""}
        onSubmit={(blockId) => {
          const x = reusable !== null ? at(reusable) : null;
          if (!x || reusable === null) return;
          const problem = validateBlockId(blockId, decofile, meta);
          if (problem) return void toast.error(problem);
          const un = unwrapSection(x.r, x.p, decofile, true);
          if (!un) return void toast.error("This section can't be saved as a global section.");
          ed.edit(blockId, { ...(un.data as Obj), name: blockId });
          replace(reusable, { __resolveType: blockId } as RawSection);
          setReusable(null);
        }}
      />
    </>
  );
}

/** The site on the current draft (`?__draft=<pointer>`); it reloads after each save, when the pointer moves. */
export function DraftPreview({ path, picker }: { path: string; picker?: ReactNode }) {
  const ed = useEditor();
  const [nonce, setNonce] = useState(0);
  const src = ed.previewOf(path);
  if (!src && ed.draft)
    return <div className="flex flex-1 items-center justify-center p-6 text-sm text-muted-foreground">Set a preview server in Settings to preview drafts.</div>;
  if (!src)
    return (
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-10 shrink-0 items-center justify-center border-b border-border px-3">{picker ?? <Skeleton className="h-4 w-48" />}</div>
        <div className="min-h-0 flex-1 bg-muted/40 p-2">
          <Skeleton className="size-full rounded-lg" />
        </div>
      </div>
    );
  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-border px-3 text-xs text-muted-foreground">
        <span className={cn("min-w-0 truncate", picker ? "w-40 shrink" : "flex-1")}>
          {new URL(src).host}
          {path}
        </span>
        {picker && <div className="flex min-w-0 flex-1 justify-center">{picker}</div>}
        <Button variant="ghost" size="icon-xs" aria-label="Reload" onClick={() => setNonce(nonce + 1)}>
          <RefreshCw01 size={12} />
        </Button>
        <Button variant="ghost" size="icon-xs" aria-label="Open in a new tab" asChild>
          <a href={src} target="_blank" rel="noreferrer">
            <LinkExternal01 size={12} />
          </a>
        </Button>
      </div>
      <div className="min-h-0 flex-1 bg-muted/40 p-2">
        <iframe key={`${src}#${nonce}`} src={src} title="Draft preview" className="size-full rounded-lg border border-border bg-white" />
      </div>
    </div>
  );
}
