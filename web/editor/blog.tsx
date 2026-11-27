// Blog: the records of the deco blog app (posts, authors, categories), saved blocks under `collections/blog/<kind>/<id>`
// whose type is the app's loader (`blog/loaders/Blogpost.ts`…) with the payload in `post` / `author` / `category`.
// Edited in the draft like any block, with the loader's schema form. Only for sites whose schema has the blog app.
// Studio's planning states (draft, generating, review) and AI helpers are not here.
import { Badge } from "@decocms/ui/components/badge.tsx";
import { Button } from "@decocms/ui/components/button.tsx";
import { Input } from "@decocms/ui/components/input.tsx";
import { Skeleton } from "@decocms/ui/components/skeleton.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { ArrowLeft, Plus, SearchMd, Trash01 } from "@untitledui/icons";
import { useEffect, useMemo, useState } from "react";
import { BlockForm } from "./schema-form";
import { useEditor } from "./store";

type Kind = "posts" | "authors" | "categories";
const KINDS: Kind[] = ["posts", "authors", "categories"];
const RT: Record<Kind, string> = { posts: "blog/loaders/Blogpost.ts", authors: "blog/loaders/Author.ts", categories: "blog/loaders/Category.ts" };
const WRAP: Record<Kind, string> = { posts: "post", authors: "author", categories: "category" };
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const hex = (n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, "0")).join("");

function emptyPayload(kind: Kind): Obj {
  if (kind === "posts")
    return { title: "Untitled post", excerpt: "", slug: `untitled-${hex(4)}`, date: new Date().toISOString().slice(0, 10), image: "", alt: "", authors: [], categories: [], content: "" };
  if (kind === "authors") return { name: "New author", email: "", avatar: "" };
  return { name: "New category", slug: `category-${hex(3)}` };
}

function titleOf(kind: Kind, body: unknown): string {
  const p = isObj(body) && isObj(body[WRAP[kind]]) ? (body[WRAP[kind]] as Obj) : {};
  return String(p.title ?? p.name ?? "") || "Untitled";
}

export function BlogView() {
  const ed = useEditor();
  const [kind, setKind] = useState<Kind>("posts");
  const [open, setOpen] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const loaders = ed.meta?.manifest?.blocks?.loaders ?? {};
  const hasBlog = Object.hasOwn(loaders, RT.posts);
  const names = useMemo(() => {
    if (!ed.index) return [];
    return Object.entries(ed.index.entries)
      .filter(([n, e]) => ed.index!.draft[n]?.operation !== "delete" && (e.meta?.type === RT[kind] || n.startsWith(`collections/blog/${kind}/`)))
      .map(([n]) => n);
  }, [ed.index, kind]);
  const missing = names.filter((n) => !ed.blocks[n]);
  useEffect(() => {
    if (missing.length) void ed.load(missing).catch(() => {});
  }, [missing.join("|")]);

  if (ed.error) return <p className="p-6 text-sm text-destructive">{ed.error}</p>;
  if (!ed.index || !ed.meta)
    return (
      <div className="p-6">
        <Skeleton className="h-32" />
      </div>
    );
  if (!hasBlog) return <p className="p-6 text-sm text-muted-foreground">This site doesn't use the deco blog app (no blog/loaders/Blogpost.ts in its schema).</p>;
  if (!ed.draft)
    return (
      <div className="flex flex-col items-start gap-2 p-6 text-sm">
        <p className="text-muted-foreground">Changes are made in a draft. You have no draft on this site yet.</p>
        <Button size="sm" variant="outline" onClick={() => void ed.ensureDraft()}>
          Start a draft
        </Button>
      </div>
    );

  if (open && ed.blocks[open]) {
    const body = isObj(ed.blocks[open]!.body) ? (ed.blocks[open]!.body as Obj) : {};
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">
          <Button variant="ghost" size="icon-sm" aria-label="Back" onClick={() => setOpen(null)}>
            <ArrowLeft size={16} />
          </Button>
          <span className="min-w-0 flex-1 truncate text-sm font-medium">{titleOf(kind, body)}</span>
          {ed.changes?.[open] && <Badge size="sm" variant="warning">Changed</Badge>}
          <Button
            variant="ghost"
            size="sm"
            onClick={async () => {
              await ed.remove(open);
              setOpen(null);
            }}
          >
            <Trash01 size={14} /> Delete
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto">
          <div className="mx-auto max-w-2xl p-6">
            <BlockForm
              meta={ed.meta}
              assetBase={ed.draft.previewUrl ? new URL(ed.draft.previewUrl).origin : null}
              savedBlocks={Object.keys(ed.index.entries)}
              value={body}
              omit={["name"]}
              onChange={(v) => ed.edit(open, { ...v, name: open, __resolveType: RT[kind] })}
            />
          </div>
        </div>
      </div>
    );
  }

  const rows = names
    .map((n) => ({ n, title: titleOf(kind, ed.blocks[n]?.body), body: ed.blocks[n]?.body }))
    .filter((r) => !q || r.title.toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => {
      const d = (x: unknown) => String((isObj(x) && isObj(x.post) && (x.post as Obj).date) || "");
      return d(b.body).localeCompare(d(a.body)) || a.title.localeCompare(b.title);
    });
  const create = () => {
    const key = `collections/blog/${kind}/${hex(8)}`;
    ed.edit(key, { name: key, __resolveType: RT[kind], [WRAP[kind]]: emptyPayload(kind) });
    setOpen(key);
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 border-b border-border px-6 py-3">
        <div className="flex rounded-lg bg-muted p-0.5 text-sm">
          {KINDS.map((k) => (
            <button key={k} className={cn("rounded-md px-3 py-1 capitalize", kind === k ? "bg-background font-medium shadow-xs" : "text-muted-foreground")} onClick={() => setKind(k)}>
              {k}
            </button>
          ))}
        </div>
        <div className="relative flex-1">
          <SearchMd size={14} className="absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground" />
          <Input className="h-8 pl-8" placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <Button size="sm" onClick={create}>
          <Plus size={14} /> New {kind === "posts" ? "post" : kind === "authors" ? "author" : "category"}
        </Button>
      </div>
      <ul className="min-h-0 flex-1 divide-y divide-border overflow-auto">
        {rows.map((r) => {
          const p = isObj(r.body) && isObj(r.body[WRAP[kind]]) ? (r.body[WRAP[kind]] as Obj) : {};
          return (
            <li key={r.n}>
              <button className="flex w-full items-center gap-3 px-6 py-3 text-left hover:bg-accent/60" onClick={() => setOpen(r.n)} disabled={!r.body}>
                {typeof p.image === "string" && p.image ? <img src={p.image} alt="" className="size-10 rounded-md object-cover" /> : <span className="size-10 rounded-md bg-muted" />}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{r.body ? r.title : "Loading…"}</span>
                  <span className="block truncate text-xs text-muted-foreground">{[p.date, p.slug].filter(Boolean).join(" · ")}</span>
                </span>
                {ed.changes?.[r.n] && <span className="size-1.5 rounded-full bg-warning" title="Changed in this draft" />}
              </button>
            </li>
          );
        })}
        {rows.length === 0 && <li className="px-6 py-4 text-sm text-muted-foreground">Nothing here yet.</li>}
      </ul>
    </div>
  );
}
