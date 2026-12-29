// The Editor's page picker: a search field, the pages changed in this draft first, then every page, and "Add page",
// which opens Studio's create-page dialog (name, path, template) and saves the new page into the draft.
import { tr } from "@/i18n/use-t.ts";
import { useEffect, useMemo, useState, type FormEvent, type RefObject } from "react";
import { Check, ChevronDown, ChevronSelectorVertical, LayoutAlt01, Plus } from "@untitledui/icons";
import { Button } from "@decocms/ui/components/button.tsx";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from "@decocms/ui/components/command.tsx";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@decocms/ui/components/dialog.tsx";
import { Input } from "@decocms/ui/components/input.tsx";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@decocms/ui/components/popover.tsx";
import { Spinner } from "@decocms/ui/components/spinner.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { normalizePagePath, validatePagePath } from "@/components/sections-editor/page-path-utils";
import { isLegacyPageResolveType } from "@/components/sections-editor/page-types";
import type { LiveMeta } from "@/components/sections-editor/resolve-schema";
import { findNewPageResolveType } from "@/components/sections-editor/section-catalog";
import { defaultPageSeoResolveType } from "@/components/sections-editor/seo-schema";
import { GROW_ROWS, useGrowingRows } from "./growing-rows";
import { AddressMatches, looksLikeAddress } from "./path-params";
import type { SchemaStatus } from "./store";
import { BigButton, PillOver, usePill } from "./pill";

export interface PickerPage {
  name: string;
  path: string;
  label: string;
  changed: boolean;
}

/** The pages matching the search (by name or path), split into those changed in the draft and the rest, in order. */
export function groupPages(pages: PickerPage[], query: string): { changed: PickerPage[]; rest: PickerPage[] } {
  const q = query.trim().toLowerCase();
  const hit = q ? pages.filter((p) => p.label.toLowerCase().includes(q) || p.path.toLowerCase().includes(q)) : pages;
  return { changed: hit.filter((p) => p.changed), rest: hit.filter((p) => !p.changed) };
}

/** Studio's key for a new page block (`pages-<name>-<uuid>`). */
export function newPageKey(name: string): string {
  return `pages-${encodeURIComponent(name)}-${crypto.randomUUID()}`;
}

/** Why a new page's path can't be used (Studio's messages), or null. */
export function newPagePathError(path: string, pages: Array<{ path: string }>): string | null {
  const invalid = validatePagePath(path);
  if (invalid) return invalid;
  const p = path.trim();
  if (pages.some((x) => normalizePagePath(x.path) === normalizePagePath(p))) return tr("pagePicker.aPageWithPathAlreadyExists", { path: p });
  return null;
}

/** An empty new page typed from the site's schema, as Studio builds it for a Blocks site: the schema's page type and
 * its SEO type; with no schema published yet, Blocks' built-in `page` and no SEO. Throws while the schema is unread. */
export function emptyPageBody(name: string, path: string, meta: LiveMeta | null, schema: SchemaStatus): Record<string, unknown> {
  if (!meta) {
    if (schema === "missing") return { name, path, sections: [], __resolveType: "page" };
    throw new Error(tr("pagePicker.stillLoading"));
  }
  const type = findNewPageResolveType(meta);
  if (isLegacyPageResolveType(type)) {
    return { name, path, sections: [], seo: { __resolveType: "website/sections/Seo/SeoV2.tsx" }, __resolveType: type };
  }
  const seo = defaultPageSeoResolveType(meta);
  return { name, path, sections: [], ...(seo ? { seo: { __resolveType: seo } } : {}), __resolveType: type };
}

/** The open page is highlighted when the picker opens: past the first rows, it goes first in its group. */
export function currentInSight(groups: { changed: PickerPage[]; rest: PickerPage[] }, current: string | null): { changed: PickerPage[]; rest: PickerPage[] } {
  const at = groups.rest.findIndex((p) => p.name === current);
  if (at < 0 || groups.changed.length + at < GROW_ROWS) return groups;
  return { changed: groups.changed, rest: [groups.rest[at]!, ...groups.rest.slice(0, at), ...groups.rest.slice(at + 1)] };
}

/** The open picker: its search and rows. It exists only while the picker is open, so an edit of the page or a letter in the
 * search draws only what it changes. */
function PickerList({
  pages,
  current,
  onPick,
  onAdd,
  onOpenAddress,
  onClose,
}: {
  pages: PickerPage[];
  current: string | null;
  onPick(name: string): void;
  onAdd(): void;
  onOpenAddress?(name: string, address: string): void;
  onClose(): void;
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(current ?? "");
  const address = looksLikeAddress(query);
  const { changed, rest } = useMemo(() => (address ? { changed: [], rest: [] } : currentInSight(groupPages(pages, query), query.trim() ? null : current)), [pages, query, address, current]);
  const { count, onScroll } = useGrowingRows(changed.length + rest.length, query);
  const row = (p: PickerPage) => (
    <CommandItem
      key={p.name}
      value={p.name}
      aria-current={p.name === current ? "page" : undefined}
      onSelect={() => {
        onPick(p.name);
        onClose();
      }}
      // The open page reads as the hovered row does (no check mark).
      className={cn("h-8 min-h-8 gap-1.5", p.name === current && "bg-accent text-accent-foreground")}
    >
      <span className="min-w-8 shrink truncate font-medium">{p.label}</span>
      <span className="min-w-0 flex-1 shrink-[2] truncate text-muted-foreground">{p.path}</span>
      {p.changed && <span className="size-1.5 shrink-0 rounded-full bg-warning" title={tr("common.changedInThisDraft")} />}
    </CommandItem>
  );
  return (
    <Command shouldFilter={false} value={active} onValueChange={setActive} loop>
      <CommandInput size="sm" placeholder={tr("pagePicker.searchPagesOrPasteALink")} value={query} onValueChange={setQuery} autoFocus />
      <CommandList onScroll={onScroll} className="max-h-[min(20.5rem,calc(var(--radix-popover-content-available-height)-5.5rem))]">
        <CommandEmpty>{tr("pagePicker.noPagesFound")}</CommandEmpty>
        {address && onOpenAddress && (
          <AddressMatches
            query={query}
            pages={pages}
            onOpen={(n, a) => {
              onOpenAddress(n, a);
              onClose();
            }}
          />
        )}
        {changed.length > 0 && <CommandGroup heading={tr("common.changed")}>{changed.slice(0, count).map(row)}</CommandGroup>}
        {rest.length > 0 && count > changed.length && <CommandGroup heading={changed.length ? tr("pagePicker.allPages", { count: rest.length }) : tr("pagePicker.allPages2")}>{rest.slice(0, Math.max(0, count - changed.length)).map(row)}</CommandGroup>}
      </CommandList>
      <CommandSeparator alwaysRender />
      <div className="p-1">
        <button
          type="button"
          className="flex h-8 w-full items-center gap-1.5 rounded-sm px-2 text-sm outline-none hover:bg-accent focus-visible:bg-accent"
          onClick={() => {
            onClose();
            onAdd();
          }}
        >
          <Plus className="size-4 text-muted-foreground" />
          {tr("pagePicker.addPage")}
        </button>
      </div>
    </Command>
  );
}

export function PagePicker({
  pages,
  current,
  label,
  path,
  onPick,
  onAdd,
  anchor,
  onOpenAddress,
}: {
  pages: PickerPage[];
  current: string | null;
  label: string;
  path: string;
  onPick(name: string): void;
  onAdd(): void;
  /** The element the popover centers on (the select with its reload and new-tab buttons); the trigger when absent. */
  anchor?: RefObject<HTMLElement | null>;
  /** Opens a page at a pasted address: the search lists the pages whose path matches it (Gimenes, deco.chat 3404). */
  onOpenAddress?(name: string, address: string): void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      {anchor && <PopoverAnchor virtualRef={anchor as RefObject<HTMLElement>} />}
      <PopoverTrigger asChild>
        <button
          type="button"
          role="combobox"
          aria-expanded={open}
          aria-label={tr("common.page")}
          className="focus-ring flex h-7 min-w-0 flex-1 items-center justify-start gap-1.5 rounded-full bg-muted pr-2.5 pl-2 text-sm whitespace-nowrap outline-none transition-[color,background-color] hover:bg-secondary-hover"
        >
          <LayoutAlt01 size={14} className="shrink-0 text-muted-foreground" />
          <span className="min-w-0 shrink truncate text-xs font-medium">{label}</span>
          <span className="min-w-0 flex-1 truncate text-left text-xs font-normal text-muted-foreground">{path}</span>
          <ChevronDown className="size-3.5 shrink-0 stroke-[1.5] text-muted-foreground" />
        </button>
      </PopoverTrigger>
      {/* At least as wide as the trigger, 28rem at least, centered under the anchor, never past the viewport: long names and paths truncate (the path
          first); about ten rows show, the rest scroll. */}
      <PopoverContent
        align="center"
        className="w-[max(var(--radix-popover-trigger-width),28rem)] max-w-[calc(100vw-1rem)] min-w-(--radix-popover-trigger-width) p-0"
      >
        <PickerList pages={pages} current={current} onPick={onPick} onAdd={onAdd} onOpenAddress={onOpenAddress} onClose={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}

export const BLANK_TEMPLATE = "__blank__";

/** Studio's create-page dialog: name, path and an existing page to start from (or a blank page). */
export function CreatePageDialog({
  open,
  onOpenChange,
  templates,
  initialPath,
  onSubmit,
  back,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  templates: Array<{ name: string; label: string; path: string }>;
  /** The path the dialog opens with (the address the preview shows, when no page answers it). */
  initialPath?: string;
  /** Resolves when created; rejects with the message to show. */
  onSubmit(values: { name: string; path: string; templateKey: string | null }): Promise<void>;
  /** On a phone it is a panel of the pill: the name of where its back button goes. */
  back?: string;
}) {
  const phone = usePill() !== null;
  const [name, setName] = useState(tr("pagePicker.myNewPage"));
  const [path, setPath] = useState("/example-path");
  const [templateKey, setTemplateKey] = useState(BLANK_TEMPLATE);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    if (!open) return;
    setName(tr("pagePicker.myNewPage"));
    setPath(initialPath ?? "/example-path");
    setTemplateKey(BLANK_TEMPLATE);
    setError(null);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = name.trim();
    const p = path.trim();
    if (!n || !p || pending) return;
    const invalid = validatePagePath(p);
    if (invalid) return setError(invalid);
    setError(null);
    setPending(true);
    try {
      await onSubmit({ name: n, path: p, templateKey: templateKey === BLANK_TEMPLATE ? null : templateKey });
    } catch (err) {
      setError(err instanceof Error ? err.message : tr("pagePicker.failedToCreatePage"));
    } finally {
      setPending(false);
    }
  };

  const fields = (
    <>
      <div className="space-y-1.5">
        <label htmlFor="new-page-name" className="text-xs font-medium text-muted-foreground">
          {tr("common.name")}
        </label>
        <Input id="new-page-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={tr("pagePicker.myNewPage")} autoFocus disabled={pending} />
      </div>
      <div className="space-y-1.5">
        <label htmlFor="new-page-path" className="text-xs font-medium text-muted-foreground">
          {tr("pagePicker.path")}
        </label>
        <Input id="new-page-path" value={path} onChange={(e) => setPath(e.target.value)} placeholder="/example-path" disabled={pending} />
      </div>
      {templates.length > 0 && (
        <div className="space-y-1.5">
          <label htmlFor="new-page-template" className="text-xs font-medium text-muted-foreground">
            {tr("pagePicker.template")}
          </label>
          <TemplateSelect id="new-page-template" value={templateKey} onChange={setTemplateKey} templates={templates} disabled={pending} />
        </div>
      )}
      {error && <p className="text-xs text-destructive">{error}</p>}
    </>
  );
  if (phone)
    return (
      <PillOver open={open} onClose={() => !pending && onOpenChange(false)} title={tr("common.newPage")} back={{ label: back ?? tr("common.back"), go: () => !pending && onOpenChange(false) }}>
        <form onSubmit={submit} className="space-y-4 pt-1 **:data-[slot=input]:h-11 [&_button]:min-h-11">
          {fields}
          <BigButton type="submit" disabled={!name.trim() || !path.trim() || pending}>
            {pending && <Spinner className="size-4" />}
            {pending ? tr("common.creating") : tr("common.create")}
          </BigButton>
        </form>
      </PillOver>
    );
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !pending && onOpenChange(false)}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{tr("pagePicker.createNewPage")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-4">{fields}</div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
              {tr("common.cancel")}
            </Button>
            <Button type="submit" disabled={!name.trim() || !path.trim() || pending}>
              {pending ? (
                <>
                  <Spinner className="size-3.5" />
                  {tr("common.creating")}
                </>
              ) : (
                tr("common.create")
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Studio's searchable template picker: "Blank page" first, then every page by name and path. */
function TemplateSelect({
  id,
  value,
  onChange,
  templates,
  disabled,
}: {
  id: string;
  value: string;
  onChange(v: string): void;
  templates: Array<{ name: string; label: string; path: string }>;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const selected = templates.find((t) => t.name === value);
  const q = query.trim().toLowerCase();
  const words = q.split(/\s+/);
  const hits = open ? templates.filter((t) => words.every((w) => `${t.label} ${t.path} ${t.name}`.toLowerCase().includes(w))) : [];
  const { count, onScroll } = useGrowingRows(hits.length, q);
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        setQuery("");
      }}
    >
      <PopoverTrigger asChild>
        <Button id={id} type="button" variant="outline" role="combobox" aria-expanded={open} disabled={disabled} className="w-full justify-between font-normal contain-inline-size">
          <span className="flex min-w-0 items-center gap-2">
            <span className="max-w-full shrink-0 truncate">{selected?.label ?? tr("pagePicker.blankPage")}</span>
            {selected?.path ? <span className="truncate text-muted-foreground">{selected.path}</span> : null}
          </span>
          <ChevronSelectorVertical className="shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-(--radix-popover-trigger-width) p-0">
        <Command shouldFilter={false}>
          <CommandInput placeholder={tr("pagePicker.searchPages")} className="h-9" value={query} onValueChange={setQuery} />
          <CommandList
            onScroll={onScroll}
            // Portalled outside the Dialog, whose scroll lock eats the wheel: scroll the list here.
            onWheel={(e) => {
              e.currentTarget.scrollTop += e.deltaY * (e.deltaMode === 1 ? 16 : 1);
            }}
          >
            <CommandEmpty>{tr("pagePicker.noPagesFound")}</CommandEmpty>
            <CommandGroup>
              {tr("pagePicker.blankPage").toLowerCase().includes(q) && (
                <CommandItem
                  value="Blank page"
                  onSelect={() => {
                    onChange(BLANK_TEMPLATE);
                    setOpen(false);
                    setQuery("");
                  }}
                >
                  {tr("pagePicker.blankPage")}
                  <Check className={cn("ml-auto", value === BLANK_TEMPLATE ? "opacity-100" : "opacity-0")} />
                </CommandItem>
              )}
              {hits.slice(0, count).map((t) => (
                <CommandItem
                  key={t.name}
                  value={`${t.label} ${t.path} ${t.name}`}
                  onSelect={() => {
                    onChange(t.name);
                    setOpen(false);
                    setQuery("");
                  }}
                >
                  <div className="flex min-w-0 flex-col">
                    <span className="truncate">{t.label}</span>
                    <span className="truncate text-xs text-muted-foreground">{t.path}</span>
                  </div>
                  <Check className={cn("ml-auto", value === t.name ? "opacity-100" : "opacity-0")} />
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
