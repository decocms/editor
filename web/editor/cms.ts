// The client of the hosted CMS (Blocks v8), through this app's backend (Host.cms): the typed CMS tools
// (src/cms/tools.ts), the same ones agents call. Drafts, the content JSON-RPC (cms.index, cms.blocks, blocks.apply,
// changes.*, schema.get), publish, releases, rollback. See docs/architecture.md, "Editor".
import { tr } from "@/i18n/use-t.ts";
import { getLocale } from "../i18n/locale-store";
import { INDEX_STUB, INDEX_STUB_REFS } from "@/cms/block-body";
import type { LiveMeta } from "@/components/sections-editor/resolve-schema";
import type { CmsToolName } from "../../src/cms/tools";
import { pageMultivariate } from "./variants";
import { onlyReads, SERVER_TIMING_META } from "../../src/cms/names";
import { ASKS, pauseMs } from "./ask-again";

export type { CmsToolName };

/**
 * How the editor calls a CMS tool of its site (the Host gives one per transport: `app.callServerTool` inside an MCP
 * host, `POST /api/:org/:site/tools/:name` standalone). `body` is the tool's structured result; on an error, `status`
 * is the CMS's status and `body` has `error` and `code`. `timing`: the answer's Server-Timing (standalone: the header;
 * MCP: the result's `_meta`, SERVER_TIMING_META), null when it has none.
 */
export type CmsTransport = (tool: CmsToolName, args: Record<string, unknown>) => Promise<{ status: number; body: unknown; timing?: string | null; lost?: boolean }>;

/** A tool result (MCP's `CallToolResult`) as `{ status, body }`, with its Server-Timing when its `_meta` has one. */
export function toolAnswer(r: { isError?: boolean; structuredContent?: unknown; content?: Array<{ type: string; text?: string }>; _meta?: Record<string, unknown> }): {
  status: number;
  body: unknown;
  timing: string | null;
  /** The answer is not the server's (a host's own error, a cut-off call): what the call did is not known. */
  lost?: boolean;
} {
  const meta = r._meta?.[SERVER_TIMING_META];
  const timing = typeof meta === "string" ? meta : null;
  const body = (r.structuredContent ?? null) as { status?: unknown; error?: unknown } | null;
  if (!r.isError) return { status: 200, body, timing };
  const text = r.content?.find((c) => c.type === "text")?.text;
  return { status: typeof body?.status === "number" ? body.status : 502, body: body && typeof body.error === "string" ? body : { error: text ?? tr("cms.theCallFailed"), ...(body ?? {}) }, timing, ...(typeof body?.status === "number" ? {} : { lost: true }) };
}

/** An HTTP answer of the tools route. `body`: its JSON, null when it had none (a proxy's error page, a cut-off answer). */
export function httpAnswer(status: number, body: unknown): ReturnType<typeof toolAnswer> {
  const r = body as (Parameters<typeof toolAnswer>[0] & { error?: unknown; message?: unknown }) | null;
  if (r && (r.structuredContent !== undefined || r.isError !== undefined)) return toolAnswer(r);
  // Refused before the tool ran (no access, deco Studio did not answer): `{ error, status }`. Other JSON is a proxy's.
  if (r && status >= 400 && typeof r.error === "string") return { status, body: { status, error: typeof r.message === "string" ? r.message : `HTTP ${status}` }, timing: null };
  const failed = { status: status >= 400 ? status : 502, body: { error: `HTTP ${status}` }, timing: null };
  return status >= 400 && status < 500 ? failed : { ...failed, lost: true };
}

export interface DraftRow {
  name: string;
  slug: string;
  createdBy: string;
  via: string;
  createdAt: string;
  /** The display name and color (deco Editor's drafts index), when someone set them. */
  label?: string | null;
  color?: string | null;
  /** The draft's own preview address (a pull request's deploy preview), when it does not preview on the site's. */
  previewServerUrl?: string | null;
}

/** A publish or rollback whose purge of latest.json at the CDN failed: the edge may show the old release for up to 1 h. */
export interface PurgeFailure {
  ok: false;
  error: string;
}

/** One page of releases (`GET releases`). */
export interface ReleasesPage {
  live: string | null;
  revisions: Array<{ id: string; status: "current" | "listed" | "unreadable"; meta?: { previous: string | null; author: string; via: string; message: string; publishedAt: string } }>;
  nextCursor: string | null;
}

export interface DraftResource extends DraftRow {
  etag: string | null;
  /** `<host>/sites/<site>/drafts/<slug>/index.json@<token>`; the token changes on every save. */
  pointer: string | null;
  /** `<preview origin>/?__draft=<pointer>`, or null when the site has no preview server. */
  previewUrl: string | null;
}

export interface IndexEntry {
  version: string;
  meta?: { type?: string; path?: string; refs?: string[]; noIndex?: boolean };
}

export interface DraftMark {
  operation: "set" | "delete";
  version: string;
  editor: { userId: string; at: string } | null;
}

export interface ContentIndex {
  /** The draft's token: it moves on every save. */
  revision: string;
  /** The live release, or null when nothing is published. */
  resolvedRef: string | null;
  entries: Record<string, IndexEntry>;
  draft: Record<string, DraftMark>;
}

export interface Change {
  kind: "set" | "delete";
  version: string;
  baseVersion: string | null;
}

/** `changes.get`: both sides of each entry. */
export interface ChangesGetResult {
  entries: Record<string, { kind: "set" | "delete" | null; before: Record<string, unknown> | null; after: Record<string, unknown> | null; version: string | null; baseVersion: string | null }>;
  diagnostics?: Array<{ name?: string; side: "before" | "after"; message?: string }>;
}

/** The JSON-RPC code of a storage that did not answer. A save can have written some blocks (`data.landed`). */
export const UNAVAILABLE = -32008;

export class CmsError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string | number,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

/** The server's refusals that a person can meet when a change is saved or published. Its own texts are in English. */
const SERVER_TEXT = {
  unavailable: "cms.error.unavailable",
  internal: "cms.error.server",
  malformed: "cms.error.server",
  production_moved: "cms.error.productionMoved",
  publish_unknown: "cms.releaseUnknown",
  too_large: "cms.error.tooLarge",
  not_published: "cms.error.notPublished",
  revision_not_found: "cms.error.releaseGone",
  draft_not_found: "cms.error.draftGone",
  forbidden: "cms.error.forbidden",
} as const;
/** Of the content calls (JSON-RPC). -32602 says which value is wrong: it keeps its words. Any other: the server failed. */
const RPC_TEXT: Record<number, "cms.error.changed" | "cms.error.unavailable"> = { [-32002]: "cms.error.changed", [-32008]: "cms.error.unavailable" };

/** The text of a server's error. English keeps the server's own words, which say more. In another language: the text of
 * its code, else one general line for a server's failure; a refusal with no text here keeps its words. */
export function serverText(text: string, status: number, code?: string | number): string {
  if (getLocale() === "en") return text;
  const key = typeof code === "number" ? RPC_TEXT[code] : SERVER_TEXT[code as keyof typeof SERVER_TEXT];
  return key ? tr(key) : typeof code === "number" ? (code === -32602 ? text : tr("cms.error.server")) : status >= 500 ? tr("cms.error.server") : text;
}

/** Draft names: the server's rule (src/cms/names.ts), stricter than Studio's (no empty, `.` or `..` segment). */
export { DRAFT_NAME } from "../../src/cms/names";

/** What the editor reads when it opens a draft: the schema, the index and the changes. */
export interface DraftBoot {
  schema: LiveMeta | null;
  index: ContentIndex & { notModified: false };
  changes: { revision: string; changes: Record<string, Change> };
}

/** This browser's copies of a schema and of indexes, revalidated with `ifNoneMatch` (memory, and localStorage when it can). */
class ConditionalCache {
  private mem = new Map<string, unknown>();
  constructor(private readonly scope: string | null) {}
  private key = (k: string) => `editor:cms:${this.scope}:${k}`;
  get<T>(k: string): T | null {
    if (!this.scope) return null;
    if (this.mem.has(k)) return this.mem.get(k) as T;
    try {
      const raw = localStorage.getItem(this.key(k));
      return raw ? (JSON.parse(raw) as T) : null;
    } catch {
      return null;
    }
  }
  set(k: string, v: unknown) {
    if (!this.scope) return;
    this.mem.set(k, v);
    try {
      const raw = JSON.stringify(v);
      // Large sites have a schema and an index of ~0.5 MB each: keep them, but never fill the origin's quota.
      if (raw.length < 2_000_000) localStorage.setItem(this.key(k), raw);
    } catch {
      try {
        localStorage.removeItem(this.key(k));
      } catch {}
    }
  }
}

/** How many page versions with page variants a browser remembers per site (CmsClient.hasPageVariants). */
export const PAGE_VARIANT_HINTS = 200;
const PAGE_VARIANTS_KEY = "pageVariants";
/** How many page names a browser remembers per site whose last body read had page variants (CmsClient.hasPageVariants). */
export const PAGE_VARIANT_NAME_HINTS = 500;
const PAGE_VARIANT_NAMES_KEY = "pageVariantNames";

/**
 * The page's client of a site (`scope` = `<org>/<site>`), shared: the standalone page starts the last draft's boot
 * read with its script (web/standalone.tsx), and the editor that mounts later takes that read from the same client.
 * The transport of the first caller is kept (one Host per page).
 */
const clients = new Map<string, CmsClient>();
export function cmsClient(call: CmsTransport, scope: string): CmsClient {
  let c = clients.get(scope);
  if (!c) clients.set(scope, (c = new CmsClient(call, scope)));
  return c;
}

export class CmsClient {
  private readonly cache: ConditionalCache;
  private readonly boots = new Map<string, Promise<DraftBoot>>();
  /** `scope` (`<org>/<site>`) keys this browser's copies of the schema and indexes; without it nothing is kept. */
  constructor(
    private readonly call: CmsTransport,
    scope: string | null = null,
  ) {
    this.cache = new ConditionalCache(scope);
  }

  /** This tab's writes that did not answer yet, how many there were, and the versions they wrote. */
  private readonly writing = new Set<Promise<unknown>>();
  writes = 0;
  readonly wrote = new Set<string>();
  /** Resolves when no write of this tab is in flight, and what waited for it ran. */
  async settled(): Promise<void> {
    while (this.writing.size) await Promise.allSettled(this.writing);
    await new Promise((r) => setTimeout(r));
  }

  /** `seen`: gets the answer's Server-Timing header, when the transport has one. */
  private async json<T>(tool: CmsToolName, args: Record<string, unknown> = {}, seen?: { timing?: string | null }): Promise<T> {
    const sent = this.call(tool, args);
    const calls = (tool === "content_rpc" ? args.calls : []) as Array<{ method: string }>;
    if (tool === "publish" || tool === "rollback" || calls.some((c) => c.method === "blocks.apply" || c.method === "changes.discard")) {
      this.writes++;
      this.writing.add(sent);
      const done = () => this.writing.delete(sent);
      sent.then(done, done);
    }
    // A publish or a rollback with no answer from the server may have gone live: it is not a failure (`publish_unknown`).
    const release = tool === "publish" || tool === "rollback";
    const unknown = () => new CmsError(tr("cms.releaseUnknown"), 502, "publish_unknown");
    const r = await sent.catch((e: unknown) => {
      throw release ? unknown() : e;
    });
    if (release && (r.lost || (r.status < 400 && typeof (r.body as { result?: unknown } | null)?.result !== "string"))) throw unknown();
    if (seen) seen.timing = r.timing ?? null;
    if (r.status >= 400) {
      const b = (r.body ?? {}) as { error?: string; code?: string; data?: unknown };
      throw new CmsError(serverText(b.error || `HTTP ${r.status}`, r.status, b.code), r.status, b.code, b.data);
    }
    return r.body as T;
  }

  /** A one-use ticket of the site's watch channel (./watch.ts). */
  watchTicket = () => this.json<{ ticket: string }>("watch_site");
  listDrafts = () => this.json<{ drafts: DraftRow[] }>("list_drafts").then((r) => r.drafts);
  createDraft = (name: string) => this.json<DraftResource & { created: boolean }>("create_draft", { draft: name });
  getDraft = (name: string) => this.json<DraftResource>("get_draft", { draft: name });
  deleteDraft = (name: string) => this.json<{ discarded: true }>("delete_draft", { draft: name });
  /** Rename or recolor a draft (its display name; the draft's own name never changes). */
  labelDraft = (name: string, patch: { label?: string; color?: string }) => this.json<DraftRow>("update_draft", { draft: name, ...patch });
  /** `seen`: gets the answer's Server-Timing, for the `publish` flow (perf.ts `saveTiming`). */
  publish = (name: string, message: string, seen?: { timing?: string | null }) =>
    this.json<{ result: "published" | "up-to-date"; revision: string | null; previous?: string; draftEmptied?: boolean; purge?: PurgeFailure }>("publish", { draft: name, message }, seen);
  rollback = (revision: string, message: string) => this.json<{ result: "published" | "up-to-date"; revision: string; purge?: PurgeFailure }>("rollback", { revision, message });
  releases = (cursor: string | null) => this.json<ReleasesPage>("list_releases", cursor ? { cursor } : {});

  /** One content batch on a draft (`content_rpc`, at most 10 calls). Each answer is a result, or a CmsError. */
  async rpc(draft: string, calls: Array<{ method: string; params?: unknown }>, seen?: { timing?: string | null }): Promise<Array<unknown | CmsError>> {
    const args = { draft, calls: calls.map((c) => ({ method: c.method, params: c.params ?? {} })) };
    const ask = () => this.json<{ results?: Array<{ result?: unknown; error?: { code: number; message: string; data?: unknown } }> }>("content_rpc", args, seen);
    let { results } = await ask();
    // The storage did not answer: the server says so in a good answer, so the transport does not ask again (./ask-again.ts).
    for (let n = 1; n < ASKS && onlyReads("content_rpc", args) && results?.some((a) => a.error?.code === UNAVAILABLE); n++) {
      await new Promise((r) => setTimeout(r, pauseMs(n)));
      ({ results } = await ask());
    }
    return calls.map((_, i) => {
      const a = results?.[i];
      if (!a) return new CmsError(tr("cms.noAnswer"), 502);
      if (a.error) return new CmsError(serverText(a.error.message, 200, a.error.code), 200, a.error.code, a.error.data);
      if (calls[i]!.method === "blocks.apply") for (const v of Object.values((a.result as { versions?: Record<string, string> } | undefined)?.versions ?? {})) this.wrote.add(v);
      return a.result;
    });
  }

  /** One RPC call; throws its error. */
  async one<T>(draft: string, method: string, params?: unknown): Promise<T> {
    const [r] = await this.rpc(draft, [{ method, params }]);
    if (r instanceof CmsError) throw r;
    return r as T;
  }

  index = (draft: string) => this.one<ContentIndex & { notModified: false }>(draft, "cms.index", {});

  /** The schema, kept by version: `schema.get` with `ifNoneMatch` answers `notModified` while it is the same. */
  private schemaCall() {
    const held = this.cache.get<{ version: string; schema: LiveMeta | null }>("schema");
    return {
      call: { method: "schema.get", params: held ? { ifNoneMatch: held.version } : {} },
      take: (r: unknown): LiveMeta | null => {
        const a = r as { notModified?: boolean; version?: string | null; schema?: unknown };
        if (a.notModified && held) return held.schema;
        const schema = (a.schema as LiveMeta | null | undefined) ?? null;
        if (a.version) this.cache.set("schema", { version: a.version, schema });
        return schema;
      },
    };
  }

  /** The draft's index, kept by revision: `cms.index` with `ifNoneMatch` answers `notModified` while nothing moved. */
  private indexCall(draft: string) {
    const held = this.cache.get<ContentIndex & { notModified: false }>(`index:${draft}`);
    return {
      call: { method: "cms.index", params: held ? { ifNoneMatch: held.revision } : {} },
      take: (r: unknown): ContentIndex & { notModified: false } => {
        const a = r as ContentIndex & { notModified: boolean };
        if (a.notModified && held) return held;
        this.cache.set(`index:${draft}`, a);
        return a as ContentIndex & { notModified: false };
      },
    };
  }

  /** The index and the changes of a draft, in one request. */
  async indexAndChanges(draft: string): Promise<[ContentIndex & { notModified: false }, { revision: string; changes: Record<string, Change> }]> {
    const idx = this.indexCall(draft);
    const [i, c] = await this.rpc(draft, [idx.call, { method: "changes.list" }]);
    if (i instanceof CmsError) throw i;
    if (c instanceof CmsError) throw c;
    return [idx.take(i), c as { revision: string; changes: Record<string, Change> }];
  }

  /** The schema, the index and the changes of a draft, in one request (one set of Studio checks, not three). */
  private async readBoot(draft: string): Promise<DraftBoot> {
    const sc = this.schemaCall();
    const idx = this.indexCall(draft);
    const [s, i, c] = await this.rpc(draft, [sc.call, idx.call, { method: "changes.list" }]);
    for (const a of [s, i, c]) if (a instanceof CmsError) throw a;
    return { schema: sc.take(s), index: idx.take(i), changes: c as DraftBoot["changes"] };
  }

  /** Start reading a draft's boot data ahead (the draft the person used last), before the drafts list answers. */
  prefetchBoot(draft: string) {
    if (this.boots.has(draft)) return;
    const p = this.readBoot(draft);
    p.catch(() => {});
    this.boots.set(draft, p);
  }

  /** A draft's boot data: the prefetched read when there is one (used once), else a new read. */
  boot(draft: string): Promise<DraftBoot> {
    const p = this.boots.get(draft);
    this.boots.delete(draft);
    return p ? p.catch(() => this.readBoot(draft)) : this.readBoot(draft);
  }

  async schema(draft: string): Promise<LiveMeta | null> {
    const r = await this.one<{ schema?: unknown; notModified?: boolean }>(draft, "schema.get", {});
    return (r.schema as LiveMeta | null | undefined) ?? null;
  }

  /** Bodies of saved blocks (the draft copy wins), 50 names per call, 10 calls per batch. */
  async blocks(draft: string, names: string[]): Promise<{ blocks: Record<string, unknown>; versions: Record<string, string> }> {
    const out = { blocks: {} as Record<string, unknown>, versions: {} as Record<string, string> };
    const chunks: string[][] = [];
    for (let i = 0; i < names.length; i += 50) chunks.push(names.slice(i, i + 50));
    for (let i = 0; i < chunks.length; i += 10) {
      const answers = await this.rpc(
        draft,
        chunks.slice(i, i + 10).map((n) => ({ method: "cms.blocks", params: { names: n } })),
      );
      for (const a of answers) {
        if (a instanceof CmsError) throw a;
        const r = a as { blocks: Record<string, unknown>; versions: Record<string, string> };
        Object.assign(out.blocks, r.blocks);
        Object.assign(out.versions, r.versions);
      }
    }
    this.notePageVariants(out);
    return out;
  }

  /**
   * Whether the page's `sections` are page variants, as far as this browser knows before reading its body: this very
   * version was read here with them (a version names one body, its content hash, so that holds while the page is
   * unchanged), or else the last body of the page `name` read here had them. The second is a guess for a version never
   * read here (a save, a publish or another person's change since): page variants are rarely added or removed, so the
   * page most likely still has them. The preview uses it before the page's body arrives: its first address already
   * forces the page variant, and the preview does not load again when the body does. A wrong guess costs what no
   * guess cost before: the body's address loads once more.
   */
  hasPageVariants(version: string | null | undefined, name?: string | null): boolean {
    if (!version) return false;
    if ((this.cache.get<string[]>(PAGE_VARIANTS_KEY) ?? []).includes(version)) return true;
    return !!name && (this.cache.get<string[]>(PAGE_VARIANT_NAMES_KEY) ?? []).includes(name);
  }

  /** Keeps the versions of the page bodies read that have page variants (the newest PAGE_VARIANT_HINTS), and the names
   *  of the pages whose last body read had them (the newest PAGE_VARIANT_NAME_HINTS; a body read without them drops
   *  its name). */
  private notePageVariants(r: { blocks: Record<string, unknown>; versions: Record<string, string> }) {
    const read = Object.entries(r.blocks).filter(([, body]) => !!body && typeof body === "object");
    const withVariants = read.filter(([, body]) => pageMultivariate((body as Record<string, unknown>).sections)).map(([k]) => k);
    const without = new Set(read.map(([k]) => k).filter((k) => !withVariants.includes(k)));
    const found = withVariants.filter((k) => !!r.versions[k]).map((k) => r.versions[k]!);
    const held = this.cache.get<string[]>(PAGE_VARIANTS_KEY) ?? [];
    if (found.length && !found.every((v) => held.includes(v)))
      this.cache.set(PAGE_VARIANTS_KEY, [...held.filter((v) => !found.includes(v)), ...found].slice(-PAGE_VARIANT_HINTS));
    const names = this.cache.get<string[]>(PAGE_VARIANT_NAMES_KEY) ?? [];
    const kept = names.filter((n) => !without.has(n) && !withVariants.includes(n));
    const next = [...kept, ...withVariants].slice(-PAGE_VARIANT_NAME_HINTS);
    if (next.length !== names.length || next.some((n, i) => n !== names[i])) this.cache.set(PAGE_VARIANT_NAMES_KEY, next);
  }

  /**
   * Save whole block bodies into the draft. `ifMatch` is the draft's own version of each name: null when the draft
   * does not hold it, "tombstone" when the draft deletes it. `ifLive` (editor addition): the live version each body was
   * built on, null when not live; when live moved since, a conflict with `data.live`. A conflict throws CmsError -32002.
   */
  apply = (draft: string, p: { set?: Record<string, unknown>; delete?: string[]; ifMatch: Record<string, string | null>; ifLive?: Record<string, string | null> }) =>
    this.one<{ revision: string; versions: Record<string, string> }>(draft, "blocks.apply", p);

  /**
   * A save and what follows it, in one request: `blocks.apply`, then `changes.list` and `cms.draft` (the draft
   * resource with its new preview pointer) read after it. `draft` is null when Studio has no `cms.draft` (the caller
   * reads the draft itself then); `changes` is null when that read failed. The save's own error throws. `timing`: the
   * answer's Server-Timing header (null when the transport has none), for the `save` flow (perf.ts `saveTiming`).
   */
  async save(
    draft: string,
    p: { set?: Record<string, unknown>; delete?: string[]; ifMatch: Record<string, string | null>; ifLive?: Record<string, string | null> },
  ): Promise<{ revision: string; versions: Record<string, string>; changes: Record<string, Change> | null; draft: DraftResource | null; timing: string | null }> {
    const seen: { timing?: string | null } = {};
    const [applied, changes, resource] = await this.rpc(
      draft,
      [{ method: "blocks.apply", params: p }, { method: "changes.list" }, { method: "cms.draft" }],
      seen,
    );
    if (applied instanceof CmsError) throw applied;
    const r = applied as { revision: string; versions: Record<string, string> };
    return {
      ...r,
      timing: seen.timing ?? null,
      changes: changes instanceof CmsError ? null : (changes as { changes: Record<string, Change> }).changes,
      draft: resource instanceof CmsError ? null : (resource as DraftResource),
    };
  }

  changes = (draft: string) => this.one<{ revision: string; changes: Record<string, Change> }>(draft, "changes.list", {});
  /** Both sides of changed entries (`changes.get`, at most 20 names a call): the base (live) and the draft. */
  changesGet = (draft: string, names: string[]) => this.one<ChangesGetResult>(draft, "changes.get", { names });
  /** Discard changes; `ifMatch` (the draft's version of each) refuses it with a conflict when one changed since. */
  discard = (draft: string, names: string[], ifMatch?: Record<string, string | null>) => this.one<unknown>(draft, "changes.discard", ifMatch ? { names, ifMatch } : { names });
}

/** The page blocks of the index: entries whose type is a page type of the schema, sorted by path. */
export function pagesOf(index: ContentIndex, meta: LiveMeta | null): Array<{ name: string; path: string; type: string }> {
  const pageTypes = new Set(Object.keys(meta?.manifest?.blocks?.pages ?? {}));
  if (pageTypes.size === 0) pageTypes.add("page");
  return Object.entries(index.entries)
    .filter(([name, e]) => e.meta?.type && pageTypes.has(e.meta.type) && index.draft[name]?.operation !== "delete")
    .map(([name, e]) => ({ name, path: e.meta?.path ?? "", type: e.meta!.type! }))
    .sort((a, b) => (a.path === "/" ? -1 : b.path === "/" ? 1 : a.path.localeCompare(b.path)));
}

/** A readable name for a saved block key (`pages-Category%20Page-69217` → `Category Page`). */
export function blockLabel(name: string, body?: unknown): string {
  const own = (body as { name?: unknown } | undefined)?.name;
  if (typeof own === "string" && own.trim()) return own;
  let s = name;
  try {
    s = decodeURIComponent(name);
  } catch {}
  return s.replace(/^pages-/, "").replace(/-[0-9a-f]{5,}$/i, "");
}

/** The blocks `names` like Studio's hosted decofile: loaded bodies, and index stubs (type and refs) for the rest. Only
 * for code that checks `isIndexStub`: a value copied from a stub must never be saved. */
export function decofileWithStubs(names: string[], blocks: Record<string, { body: unknown }>, index: Pick<ContentIndex, "entries"> | null): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const n of names) {
    const body = blocks[n]?.body;
    if (body !== undefined) out[n] = body;
    else {
      const m = index?.entries[n]?.meta;
      out[n] = { [INDEX_STUB]: true, ...(m?.type ? { __resolveType: m.type } : {}), ...(m?.refs ? { [INDEX_STUB_REFS]: m.refs } : {}) };
    }
  }
  return out;
}
