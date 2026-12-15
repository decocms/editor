// The route params of a template page (`/:slug/p`, `/busca/*`): one chip each in the preview bar, as the v7 admin had.
// A chip opens a field with suggestions: the values of the addresses of this page already opened in the preview (links
// followed), so no extra fetch. Any typed value is used as is.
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
export function suggestionsOf(template: string, name: string, seen: readonly string[]): string[] {
  const out: string[] = [];
  for (const p of [...seen].reverse()) {
    const v = valuesOf(template, p)?.[name];
    if (v && !out.includes(v)) out.push(v);
  }
  return out;
}

export function PathParamChips({
  template,
  values,
  seen,
  onChange,
}: {
  template: string;
  values: ParamValues;
  /** Addresses of this page already opened in the preview. */
  seen: readonly string[];
  onChange(values: ParamValues): void;
}) {
  return (
    <>
      {paramsOf(template).map((name) => (
        <ParamChip key={name} name={name} value={values[name] ?? ""} options={suggestionsOf(template, name, seen)} onPick={(v) => onChange({ ...values, [name]: v })} />
      ))}
    </>
  );
}

function ParamChip({ name, value, options, onPick }: { name: string; value: string; options: string[]; onPick(value: string): void }) {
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
            "focus-ring flex h-7 max-w-32 min-w-0 shrink items-center gap-1 rounded-full px-2 text-xs whitespace-nowrap outline-none transition-colors hover:bg-secondary-hover",
            value ? "bg-background" : "border border-dashed border-warning bg-warning/10 text-foreground",
          )}
        >
          <span className="shrink-0 text-muted-foreground">{name === "*" ? "*" : `:${name}`}</span>
          <span className="min-w-0 truncate font-medium">{value || "fill"}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="center" className="w-72 p-0">
        <Command shouldFilter={false} loop>
          <CommandInput size="sm" placeholder={name === "*" ? "category/subcategory" : `Type a ${label}…`} value={query} onValueChange={setQuery} autoFocus />
          <CommandList className="max-h-64">
            {typed && (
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
            {!typed && !hits.length && <CommandEmpty>Type a value, or follow a link to this page in the preview.</CommandEmpty>}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
