// A link pasted in the page picker: the pages whose path template (`/:slug/p`, `/busca/*`) matches it, the most
// specific first, to open one at that address with its query. A click on the address in the bar opens the picker; no
// param is edited alone (Gimenes, deco.chat message 3431). No fetch: it matches the pages already loaded.
import { tr } from "@/i18n/use-t.ts";
import { CommandGroup, CommandItem } from "@decocms/ui/components/command.tsx";
import { splitPathTemplate } from "@/components/sections-editor/page-path-utils";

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

/** The path as a person reads it: `/cole%C3%A7%C3%A3o` is `/coleção`. A `%` that says nothing stays. */
export function decodedPath(path: string): string {
  try {
    return decodeURIComponent(path).normalize("NFC");
  } catch {
    return path;
  }
}

/** The pages whose path matches `address` (a template, or the same fixed path), the most specific first. A `*` that
 * would match nothing (`/` against `/*`) does not count. */
export function pagesForAddress<P extends { path: string }>(pages: readonly P[], address: string): P[] {
  const path = address.split(/[?#]/)[0] ?? "";
  const norm = (p: string) => decodedPath(p.replace(/\/+$/, "") || "/");
  return pages
    .filter((p) => {
      if (!p.path.startsWith("/")) return false;
      if (!paramsOf(p.path).length) return norm(p.path) === norm(path);
      const v = valuesOf(p.path, path);
      return !!v && Object.values(v).every((x) => x !== "");
    })
    .sort((a, b) => specificity(b.path) - specificity(a.path));
}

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
    <CommandGroup heading={tr("pathParams.pagesFor", { address })}>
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
