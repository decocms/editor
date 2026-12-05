// The site's Durable Object (`CMS_SITE`, one per site, placed in Eastern North America next to the delivery bucket). For
// a site this editor owns (src/cms/direct.ts), it runs every CMS route after the Worker verified the person's app token
// from deco Studio: Studio's own routes (./studio/routes-cms.ts, vendored with the gates injected), over the R2 bucket
// and the drafts index in its SQLite (./drafts-table.ts), plus routes of its own: `PATCH drafts/:name` (label and color)
// and `GET`/`PATCH settings` (the site's settings, which this editor owns). Only this Worker reaches it (no public
// route); it trusts the context the Worker sends (`x-editor-ctx`), and nothing reaches it before the token is verified.
//
// Every request names the organization of the token (its Studio id): the first write records it as the owner, and any
// request (read or write) of another organization is refused (409 site_owner_changed).
//
// The site's settings (preview server, production address, instant preview) live here. The first request that brings
// them in its token (Studio's project values) imports them once; from then on only `PATCH settings` changes them.
//
// Writes of one draft name run one at a time here (create, delete, rename, publish, saves): `ensure` never hands back a
// row that a `discard` is deleting. Publishes of different names stay concurrent; latest.json's `If-Match` orders them.
//
// While a site is held on Studio's routes (CMS_EDITOR_SITES, see direct.ts) the Worker still sends its checked saves
// here as a job on `/rpc` (./legacy.ts).
import { Hono } from "hono";
import type { SeedSettings } from "../app-token";
import type { Env } from "../env";
import { draftsTable, migrate, parseLabelPatch, type DraftsTable, type SiteSettingsRecord } from "./drafts-table";
import { runRpcJob, type RpcJob } from "./legacy";
import { createR2DeliveryStore } from "./r2-store";
import { parseSettingsPatch, settingsHosts } from "./settings";
import { readLatest } from "./studio/cms-release";
import { createDeliveryPurge, type DeliveryPurge } from "./studio/delivery-purge";
import { deliveryKeys } from "./studio/delivery-store";
import { createCmsRoutes, type CmsEnv, type CmsSite as CmsSiteContext } from "./studio/routes-cms";
import type { CmsVia } from "./studio/shared";

/** What the Worker proved from the app token before it called the object (header `x-editor-ctx`, URI-encoded JSON). */
export interface EditorContext {
  userId: string;
  via: CmsVia;
  /** The token's organization: its Studio id (the owner) and slug (to upgrade an owner recorded by slug). */
  owner: { id: string; slug: string };
  /** The site's Studio project id, from the token, or null. */
  projectId: string | null;
  /** The settings in the token, for the one-time import, or null. */
  seed: SeedSettings | null;
}

export const CTX_HEADER = "x-editor-ctx";

/** Is the edge purge configured? Without it, publish and rollback are refused before they write. */
export const purgeConfigured = (env: Pick<Env, "CF_PURGE_API_TOKEN" | "CF_DELIVERY_ZONE_ID">) => !!(env.CF_PURGE_API_TOKEN && env.CF_DELIVERY_ZONE_ID);

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** The routes that move latest.json. */
const isRelease = (method: string, path: string) => method === "POST" && (/^\/[^/]+\/drafts\/[^/]+\/publish$/.test(path) || /^\/[^/]+\/releases\/[^/]+\/rollback$/.test(path));

/** The context in the header, or null when its shape is wrong. */
export function parseContext(raw: string | null): EditorContext | null {
  if (!raw) return null;
  let v: Partial<EditorContext> | null;
  try {
    v = JSON.parse(decodeURIComponent(raw)) as Partial<EditorContext>;
  } catch {
    return null;
  }
  if (!v || typeof v.userId !== "string" || typeof v.via !== "string") return null;
  if (!v.owner || typeof v.owner.id !== "string" || !v.owner.id || typeof v.owner.slug !== "string") return null;
  return { userId: v.userId, via: v.via, owner: v.owner, projectId: typeof v.projectId === "string" ? v.projectId : null, seed: v.seed ?? null };
}

const DEFAULT_SETTINGS: Omit<SiteSettingsRecord, "updatedAt"> = { previewServerUrl: null, productionUrl: null, fastPreviewInPlace: false, source: "default", updatedBy: null };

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
    const ctx = parseContext(request.headers.get(CTX_HEADER));
    if (!ctx) return Response.json({ error: "no context", code: "bad_request" }, { status: 400 });
    if (!this.table.checkOwner(ctx.owner, WRITE_METHODS.has(method))) {
      return Response.json({ error: "This site's drafts belong to another organization.", code: "site_owner_changed" }, { status: 409 });
    }
    const settings = this.siteSettings(ctx);
    const name = lockName(method, url.pathname, text);
    const run = () => this.route(new Request(url, { method, headers: request.headers, body: text }), ctx, settings, url.pathname);
    return name ? this.locked(name, run) : run();
  }

  /** The site's settings: imported once from the token's seed when there are none yet; defaults until then. */
  private siteSettings(ctx: EditorContext): SiteSettingsRecord {
    const kept = this.table.settings();
    if (kept) return kept;
    const now = new Date().toISOString();
    if (!ctx.seed) return { ...DEFAULT_SETTINGS, updatedAt: now };
    const imported: SiteSettingsRecord = { ...ctx.seed, source: "studio", updatedAt: now, updatedBy: null };
    this.table.saveSettings(imported);
    console.log(JSON.stringify({ event: "cms.settings.imported", owner: ctx.owner.id }));
    return imported;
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

  private async route(request: Request, ctx: EditorContext, settings: SiteSettingsRecord, path: string): Promise<Response> {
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
    // The site's settings (the Worker checked editor:settings.write before a PATCH).
    app.get("/:site/settings", (c) => c.json(settings));
    app.patch("/:site/settings", async (c) => {
      const patch = parseSettingsPatch(await c.req.json().catch(() => null));
      if (!patch) return c.json({ error: "previewServerUrl and productionUrl must be http(s) addresses or null; fastPreviewInPlace a boolean.", code: "invalid_body" }, 400);
      // Read again after the body: another PATCH may have saved meanwhile.
      const next: SiteSettingsRecord = { ...(this.table.settings() ?? settings), ...patch, source: "editor", updatedAt: new Date().toISOString(), updatedBy: ctx.userId };
      this.table.saveSettings(next);
      return c.json(next);
    });
    // A draft's display name and color.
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
        // The union of the hosts the live release already trusts and the hosts of the site's settings (the preview
        // server is added by the route itself): a host Studio wrote is never dropped.
        siteDomains: async (site) => {
          const live = await readLatest(store, site);
          return [...settingsHosts(settings), ...(live?.latest.previewHosts ?? [])];
        },
        gate: async (c): Promise<CmsSiteContext> => ({
          organizationId: ctx.owner.id,
          site: c.req.param("site") ?? "",
          project: ctx.projectId ? { id: ctx.projectId, metadata: { previewServerUrl: settings.previewServerUrl, productionUrl: settings.productionUrl } } : null,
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
