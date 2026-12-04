// The site's Durable Object (`CMS_SITE`, one per site, placed in Eastern North America next to the delivery bucket). For
// a site this editor owns (src/cms/direct.ts), it runs every CMS route after the Worker's Studio checks passed: Studio's
// own routes (./studio/routes-cms.ts, vendored with the gates injected), over the R2 bucket and the drafts index in its
// SQLite (./drafts-table.ts), plus the one route of its own, `PATCH drafts/:name` (label and color). Only this Worker
// reaches it (no public route); it trusts the context the Worker sends (`x-editor-ctx`), as before.
//
// Writes of one draft name run one at a time here (create, delete, rename, publish, saves): `ensure` never hands back a
// row that a `discard` is deleting. Publishes of different names stay concurrent; latest.json's `If-Match` orders them.
//
// While a site is held on Studio's routes (CMS_EDITOR_SITES, see direct.ts) the Worker still sends its checked saves
// here as a job on `/rpc` (./legacy.ts).
import { Hono } from "hono";
import type { Env } from "../env";
import { draftsTable, migrate, parseLabelPatch, type DraftsTable } from "./drafts-table";
import { runRpcJob, type RpcJob } from "./legacy";
import { createR2DeliveryStore } from "./r2-store";
import { readLatest } from "./studio/cms-release";
import { createDeliveryPurge, type DeliveryPurge } from "./studio/delivery-purge";
import { deliveryKeys } from "./studio/delivery-store";
import { createCmsRoutes, type CmsEnv, type CmsSite as CmsSiteContext } from "./studio/routes-cms";
import type { CmsVia } from "./studio/shared";

/** What the Worker decided before it called the object (header `x-editor-ctx`, URI-encoded JSON). */
export interface EditorContext {
  userId: string;
  via: CmsVia;
  /** The organization the checks proved owns the site: its id when the project list gave it, else its slug. */
  owner: string;
  /** The project's metadata keys the routes read (preview server), or null when this route did not read it. */
  project: { id: string; metadata: { previewServerUrl?: string | null; productionUrl?: string | null } } | null;
  /** The site's deco.cx domains (publish and rollback), or null when not read. */
  domains: string[] | null;
}

export const CTX_HEADER = "x-editor-ctx";

/**
 * A read-ahead (src/cms/direct.ts): a pure read that the Worker starts here before Studio's checks answer, and whose
 * answer it drops unless they all pass. It has no context: it reads only, the drafts index and the bucket. The reads
 * are `GET drafts`, `GET drafts/:name` (its `previewUrl` is null here; the Worker sets it from the project), `GET
 * releases` and a content RPC of pure reads.
 */
export const READ_AHEAD_HEADER = "x-editor-read-ahead";
const READ_AHEAD_METHODS = new Set(["schema.get", "cms.index", "cms.blocks", "changes.list"]);

/** A JSON-RPC batch (or call) of pure reads that need no context (no preview origin, no user). */
export function isReadAhead(text: string | null): boolean {
  let body: unknown;
  try {
    body = JSON.parse(text ?? "null");
  } catch {
    return false;
  }
  const calls = Array.isArray(body) ? body : [body];
  return calls.length > 0 && calls.length <= 10 && calls.every((c) => READ_AHEAD_METHODS.has((c as { method?: unknown } | null)?.method as string));
}

/** Is this request (`path` below `cms/`, without the site) a read that may start before the checks? */
export function readAheadOf(method: string, path: string, body: string | null): boolean {
  if (method === "GET") return /^drafts$/.test(path) || /^drafts\/[^/]+$/.test(path) || /^releases$/.test(path);
  return method === "POST" && /^drafts\/[^/]+\/rpc$/.test(path) && isReadAhead(body);
}

/** The context of a read-ahead: nothing it reads depends on it, and it writes nothing. */
const READ_AHEAD_CTX: EditorContext = { userId: "", via: "cli", owner: "", project: null, domains: null };

/** Is the edge purge configured? Without it, publish and rollback are refused before they write. */
export const purgeConfigured = (env: Pick<Env, "CF_PURGE_API_TOKEN" | "CF_DELIVERY_ZONE_ID">) => !!(env.CF_PURGE_API_TOKEN && env.CF_DELIVERY_ZONE_ID);

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** The routes that move latest.json. */
const isRelease = (method: string, path: string) => method === "POST" && (/^\/[^/]+\/drafts\/[^/]+\/publish$/.test(path) || /^\/[^/]+\/releases\/[^/]+\/rollback$/.test(path));

export class CmsSite {
  private readonly table: DraftsTable;
  /** Per draft name: the tail of its queue of writes. */
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(
    private readonly state: DurableObjectState,
    private readonly env: Env,
  ) {
    migrate(state.storage.sql);
    this.table = draftsTable(state.storage.sql);
  }

  async fetch(request: Request): Promise<Response> {
    if (!this.env.DELIVERY) return Response.json({ error: "no CMS storage binding", code: "storage_unconfigured" }, { status: 503 });
    const url = new URL(request.url);
    if (url.pathname === "/rpc") return this.legacyRpc(request);
    const method = request.method;
    // Bodies are read once here (the lock needs the name of `POST drafts`), then given to the routes as text.
    const text = method === "GET" || method === "HEAD" ? null : await request.text();
    if (request.headers.get(READ_AHEAD_HEADER) === "1") {
      if (!readAheadOf(method, url.pathname.split("/").slice(2).join("/"), text)) {
        return Response.json({ error: "not a read-ahead", code: "bad_request" }, { status: 400 });
      }
      return this.route(new Request(url, { method, headers: text !== null ? { "content-type": "application/json" } : {}, body: text }), READ_AHEAD_CTX, url.pathname);
    }
    const raw = request.headers.get(CTX_HEADER);
    if (!raw) return Response.json({ error: "no context", code: "bad_request" }, { status: 400 });
    const ctx = JSON.parse(decodeURIComponent(raw)) as EditorContext;
    if (WRITE_METHODS.has(method) && !this.table.claimOwner(ctx.owner)) {
      return Response.json({ error: "This site's drafts belong to another organization.", code: "site_owner_changed" }, { status: 409 });
    }
    const name = lockName(method, url.pathname, text);
    const run = () => this.route(new Request(url, { method, headers: request.headers, body: text }), ctx, url.pathname);
    return name ? this.locked(name, run) : run();
  }

  /** `fn` after every earlier write of `name` here has finished. */
  private async locked(name: string, fn: () => Promise<Response>): Promise<Response> {
    const before = this.locks.get(name) ?? Promise.resolve();
    const mine = before.then(fn, fn);
    const tail = mine.catch(() => {});
    this.locks.set(name, tail);
    try {
      return await mine;
    } finally {
      if (this.locks.get(name) === tail) this.locks.delete(name);
    }
  }

  private async route(request: Request, ctx: EditorContext, path: string): Promise<Response> {
    const t = performance.now();
    const ops = { n: 0, ms: 0 };
    const store = createR2DeliveryStore(this.env.DELIVERY!, {
      trace: (_op, d) => {
        ops.n++;
        ops.ms += d;
      },
    });
    const release = isRelease(request.method, path);
    const purge = recordingPurge(createDeliveryPurge({ zoneId: this.env.CF_DELIVERY_ZONE_ID, apiToken: this.env.CF_PURGE_API_TOKEN }));
    const table = this.table;
    const app = new Hono<CmsEnv>();
    // The one route of our own: a draft's display name and color.
    app.patch("/:site/drafts/:name", async (c) => {
      const patch = parseLabelPatch(await c.req.json().catch(() => null));
      if (!patch) return c.json({ error: "A label (1-80 characters) and/or a color (orange, violet, blue, pink, amber, teal).", code: "invalid_body" }, 400);
      const row = table.setLabel(c.req.param("site"), c.req.param("name"), patch);
      return row ? c.json(row) : c.json({ error: "Draft not found", code: "draft_not_found" }, 404);
    });
    app.route(
      "/",
      createCmsRoutes({
        // Publish and rollback purge latest.json at the edge: without the purge configured they are refused (503
        // hosted_delivery_unconfigured) before they write anything. Everything else needs only the bucket.
        buckets: () => (release && !purgeConfigured(this.env) ? null : { store, purge }),
        draftTable: () => table,
        // The union of the hosts the live release already trusts and the site's deco.cx domains (the Worker read them
        // with the person's token): a host Studio wrote is never dropped.
        siteDomains: async (site) => {
          const live = await readLatest(store, site);
          return [...(ctx.domains ?? []), ...(live?.latest.previewHosts ?? [])];
        },
        gate: async (c): Promise<CmsSiteContext> => ({
          organizationId: ctx.owner,
          site: c.req.param("site") ?? "",
          project: ctx.project ? { id: ctx.project.id, metadata: ctx.project.metadata } : null,
          userId: ctx.userId,
          via: ctx.via,
        }),
      }),
    );
    let res = await app.fetch(request);
    if (release && res.ok) res = await this.afterRelease(res, path, purge);
    const out = new Response(res.body, res);
    out.headers.set("x-do-timing", `${ops.n} ops ${Math.round(ops.ms)}ms run ${Math.round(performance.now() - t)}ms`);
    return out;
  }

  /**
   * After a publish or rollback: an `up-to-date` answer purges latest.json too (Studio's does not, so "publish again"
   * is the retry of a purge that failed), and a failed purge is reported in the answer (`purge`).
   */
  private async afterRelease(res: Response, path: string, purge: ReturnType<typeof recordingPurge>): Promise<Response> {
    const body = (await res.json()) as { result?: string; purge?: unknown } & Record<string, unknown>;
    const site = path.split("/")[1] ?? "";
    if (body.result === "up-to-date") await purge.purge(deliveryKeys.latest(site)).catch(() => {});
    console.log(JSON.stringify({ event: "cms.release", site, path, result: body.result, revision: body.revision ?? null, purge: purge.failure ?? "ok" }));
    if (purge.failure) body.purge = { ok: false, error: purge.failure };
    return Response.json(body, { status: res.status, headers: { "cache-control": "no-store" } });
  }

  private async legacyRpc(request: Request): Promise<Response> {
    const job = (await request.json()) as RpcJob;
    const ops: string[] = [];
    let n = 0;
    let ms = 0;
    const store = createR2DeliveryStore(this.env.DELIVERY!, {
      trace: (op, d) => {
        n++;
        ms += d;
        if (ops.length < 40) ops.push(`${op}:${Math.round(d)}`);
      },
    });
    const t = performance.now();
    const res = await runRpcJob(store, job);
    const out = new Response(res.body, res);
    out.headers.set("x-do-timing", `${n} ops ${Math.round(ms)}ms run ${Math.round(performance.now() - t)}ms`);
    return out;
  }
}

/** The purge, with its last failure kept (the publish code only logs it). */
export function recordingPurge(inner: DeliveryPurge): DeliveryPurge & { failure: string | null } {
  const out = {
    failure: null as string | null,
    async purge(key: string) {
      try {
        await inner.purge(key);
        out.failure = null;
      } catch (e) {
        out.failure = e instanceof Error ? e.message : String(e);
        throw e;
      }
    },
  };
  return out;
}

/** The draft name whose writes this request joins the queue of, or null (reads, releases). */
export function lockName(method: string, path: string, body: string | null): string | null {
  if (method === "GET" || method === "HEAD") return null;
  const parts = path.split("/").slice(2); // ["drafts", name?, action?]
  if (parts[0] !== "drafts") return null;
  if (parts.length === 1 && method === "POST") {
    try {
      const name = (JSON.parse(body ?? "{}") as { name?: unknown }).name;
      return typeof name === "string" ? name : null;
    } catch {
      return null;
    }
  }
  if (!parts[1]) return null;
  let name: string;
  try {
    name = decodeURIComponent(parts[1]);
  } catch {
    return null;
  }
  // A save that only reads (the boot batch, cms.blocks) does not wait behind a publish.
  if (parts[2] === "rpc" && !hasWrites(body)) return null;
  return name;
}

/** A batch that writes the draft (`blocks.apply`, `changes.discard`). */
export function hasWrites(text: string | null): boolean {
  let body: unknown;
  try {
    body = JSON.parse(text ?? "null");
  } catch {
    return false;
  }
  const calls = Array.isArray(body) ? body : [body];
  return calls.some((c) => {
    const m = (c as { method?: unknown } | null)?.method;
    return m === "blocks.apply" || m === "changes.discard";
  });
}
