// The address of a template page (`/:slug/p`, `/busca/*`) in the preview bar, as an editable URL: the literal parts as
// text, each `:param` and `*` a segment to click (option A, Gimenes, deco.chat message 3351). A segment opens a field with suggestions: the values of the addresses of this page already opened in the preview (links
// followed), so no extra fetch. Any typed value is used as is. A pasted link (or text made into a path) lists the pages
// whose path matches it, the most specific first, and opens one at that address with its query.
import { useState } from "react";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@decocms/ui/components/command.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "@decocms/ui/components/popover.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { fillPathTemplate, splitPathTemplate, stripSurroundingSlashes } from "@/components/sections-editor/page-path-utils";

export type ParamValues = Record<string, string>;

/** The params of `template` in order (`*` for the catch-all), with no repeats. */
export const paramsOf = (template: string): string[] => [...new Set(splitPathTemplate(template).flatMap((t) => (t.type === "param" ? [t.name] : [])))];

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The param values of `path` (its query ignored) when it is an address of `template`, else null. */
export function valuesOf(template: string, path: string): ParamValues | null {
  const names: string[] = [];
  const re = splitPathTemplate(template)
    .map((t) => {
      if (t.type === "text") return escape(t.text);
      names.push(t.name);
      return t.name === "*" ? "(.*)" : "([^/]+)";
    })
    .join("");
  const m = new RegExp(`^${re}/?$`).exec(path.split(/[?#]/)[0] ?? "");
  if (!m) return null;
  const out: ParamValues = {};
  names.forEach((n, i) => {
    let v = m[i + 1] ?? "";
    try {
      v = decodeURIComponent(v);
    } catch {}
    out[n] ??= v;
  });
  return out;
}

/** The address to preview: the template with every param filled, or null while one is empty. */
export function filledPath(template: string, values: ParamValues): string | null {
  if (paramsOf(template).some((n) => !values[n]?.trim())) return null;
  return fillPathTemplate(template, values);
}

/** The values to suggest for `name`: those of the addresses seen, most recent first, with no repeats. */
/** The address (path and query) of pasted text: a URL of any site, or text made into one (a missing leading `/`; a
 * host with no scheme). Null for text that has no path. */
export function addressFrom(text: string): string | null {
  const t = text.trim();
  if (!t || /\s/.test(t)) return null;
  const parse = (u: string) => {
    try {
      const url = new URL(u);
      return /^https?:$/.test(url.protocol) ? url.pathname.replace(/^\/{2,}/, "/") + url.search : null;
    } catch {
      return null;
    }
  };
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) return parse(t);
  // `www.site.com/x/p` or `site.com.br/x`: a host before the first `/`.
  if (/^[^/?#]+\.[a-z]{2,}(?::\d+)?(\/|$)/i.test(t) && !t.startsWith("/")) return parse(`https://${t}`);
  return parse(`https://x.invalid/${t.replace(/^\/+/, "")}`);
}

/** How specific a template is: literal text wins over `:param`, which wins over `*` (the order the runtime matches in). */
export function specificity(template: string): number {
  let score = 0;
  for (const t of splitPathTemplate(template)) {
    if (t.type === "text") score += t.text.replace(/\//g, "").length * 10 + (t.text.match(/\//g)?.length ?? 0);
    else score += t.name === "*" ? -1000 : -1;
  }
  return score;
}

/** The pages whose path matches `address` (a template, or the same fixed path), the most specific first. A `*` that
 * would match nothing (`/` against `/*`) does not count. */
export function pagesForAddress<P extends { path: string }>(pages: readonly P[], address: string): P[] {
  const path = address.split(/[?#]/)[0] ?? "";
  const norm = (p: string) => p.replace(/\/+$/, "") || "/";
  return pages
    .filter((p) => {
      if (!p.path.startsWith("/")) return false;
      if (!paramsOf(p.path).length) return norm(p.path) === norm(path);
      const v = valuesOf(p.path, path);
      return !!v && Object.values(v).every((x) => x !== "");
    })
    .sort((a, b) => specificity(b.path) - specificity(a.path));
}

export function suggestionsOf(template: string, name: string, seen: readonly string[]): string[] {
  const out: string[] = [];
  for (const p of [...seen].reverse()) {
    const v = valuesOf(template, p)?.[name];
    if (v && !out.includes(v)) out.push(v);
  }
  return out;
}

/** The template's address with its params as editable segments. */
export interface AddressPage {
  name: string;
  label: string;
  path: string;
}

/** The pages that answer the address in `query` (a pasted URL or path), as rows that open the page at that address. */
export function AddressMatches({ query, pages, onOpen }: { query: string; pages: readonly AddressPage[]; onOpen(name: string, address: string): void }) {
  const address = addressFrom(query);
  const hits = address ? pagesForAddress(pages, address) : [];
  if (!address || !hits.length) return null;
  return (
    <CommandGroup heading={`Pages for ${address}`}>
      {hits.map((p) => (
        <CommandItem key={p.name} value={`addr:${p.name}`} onSelect={() => onOpen(p.name, address)} className="h-8 min-h-8 gap-1.5">
          <span className="min-w-8 shrink truncate font-medium">{p.label}</span>
          <span className="min-w-0 flex-1 shrink-[2] truncate text-muted-foreground">{p.path}</span>
        </CommandItem>
      ))}
    </CommandGroup>
  );
}

/** Whether search text reads as an address (a URL or a path) rather than a page name. */
export const looksLikeAddress = (text: string) => /^(https?:\/\/|www\.|\/)|[/?]/.test(text.trim());

export function EditableAddress({
  template,
  values,
  seen,
  onChange,
  pages,
  onOpenAddress,
}: {
  template: string;
  values: ParamValues;
  /** Addresses of this page already opened in the preview. */
  seen: readonly string[];
  onChange(values: ParamValues): void;
  /** Every page, to match a pasted address against (Gimenes, deco.chat message 3407). */
  pages: readonly AddressPage[];
  onOpenAddress(name: string, address: string): void;
}) {
  return (
    <div className="flex min-w-0 flex-1 items-center overflow-hidden pl-1 text-xs whitespace-nowrap" aria-label="Address">
      {splitPathTemplate(template).map((t, i) =>
        t.type === "text" ? (
          <span key={i} className="shrink-0 text-muted-foreground">
            {t.text}
          </span>
        ) : (
          <ParamChip
            key={i}
            name={t.name}
            value={values[t.name] ?? ""}
            options={suggestionsOf(template, t.name, seen)}
            onPick={(v) => onChange({ ...values, [t.name]: v })}
            pages={pages}
            onOpenAddress={onOpenAddress}
          />
        ),
      )}
    </div>
  );
}

function ParamChip({
  name,
  value,
  options,
  onPick,
  pages,
  onOpenAddress,
}: {
  name: string;
  value: string;
  options: string[];
  onPick(value: string): void;
  pages: readonly AddressPage[];
  onOpenAddress(name: string, address: string): void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const label = name === "*" ? "path" : name;
  const typed = name === "*" ? stripSurroundingSlashes(query) : query.trim().replace(/\//g, "");
  const q = query.trim().toLowerCase();
  const hits = options.filter((o) => !q || o.toLowerCase().includes(q));
  const pick = (v: string) => {
    onPick(v);
    setOpen(false);
  };
  // Pasted text goes through the same match as the page search: a URL as is, other text made into a path first.
  const matches = query.trim() && query !== value ? (
    <AddressMatches
      query={query}
      pages={pages}
      onOpen={(n, a) => {
        onOpenAddress(n, a);
        setOpen(false);
      }}
    />
  ) : null;
  const addressFirst = looksLikeAddress(query);
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) setQuery(value);
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Value of ${name === "*" ? "the wildcard" : `:${name}`}`}
          title={name === "*" ? "Fill the * of the path" : `Fill :${name}`}
          className={cn(
            "focus-ring inline-flex h-6 min-w-0 shrink items-center rounded-md px-1 text-xs whitespace-nowrap outline-none transition-colors hover:bg-secondary-hover",
            value ? "font-medium text-foreground underline decoration-dotted underline-offset-4" : "border border-dashed border-warning text-warning",
          )}
        >
          <span className="min-w-0 truncate">{value || (name === "*" ? "*" : `:${name}`)}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="center" className="w-80 p-0">
        <Command shouldFilter={false} loop>
          <CommandInput size="sm" placeholder={name === "*" ? "category/subcategory" : `Type a ${label}…`} value={query} onValueChange={setQuery} autoFocus />
          <CommandList className="max-h-64">
            {addressFirst && matches}
            {typed && !(addressFirst && name !== "*") && (
              <CommandGroup>
                <CommandItem value={`use:${typed}`} onSelect={() => pick(typed)}>
                  Use “{typed}”
                </CommandItem>
              </CommandGroup>
            )}
            {hits.length > 0 && (
              <CommandGroup heading="Opened in the preview">
                {hits.map((o) => (
                  <CommandItem key={o} value={`opt:${o}`} onSelect={() => pick(o)} className={cn(o === value && "bg-accent text-accent-foreground")}>
                    <span className="truncate">{o}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
            {!addressFirst && matches}
            {!typed && !hits.length && <CommandEmpty>Type a value or paste a link, or follow a link to this page in the preview.</CommandEmpty>}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
