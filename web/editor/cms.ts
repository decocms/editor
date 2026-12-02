// The client of Studio's hosted CMS (Blocks v8), through this app's backend (Host.cms). The protocol is Studio's:
// drafts (R2), the content JSON-RPC (cms.index, cms.blocks, blocks.apply, changes.*, schema.get) and publish.
// See docs/architecture.md, "Editor".
import type { LiveMeta } from "@/components/sections-editor/resolve-schema";

/** How the editor reaches `/api/cms/:site/<path>` (the Host gives one per transport). */
export type CmsTransport = (method: "GET" | "POST" | "DELETE", path: string, body?: unknown) => Promise<{ status: number; body: unknown }>;

export interface DraftRow {
  name: string;
  slug: string;
  createdBy: string;
  via: string;
  createdAt: string;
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

/** Studio's draft names: a letter or digit, then letters, digits, `/ . _ -`, at most 255. */
export const DRAFT_NAME = /^[A-Za-z0-9][A-Za-z0-9/._-]{0,254}$/;

const enc = encodeURIComponent;

export class CmsClient {
  private seq = 0;
  constructor(private readonly call: CmsTransport) {}

  private async json<T>(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<T> {
    const r = await this.call(method, path, body);
    if (r.status >= 400) {
      const b = (r.body ?? {}) as { error?: string; code?: string };
      throw new CmsError(b.error || `HTTP ${r.status}`, r.status, b.code);
    }
    return r.body as T;
  }

  listDrafts = () => this.json<{ drafts: DraftRow[] }>("GET", "drafts").then((r) => r.drafts);
  createDraft = (name: string) => this.json<DraftResource & { created: boolean }>("POST", "drafts", { name });
  getDraft = (name: string) => this.json<DraftResource>("GET", `drafts/${enc(name)}`);
  deleteDraft = (name: string) => this.json<{ discarded: true }>("DELETE", `drafts/${enc(name)}`);
  publish = (name: string, message: string) =>
    this.json<{ result: "published" | "up-to-date"; revision: string | null; previous?: string; draftEmptied?: boolean }>("POST", `drafts/${enc(name)}/publish`, {
      message,
    });
  rollback = (revision: string, message: string) =>
    this.json<{ result: "published" | "up-to-date"; revision: string }>("POST", `releases/${enc(revision)}/rollback`, { message });

  /** One JSON-RPC batch on a draft (at most 10 calls). Each answer is a result, or a CmsError. */
  async rpc(draft: string, calls: Array<{ method: string; params?: unknown }>): Promise<Array<unknown | CmsError>> {
    const ids = calls.map(() => ++this.seq);
    const body = calls.map((c, i) => ({ jsonrpc: "2.0", id: ids[i], method: c.method, params: c.params ?? {} }));
    const r = await this.call("POST", `drafts/${enc(draft)}/rpc`, body);
    if (r.status >= 400) {
      const b = (r.body ?? {}) as { error?: string; code?: string };
      throw new CmsError(b.error || `HTTP ${r.status}`, r.status, b.code);
    }
    const answers = (Array.isArray(r.body) ? r.body : [r.body]) as Array<{ id: number; result?: unknown; error?: { code: number; message: string; data?: unknown } }>;
    const byId = new Map(answers.map((a) => [a.id, a]));
    return ids.map((id) => {
      const a = byId.get(id);
      if (!a) return new CmsError("No answer", 502);
      if (a.error) return new CmsError(a.error.message, 200, a.error.code, a.error.data);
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
    return out;
  }

  /**
   * Save whole block bodies into the draft. `ifMatch` is the draft's own version of each name: null when the draft
   * does not hold it, "tombstone" when the draft deletes it. A conflict throws CmsError code -32002.
   */
  apply = (draft: string, p: { set?: Record<string, unknown>; delete?: string[]; ifMatch: Record<string, string | null> }) =>
    this.one<{ revision: string; versions: Record<string, string> }>(draft, "blocks.apply", p);

  /**
   * A save and what follows it, in one request: `blocks.apply`, then `changes.list` and `cms.draft` (the draft
   * resource with its new preview pointer) read after it. `draft` is null when Studio has no `cms.draft` (the caller
   * reads the draft itself then); `changes` is null when that read failed. The save's own error throws.
   */
  async save(
    draft: string,
    p: { set?: Record<string, unknown>; delete?: string[]; ifMatch: Record<string, string | null> },
  ): Promise<{ revision: string; versions: Record<string, string>; changes: Record<string, Change> | null; draft: DraftResource | null }> {
    const [applied, changes, resource] = await this.rpc(draft, [
      { method: "blocks.apply", params: p },
      { method: "changes.list" },
      { method: "cms.draft" },
    ]);
    if (applied instanceof CmsError) throw applied;
    const r = applied as { revision: string; versions: Record<string, string> };
    return {
      ...r,
      changes: changes instanceof CmsError ? null : (changes as { changes: Record<string, Change> }).changes,
      draft: resource instanceof CmsError ? null : (resource as DraftResource),
    };
  }

  changes = (draft: string) => this.one<{ revision: string; changes: Record<string, Change> }>(draft, "changes.list", {});
  discard = (draft: string, names: string[]) => this.one<unknown>(draft, "changes.discard", { names });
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
