// Blog: the records of the deco blog app (posts, authors, categories), saved blocks under `collections/blog/<kind>/<id>`
// whose type is the app's loader (`blog/loaders/Blogpost.ts`…) with the payload in `post` / `author` / `category`.
// Edited in the draft like any block, with the loader's schema form. Only for sites whose schema has the blog app.
// Studio's planning states (draft, generating, review) and AI helpers are not here.
import { tr } from "@/i18n/use-t.ts";
import { DOCS, Empty, EmptyWithPrompt } from "./empty";
import { Badge } from "@decocms/ui/components/badge.tsx";
import { Button } from "@decocms/ui/components/button.tsx";
import { Input } from "@decocms/ui/components/input.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { ArrowLeft, Plus, SearchMd, Trash01 } from "@untitledui/icons";
import { useFocus, useFocusAction } from "./focus";
import { useEffect, useMemo, useState } from "react";
import { ViewOnlyNoDraft, DraftBar, DraftBarSkeleton } from "./draft-bar";
import { BlockForm } from "./schema-form";
import { useEditor } from "./store";
import { List, ListSkeleton, Row } from "./ui/list";
import { SectionBody, SectionHeader } from "./ui/section";

type Kind = "posts" | "authors" | "categories";
const KINDS: Kind[] = ["posts", "authors", "categories"];
const RT: Record<Kind, string> = { posts: "blog/loaders/Blogpost.ts", authors: "blog/loaders/Author.ts", categories: "blog/loaders/Category.ts" };
const WRAP: Record<Kind, string> = { posts: "post", authors: "author", categories: "category" };
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const hex = (n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, "0")).join("");

function emptyPayload(kind: Kind): Obj {
  if (kind === "posts")
    return { title: tr("blog.untitledPost"), excerpt: "", slug: `untitled-${hex(4)}`, date: new Date().toISOString().slice(0, 10), image: "", alt: "", authors: [], categories: [], content: "" };
  if (kind === "authors") return { name: tr("blog.newAuthor"), email: "", avatar: "" };
  return { name: tr("blog.newCategory"), slug: `category-${hex(3)}` };
}

function titleOf(kind: Kind, body: unknown): string {
  const p = isObj(body) && isObj(body[WRAP[kind]]) ? (body[WRAP[kind]] as Obj) : {};
  return String(p.title ?? p.name ?? "") || tr("blog.untitled");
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

  const status = ed.draftStatus;
  const loading = status === "loading" || status === "creating" || (status === "ready" && (!ed.index || !ed.meta));
  const newLabel = tr(kind === "posts" ? "blog.newPost" : kind === "authors" ? "blog.newAuthor" : "blog.newCategory");
  const ready = !ed.error && !loading && status === "ready" && hasBlog;
  const create = () => {
    const key = `collections/blog/${kind}/${hex(8)}`;
    ed.edit(key, { name: key, __resolveType: RT[kind], [WRAP[kind]]: emptyPayload(kind) });
    setOpen(key);
  };
  useFocusAction({ label: newLabel, icon: Plus, run: create, disabled: !ready || !!open });
  const phone = useFocus().on;
  const header = (
    <SectionHeader
      title={tr("editor.blog")}
      description={tr("blog.description")}
      actions={
        <>
          <DraftBar />
          {(ready || (phone && loading)) && !open && (
            <Button size="sm" onClick={create} disabled={!ready}>
              <Plus size={14} /> {newLabel}
            </Button>
          )}
        </>
      }
    />
  );
  if (!ready || !ed.draft || !ed.index || !ed.meta)
    return (
      <>
        {header}
        <SectionBody
          error={ed.error}
          loading={loading}
          skeleton={<BodySkeleton />}
          empty={
            status === "none" && !ed.canWrite ? (
              <ViewOnlyNoDraft />
            ) : status === "none" ? (
              <Empty kind="none" title={tr("blog.noDraftYet")} body={tr("blog.changesAreMadeInADraft")} actions={[{ label: tr("blog.startADraft"), primary: true, onClick: () => void ed.ensureDraft() }]} />
            ) : (
              <EmptyWithPrompt title={tr("blog.noBlogOnThisSite")} body={tr("blog.addTheDecoBlogAppTo")} docs={[DOCS.blog]} task="Install and set up the deco blog app for {site} in this repository" />
            )
          }
        />
      </>
    );

  if (open && ed.blocks[open]) {
    const body = isObj(ed.blocks[open]!.body) ? (ed.blocks[open]!.body as Obj) : {};
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {header}
        <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">          <Button variant="ghost" size="icon-sm" aria-label={tr("common.back")} onClick={() => setOpen(null)}>
            <ArrowLeft size={16} />
          </Button>
          <span className="min-w-0 flex-1 truncate text-sm font-medium">{titleOf(kind, body)}</span>
          {ed.changes?.[open] && <Badge size="sm" variant="warning">{tr("common.changed")}</Badge>}
          <Button
            variant="ghost"
            size="sm"
            onClick={async () => {
              await ed.remove(open);
              setOpen(null);
            }}
          >
            <Trash01 size={14} /> {tr("common.delete")}
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto">
          <div className="mx-auto max-w-2xl p-6">
            <BlockForm
              block={open}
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
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {header}
      <Filters kind={kind} onKind={setKind} query={q} onQuery={setQ} />
      <SectionBody
        empty={
          rows.length === 0 &&
          (q ? (
            <Empty kind="results" title={tr("common.nothingMatchesYourSearch")} />
          ) : (
            <Empty kind="none" title={tr("blog.nothingHereYet")} actions={[{ label: newLabel, primary: true, onClick: create }]} />
          ))
        }
      >
        <List label={kind}>
          {rows.map((r) => {
            const p = isObj(r.body) && isObj(r.body[WRAP[kind]]) ? (r.body[WRAP[kind]] as Obj) : {};
            const img = typeof p.image === "string" && p.image ? p.image : typeof p.avatar === "string" && p.avatar ? p.avatar : null;
            return (
              <Row
                key={r.n}
                onClick={() => setOpen(r.n)}
                disabled={!r.body}
                thumb={img ? <img src={img} alt="" className="size-full object-cover" /> : <span />}
                title={r.body ? r.title : tr("common.loading")}
                pill={ed.changes?.[r.n] && <Badge size="sm" variant="warning">{tr("common.changed")}</Badge>}
                meta={[p.date, p.slug].filter(Boolean).join(" · ") || undefined}
              />
            );
          })}
        </List>
      </SectionBody>
    </div>
  );
}

/** The kinds and the search, over the list. */
function Filters({ kind, onKind, query, onQuery }: { kind: Kind; onKind(k: Kind): void; query: string; onQuery(q: string): void }) {
  return (
    <div className="flex items-center gap-2 border-b border-border px-4 py-2">
      <div className="flex rounded-lg bg-muted p-0.5 text-sm">
        {KINDS.map((k) => (
          <button key={k} className={cn("rounded-md px-3 py-1", kind === k ? "bg-background font-medium shadow-xs" : "text-muted-foreground")} onClick={() => onKind(k)}>
            {tr(`blog.kind.${k}`)}
          </button>
        ))}
      </div>
      <div className="relative flex-1">
        <SearchMd size={14} className="absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground" />
        <Input className="h-8 pl-8" placeholder={tr("common.search")} value={query} onChange={(e) => onQuery(e.target.value)} />
      </div>
    </div>
  );
}

/** The list while it loads; on a phone with its filters, so the rows do not move down when they arrive. */
function BodySkeleton() {
  const phone = useFocus().on;
  return (
    <>
      {phone && (
        <div inert>
          <Filters kind="posts" onKind={() => {}} query="" onQuery={() => {}} />
        </div>
      )}
      <ListSkeleton thumb rows={5} />
    </>
  );
}

/** Blog before the site opens: its header (draft pill) over the loading list. */
export function BlogSkeleton() {
  const phone = useFocus().on;
  const newPost = (
    <Button size="sm" disabled>
      <Plus size={14} /> {tr("blog.newPost")}
    </Button>
  );
  return (
    <>
      <SectionHeader title={tr("editor.blog")} description={tr("blog.description")} actions={phone ? newPost : <DraftBarSkeleton />} />
      <SectionBody loading skeleton={<BodySkeleton />} />
    </>
  );
}
