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
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@decocms/ui/components/dropdown-menu.tsx";
import { Skeleton } from "@decocms/ui/components/skeleton.tsx";
import { ArrowLeft, ChevronRight, DotsHorizontal, Plus, SearchMd, Trash01 } from "@untitledui/icons";
import { toast } from "sonner";
import { useFocus } from "./focus";
import { useEffect, useMemo, useRef, useState } from "react";
import { CmsError } from "./cms";
import { DraftFailed, ViewOnlyNoDraft, ViewOnlyNotice, DraftBar, DraftBarSkeleton } from "./draft-bar";
import { BlockForm } from "./schema-form";
import { useEditor } from "./store";
import { Group, leave, Row as PhoneRow, SearchField, usePill } from "./pill";
import { List, ListSkeleton, Row } from "./ui/list";
import { SectionBody, SectionHeader } from "./ui/section";
import { Segmented } from "./ui/segmented";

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
  const { on: phone, notify } = useFocus();
  const pill = usePill();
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
  /** The records whose delete is running. */
  const [deleting, setDeleting] = useState<ReadonlySet<string>>(new Set());
  const running = useRef(new Set<string>());
  const mark = (key: string, on: boolean) => {
    running.current[on ? "add" : "delete"](key);
    setDeleting(new Set(running.current));
  };
  /** On a phone the bar offers to undo it. */
  const remove = async (key: string) => {
    if (running.current.has(key)) return;
    const before = ed.blocks[key]?.body;
    // As the live site has it: the undo leaves no change in the draft.
    const discard = !!ed.changes && !ed.changes[key] && !ed.editsWaiting(key);
    const text = tr(kind === "categories" ? "blog.categoryDeleted" : "blog.deleted", { name: titleOf(kind, before) });
    mark(key, true);
    try {
      await ed.remove(key);
    } catch (e) {
      const conflict = e instanceof CmsError && e.code === -32002;
      return void toast.error(tr("blog.couldNotDelete"), {
        description: conflict ? tr("blog.deleteConflict") : e instanceof Error ? e.message : String(e),
        // The next delete takes what is there now.
        action: conflict ? { label: tr("deletePage.deleteAnyway"), onClick: () => void removeNow.current(key) } : undefined,
      });
    } finally {
      mark(key, false);
    }
    // Another record can be open by now.
    setOpen((o) => (o === key ? null : o));
    pill?.hold();
    if (phone) notify({ text, undo: { block: key, before, after: undefined, discard } });
  };
  const removeNow = useRef(remove);
  removeNow.current = remove;
  const opened = open && ed.blocks[open] ? open : null;
  const header = (
    <SectionHeader
      title={phone && ready && opened ? titleOf(kind, ed.blocks[opened]!.body) : tr("editor.blog")}
      views={phone && !opened && (ready ? <Segmented<Kind> label={tr("blog.kinds")} value={kind} onChange={setKind} options={KINDS.map((k) => [k, tr(`blog.kind.${k}`)] as const)} /> : loading && waitingHeader().views)}
      description={tr("blog.description")}
      actions={
        <>
          <DraftBar />
          {ready && !open && ed.canWrite && (
            <Button size="sm" onClick={create} disabled={!ready}>
              <Plus size={14} /> {newLabel}
            </Button>
          )}
        </>
      }
      phone={{
        bar: !ready && !loading ? null : { title: tr(`blog.kind.${kind}`), action: ed.canWrite && !open ? { label: tr("common.new"), name: newLabel, icon: Plus, disabled: !ready, onClick: create } : null },
        back: ready && opened ? { label: tr(`blog.kind.${kind}`), go: () => leave(() => setOpen(null)) } : null,
        end: ready && opened && ed.canWrite && <PostMenu name={titleOf(kind, ed.blocks[opened]!.body)} deleting={deleting.has(opened)} onDelete={() => void remove(opened)} />,
        tools: !opened && (ready ? <SearchField value={q} onChange={setQ} placeholder={tr("common.search")} className="mb-0" /> : loading && waitingHeader().tools),
      }}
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
            ) : status === "none" && ed.draftFailed ? (
              <DraftFailed />
            ) : status === "none" ? (
              <Empty kind="none" title={tr("blog.noDraftYet")} body={tr("blog.changesAreMadeInADraft")} actions={[{ label: tr("blog.startADraft"), primary: true, onClick: () => void ed.ensureDraft().catch(() => {}) }]} />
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
        <div className={cn("flex h-12 shrink-0 items-center gap-2 border-b border-border px-4", phone && "hidden")}>
          <Button variant="ghost" size="icon-sm" aria-label={tr("common.back")} onClick={() => setOpen(null)}>
            <ArrowLeft size={16} />
          </Button>
          <span className="min-w-0 flex-1 truncate text-sm font-medium">{titleOf(kind, body)}</span>
          {ed.changes?.[open] && <Badge size="sm" variant="warning">{tr("common.changed")}</Badge>}
          {ed.canWrite && (
            <Button variant="ghost" size="sm" disabled={deleting.has(open)} onClick={() => void remove(open)}>
              <Trash01 size={14} /> {tr("common.delete")}
            </Button>
          )}
        </div>
        <div className="min-h-0 flex-1 overflow-auto">
          <div className={cn("mx-auto max-w-2xl p-6", phone && "px-4 pt-1 pb-4")}>
            {!ed.canWrite && <ViewOnlyNotice className="mb-3" />}
            <div inert={!ed.canWrite || deleting.has(open)}>
            <BlockForm
              block={open}
              meta={ed.meta}
              assetBase={ed.draft.previewUrl ? new URL(ed.draft.previewUrl).origin : null}
              savedBlocks={Object.keys(ed.index.entries)}
              value={body}
              omit={["name"]}
              // The whole record is one group: on a phone it is open, so that its fields are the screen.
              expanded={phone ? [WRAP[kind]] : undefined}
              onChange={(v) => ed.edit(open, { ...v, name: open, __resolveType: RT[kind] })}
            />
            </div>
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
      {!phone && <Filters kind={kind} onKind={setKind} query={q} onQuery={setQ} />}
      <SectionBody
        empty={
          rows.length === 0 &&
          (q ? (
            <Empty kind="results" title={tr("common.nothingMatchesYourSearch")} />
          ) : (
            <Empty kind="none" title={tr("blog.nothingHereYet")} actions={ed.canWrite ? [{ label: newLabel, primary: true, onClick: create }] : undefined} />
          ))
        }
      >
        {phone && rows.length > 0 && (
          <div className="px-4 pt-0.5 pb-4">
            <Group>
              {rows.map((r) => {
                const { img, meta } = lineOf(kind, r.body);
                return (
                  <PhoneRow
                    key={r.n}
                    whole
                    disabled={!r.body}
                    onClick={() => setOpen(r.n)}
                    lead={img && <img src={img} alt="" className="size-10 shrink-0 rounded-lg object-cover" />}
                    sub={meta}
                    end={
                      <>
                        {ed.changes?.[r.n] && <span role="img" aria-label={tr("common.changedInThisDraft")} className="size-2 shrink-0 rounded-full bg-warning" />}
                        <ChevronRight size={18} className="shrink-0 text-muted-foreground" />
                      </>
                    }
                  >
                    {r.body ? r.title : tr("common.loading")}
                  </PhoneRow>
                );
              })}
            </Group>
          </div>
        )}
        {!phone && <List label={kind}>
          {rows.map((r) => {
            const { img, meta } = lineOf(kind, r.body);
            return (
              <Row
                key={r.n}
                onClick={() => setOpen(r.n)}
                disabled={!r.body}
                thumb={img ? <img src={img} alt="" className="size-full object-cover" /> : <span />}
                title={r.body ? r.title : tr("common.loading")}
                pill={ed.changes?.[r.n] && <Badge size="sm" variant="warning">{tr("common.changed")}</Badge>}
                meta={meta}
              />
            );
          })}
        </List>}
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

/** A record's picture and its line in a list. */
function lineOf(kind: Kind, body: unknown): { img: string | null; meta: string | undefined } {
  const p = isObj(body) && isObj(body[WRAP[kind]]) ? (body[WRAP[kind]] as Obj) : {};
  return {
    img: typeof p.image === "string" && p.image ? p.image : typeof p.avatar === "string" && p.avatar ? p.avatar : null,
    meta: [p.date, p.slug].filter(Boolean).join(" · ") || undefined,
  };
}

/** The rare actions of an open record, on a phone. */
function PostMenu({ name, deleting, onDelete }: { name: string; deleting: boolean; onDelete(): void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={tr("deletePage.moreFor", { name })} className="size-11 shrink-0">
          <DotsHorizontal size={18} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem variant="destructive" disabled={deleting} onSelect={onDelete} className="min-h-11 min-w-36">
          <Trash01 size={16} /> {tr(deleting ? "deletePage.deleting" : "common.delete")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The list while it loads. */
function BodySkeleton() {
  if (!useFocus().on) return <ListSkeleton thumb rows={5} />;
  return (
    <div className="px-4 pt-0.5 pb-4" aria-busy="true">
      <Group>
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="flex h-13 flex-col justify-center gap-2 px-3.5">
            <Skeleton className="h-3.5 w-2/5" />
            <Skeleton className="h-3 w-24" />
          </div>
        ))}
      </Group>
    </div>
  );
}

/** The header's own rows on a phone, with nothing to tap yet: the list does not move down when it arrives. */
const waitingHeader = () => ({
  views: <Segmented<Kind> label={tr("blog.kinds")} value="posts" onChange={() => {}} disabled options={KINDS.map((k) => [k, tr(`blog.kind.${k}`)] as const)} />,
  tools: (
    <div inert>
      <SearchField value="" onChange={() => {}} placeholder={tr("common.search")} className="mb-0" />
    </div>
  ),
});

/** Blog before the site opens: its header (draft pill) over the loading list. */
export function BlogSkeleton() {
  const { on } = useFocus();
  const { views, tools } = waitingHeader();
  return (
    <>
      <SectionHeader title={tr("editor.blog")} description={tr("blog.description")} views={on && views} actions={<DraftBarSkeleton />} phone={{ tools, bar: { action: { label: tr("common.new"), name: tr("blog.newPost"), icon: Plus, disabled: true } } }} />
      <SectionBody loading skeleton={<BodySkeleton />} />
    </>
  );
}
