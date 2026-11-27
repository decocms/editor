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
import { ArrowDown, ArrowLeft, ArrowUp, File06, LayoutAlt01, LinkExternal01, Plus, RefreshCw01, SearchMd, Trash01 } from "@untitledui/icons";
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

function BlockEditor({ name, isPage, onOpen }: { name: string; isPage: boolean; onOpen(name: string): void }) {
  const ed = useEditor();
  const [section, setSection] = useState<number | null>(null);
  const loaded = ed.blocks[name];
  useEffect(() => {
    if (!loaded) void ed.load([name]).catch(() => {});
  }, [name, loaded]);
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
  const body = isObj(loaded.body) ? loaded.body : {};
  const savedBlocks = Object.keys(ed.index?.entries ?? {});
  const assetBase = ed.draft?.previewUrl ? new URL(ed.draft.previewUrl).origin : null;
  const save = (next: Obj) => ed.edit(name, next);
  const sections = Array.isArray(body.sections) ? (body.sections as Obj[]) : null;

  if (section !== null && sections && sections[section]) {
    const raw = sections[section]!;
    const lazy = isLazyWrapper(raw);
    const inner = (lazy ? unwrapLazy(raw) : raw) as Obj;
    const rt = typeof inner.__resolveType === "string" ? inner.__resolveType : "";
    const savedRef = rt in (ed.index?.entries ?? {});
    const title = savedRef ? blockLabel(rt) : resolveSchema(rt, ed.meta)?.title || rt;
    return (
      <>
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-2">
          <Button variant="ghost" size="icon-sm" aria-label="Back to the sections" onClick={() => setSection(null)}>
            <ArrowLeft size={16} />
          </Button>
          <span className="min-w-0 flex-1 truncate text-sm font-medium">{title}</span>
          {lazy && <Badge size="sm">Lazy</Badge>}
        </header>
        <div className="min-h-0 flex-1 overflow-auto p-4">
          {savedRef ? (
            <div className="flex flex-col items-start gap-3 text-sm">
              <p className="text-muted-foreground">This section is the saved block “{blockLabel(rt)}”, shared by other pages.</p>
              <Button variant="outline" size="sm" onClick={() => onOpen(rt)}>
                Edit “{blockLabel(rt)}”
              </Button>
            </div>
          ) : (
            <BlockForm
              key={`${name}#${section}`}
              meta={ed.meta}
              assetBase={assetBase}
              savedBlocks={savedBlocks}
              value={inner}
              onChange={(v) => save({ ...body, sections: sections.map((s, i) => (i === section ? (lazy ? wrapLazy(v) : v) : s)) })}
            />
          )}
        </div>
      </>
    );
  }

  return (
    <>
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{blockLabel(name, body)}</span>
        {ed.changes?.[name] && <Badge size="sm" variant="warning">Changed</Badge>}
      </header>
      <div className="min-h-0 flex-1 overflow-auto">
        {sections && (
          <SectionList
            sections={sections}
            onOpen={setSection}
            onChange={(next) => save({ ...body, sections: next })}
            savedBlocks={savedBlocks}
          />
        )}
        <div className="p-4">
          {isPage && <p className="mb-3 text-xs font-medium tracking-wide text-muted-foreground uppercase">Page settings</p>}
          <BlockForm meta={ed.meta} assetBase={assetBase} savedBlocks={savedBlocks} value={body} onChange={save} omit={sections ? ["sections"] : []} />
        </div>
      </div>
    </>
  );
}

function SectionList({ sections, onOpen, onChange, savedBlocks }: { sections: Obj[]; onOpen(i: number): void; onChange(next: Obj[]): void; savedBlocks: string[] }) {
  const ed = useEditor();
  const decofile = useMemo(() => Object.fromEntries(savedBlocks.map((n) => [n, isObj(ed.blocks[n]?.body) ? ed.blocks[n]!.body : {}])), [savedBlocks, ed.blocks]);
  const parsed = parseSections(sections as never, decofile, true);
  const catalog = Object.keys(ed.meta?.manifest?.blocks?.sections ?? {}).map((rt) => ({ rt, title: resolveSchema(rt, ed.meta!)?.title || rt }));
  const savedSections = savedBlocks.filter((n) => Object.hasOwn(ed.meta?.manifest?.blocks?.sections ?? {}, ed.index?.entries[n]?.meta?.type ?? ""));
  const move = (from: number, to: number) => {
    const next = sections.slice();
    const [x] = next.splice(from, 1);
    next.splice(to, 0, x!);
    onChange(next);
  };
  return (
    <div className="border-b border-border p-2">
      <div className="flex items-center justify-between px-2 py-1">
        <span className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Sections</span>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="xs">
              <Plus size={12} /> Add
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-h-80 w-64 overflow-auto">
            <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Sections</DropdownMenuLabel>
            {catalog.map((c) => (
              <DropdownMenuItem key={c.rt} onSelect={() => onChange([...sections, applySchemaDefaults(resolveSchema(c.rt, ed.meta!), { __resolveType: c.rt }, ed.meta!) as Obj])}>
                {c.title}
              </DropdownMenuItem>
            ))}
            {savedSections.length > 0 && <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Saved blocks</DropdownMenuLabel>}
            {savedSections.map((n) => (
              <DropdownMenuItem key={n} onSelect={() => onChange([...sections, { __resolveType: n }])}>
                {blockLabel(n)}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <ul className="flex flex-col">
        {parsed.map((s, i) => (
          <li key={i} className="group flex items-center gap-1 rounded-lg pr-1 hover:bg-accent/60">
            <button className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left text-sm" onClick={() => onOpen(i)}>
              <span className="w-5 shrink-0 text-right text-xs text-muted-foreground tabular-nums">{i + 1}</span>
              <span className="min-w-0 flex-1 truncate">{s.isSavedBlock ? blockLabel(s.resolveType) : resolveSchema(s.resolveType, ed.meta!)?.title || s.label}</span>
              {s.isSavedBlock && <Badge size="sm">Saved</Badge>}
              {s.isLazy && <Badge size="sm">Lazy</Badge>}
              {s.isMultivariate && <Badge size="sm" variant="info">Variants</Badge>}
            </button>
            <div className="flex opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
              <Button variant="ghost" size="icon-xs" aria-label="Move up" disabled={i === 0} onClick={() => move(i, i - 1)}>
                <ArrowUp size={12} />
              </Button>
              <Button variant="ghost" size="icon-xs" aria-label="Move down" disabled={i === sections.length - 1} onClick={() => move(i, i + 1)}>
                <ArrowDown size={12} />
              </Button>
              <Button variant="ghost" size="icon-xs" aria-label="Remove" onClick={() => onChange(sections.filter((_, j) => j !== i))}>
                <Trash01 size={12} />
              </Button>
            </div>
          </li>
        ))}
        {parsed.length === 0 && <li className="px-2 py-1.5 text-sm text-muted-foreground">No sections yet.</li>}
      </ul>
    </div>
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
