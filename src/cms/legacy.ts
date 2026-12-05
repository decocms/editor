// THE HOLD (2026-12-04): the editor's CMS path for the sites it does not own yet (`CMS_EDITOR_SITES`, see ./direct.ts).
// These sites keep Studio's drafts table, publish, rollback and releases (Studio's routes, as the person), and the
// labels in the project's `metadata.releases`, until the CDN purge token is set and the teams were told; then this file
// goes away. It is the editor's path of 4e2a761 unchanged, plus `legacyCmsCall`, which gives the UI the same answers as
// an owned site (labels in the drafts rows, `PATCH drafts/:name`). Read ./direct.ts for the owned path.
//
// The hosted CMS's hot routes, served by this Worker straight from the delivery bucket (R2 binding `DELIVERY`) with
// Studio's own code (src/cms/studio, vendored): `GET drafts/:name` and `POST drafts/:name/rpc` (cms.index, cms.blocks,
// cms.draft, schema.get, blocks.apply, changes.*). Everything that lives in Studio's Postgres stays Studio's route
// (src/studio.ts, cmsCall): the drafts table (list, create, discard), publish and rollback (they also write the CDN
// purge and the deco.cx preview hosts), releases and site tokens.
//
// Permissions are asked to Studio on every request, never cached (Gimenes, 2026-12-04):
// - read: `GET /api/cms/:site/drafts` (CMS_READ). Its rows are also the draft's name → slug map.
// - write: a `POST /api/cms/:site/drafts/:name/rpc` that Studio refuses for a person without CMS_WRITE (or a blocked
//   org, or a plan without the CMS) and that does nothing when allowed: `cms.draft` with an unknown param, which Studio
//   answers with InvalidParams before any read. Studio's RPC route needs CMS_WRITE for every call, reads included, so
//   this route needs it too.
// - the site is in the org of the URL: the org's project list (also the preview server of the draft links). This one is
//   not a CMS permission and is kept 60 s per person (see projectCache).
// The bucket is read while the checks run; nothing is written, and nothing read is answered, until all of them pass.
// There is no fallback to Studio: a failure here is the answer (Gimenes, 2026-12-04).
import { createContentHandler } from "@decocms/blocks-npm/protocol/server";
import { StorageUnavailableError } from "@decocms/blocks-npm/protocol";
import type { Env } from "../env";
import { authHeaders, projects, selfTool, studioOrigin, StudioError, toProject, type Project, type StudioAuth } from "../studio";
import { parseLabelPatch } from "./drafts-table";
import { createR2DeliveryStore } from "./r2-store";
import { CTX_HEADER, RPC_JOB_HEADER, type EditorContext } from "./site-object";
import { draftResource, draftToken, isValidDraftName, readDraftState } from "./studio/cms-drafts";
import { MalformedObjectError, readLatest } from "./studio/cms-release";
import { applyNamesOf, dispatchCmsRpc } from "./studio/cms-rpc";
import { createCmsStorage } from "./studio/cms-storage";
import { DeliveryUnavailableError, type DeliveryStore } from "./studio/delivery-store";
import { refuseUnguardedSave } from "./studio/save-guards";
import type { CmsDraftRow, CmsVia } from "./studio/shared";

/** The routes this file answers (after `/api/cms/:site/`). */
export const DIRECT_ROUTES: Array<[string, RegExp]> = [
  ["GET", /^drafts\/[^/]+$/],
  ["POST", /^drafts\/[^/]+\/rpc$/],
];
export const isDirectRoute = (method: string, path: string) => DIRECT_ROUTES.some(([m, re]) => m === method && re.test(path));

/** Studio's error answer (`{ error, code }`). */
const fail = (status: number, code: string, error: string) =>
  Response.json({ error, code }, { status, headers: { "cache-control": "no-store" } });

/** A check that Studio refused: its answer goes back to the caller as Studio gave it. */
export class Refused extends Error {
  constructor(readonly response: Response) {
    super(`refused: HTTP ${response.status}`);
  }
}

/** The draft name of a route path (`drafts/<encoded name>[/rpc]`), or null. */
export function draftNameOf(path: string): string | null {
  const seg = path.split("/")[1] ?? "";
  try {
    const name = decodeURIComponent(seg);
    return isValidDraftName(name) ? name : null;
  } catch {
    return null;
  }
}

/** `via` as Studio derives it from how the caller signed in (Studio's via.ts): MCP OAuth is `cli`, Studio's JWT `studio-agent`. */
export const viaOf = (auth: StudioAuth): CmsVia => ("bearer" in auth ? "cli" : "studio-agent");

/** Studio's origin of the site's preview server (`resolvePreviewServerUrl`), or null. */
export function previewOrigin(settings: Project["settings"]): string | null {
  for (const raw of [settings.previewServerUrl, settings.productionUrl]) {
    const v = raw?.trim();
    if (!v) continue;
    try {
      const url = new URL(v);
      if (url.protocol === "http:" || url.protocol === "https:") return url.origin;
    } catch {}
  }
  return null;
}

// The draft's name → slug, from the last drafts list this isolate saw (Studio's `drafts` table). A slug never changes
// for a name; a deleted and re-created draft gets a new one. Used only to start reading the bucket before Studio's
// list answers: the list read on the same request decides, and no write starts before it has.
const slugs = new Map<string, string>();
export function rememberDrafts(site: string, rows: ReadonlyArray<{ name: string; slug: string }>) {
  if (slugs.size > 20_000) slugs.clear();
  for (const r of rows) slugs.set(`${site}\0${r.name}`, r.slug);
}
export const forgetDraft = (site: string, name: string) => slugs.delete(`${site}\0${name}`);
const knownSlug = (site: string, name: string) => slugs.get(`${site}\0${name}`) ?? null;

// The person's Studio user id (written into each draft file as `user`, as Studio does). Identity, not a permission:
// kept per token for 10 minutes.
const users = new Map<string, { id: string; at: number }>();
const USER_TTL_MS = 10 * 60_000;

async function sha256(s: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The `sub` of Studio's JWT. Its signature is checked by Studio on the same request (the write check). */
function jwtSub(token: string): string | null {
  try {
    const part = token.split(".")[1] ?? "";
    const json = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/")));
    return typeof json?.sub === "string" && json.sub ? json.sub : null;
  } catch {
    return null;
  }
}

export async function studioUserId(env: Env, auth: StudioAuth, f: typeof fetch = fetch): Promise<string> {
  if ("studioToken" in auth) {
    const sub = jwtSub(auth.studioToken);
    if (!sub) throw new StudioError(401, "The Studio token has no user.");
    return sub;
  }
  const key = await sha256(auth.bearer);
  const hit = users.get(key);
  if (hit && Date.now() - hit.at < USER_TTL_MS) return hit.id;
  const res = await f(`${studioOrigin(env)}/api/auth/mcp/userinfo`, { headers: { ...authHeaders(auth), accept: "application/json" } });
  if (!res.ok) throw new StudioError(res.status === 401 ? 401 : 502, `Studio userinfo: HTTP ${res.status}`);
  const sub = ((await res.json().catch(() => null)) as { sub?: unknown } | null)?.sub;
  if (typeof sub !== "string" || !sub) throw new StudioError(502, "Studio userinfo has no sub.");
  if (users.size > 5_000) users.clear();
  users.set(key, { id: sub, at: Date.now() });
  return sub;
}

/** Studio's answer as a Response we can send on (body read, so it can be read again). */
async function relay(res: Response): Promise<Response> {
  const text = await res.text();
  return new Response(text, { status: res.status, headers: { "content-type": res.headers.get("content-type") ?? "application/json", "cache-control": "no-store" } });
}

// The site's project as this person lists it (the site is in the org of the URL, and its preview server). Not a CMS
// permission (Studio's read and write checks run on every request): kept 60 s, because the org's project list is
// Studio's slowest call (~0.6 s) and sat in front of every editor request.
const projectCache = new Map<string, { project: Project; at: number }>();
const PROJECT_TTL_MS = 60_000;

/** The checks Studio answers, one request each. The CMS read and write checks are never cached. */
export interface Checks {
  /** CMS read: the site's drafts (Studio's `GET drafts`). Throws Refused. */
  drafts(): Promise<CmsDraftRow[]>;
  /** CMS write on the site (the no-op RPC). Throws Refused. */
  write(draft: string): Promise<void>;
  /** The site's project in the org of the URL. Throws Refused. */
  project(): Promise<Project>;
  /** The person's Studio user id. */
  userId(): Promise<string>;
}

export function studioChecks(env: Env, org: string, site: string, auth: StudioAuth, f: typeof fetch = fetch): Checks {
  const cms = `${studioOrigin(env)}/api/cms/${encodeURIComponent(site)}`;
  return {
    async drafts() {
      const res = await f(`${cms}/drafts`, { headers: { ...authHeaders(auth), accept: "application/json" } });
      if (!res.ok) throw new Refused(await relay(res));
      const body = (await res.json()) as { drafts?: CmsDraftRow[] };
      const rows = Array.isArray(body.drafts) ? body.drafts : [];
      rememberDrafts(site, rows);
      return rows;
    },
    async write(draft) {
      const res = await f(`${cms}/drafts/${encodeURIComponent(draft)}/rpc`, {
        method: "POST",
        headers: { ...authHeaders(auth), accept: "application/json", "content-type": "application/json" },
        // Studio's gates check CMS_WRITE (and the plan, a blocked org) before anything; then `cms.draft` refuses the
        // unknown param (InvalidParams) before it reads the bucket. 200 = may write.
        body: JSON.stringify({ jsonrpc: "2.0", id: 0, method: "cms.draft", params: { writeCheck: true } }),
      });
      if (res.ok) {
        await res.body?.cancel();
        return;
      }
      throw new Refused(await relay(res));
    },
    async project() {
      const key = `${org}/${site}/${await sha256("bearer" in auth ? `b:${auth.bearer}` : `s:${auth.studioToken}`)}`;
      const hit = projectCache.get(key);
      if (hit && Date.now() - hit.at < PROJECT_TTL_MS) return hit.project;
      try {
        const found = (await projects(env, org, auth)).find((p) => p.site === site);
        if (found) {
          if (projectCache.size > 5_000) projectCache.clear();
          projectCache.set(key, { project: found, at: Date.now() });
        }
        if (!found) throw new Refused(fail(404, "site_not_found", "Site not found in this organization."));
        return found;
      } catch (e) {
        if (e instanceof Refused) throw e;
        const status = e instanceof StudioError ? e.status : 502;
        throw new Refused(fail(status === 401 || status === 403 || status === 404 ? status : 502, "studio_projects", e instanceof Error ? e.message : String(e)));
      }
    },
    userId: () => studioUserId(env, auth, f),
  };
}

/** Studio's `cmsError` for what the bucket answers. */
function storageError(err: unknown): Response {
  if (err instanceof Refused) return err.response;
  if (err instanceof MalformedObjectError) return fail(500, "malformed", err.message);
  if (err instanceof DeliveryUnavailableError || err instanceof StorageUnavailableError) {
    console.warn("cms direct: delivery bucket unavailable", { error: err.message });
    return fail(503, "unavailable", "The CMS storage is unavailable; try again");
  }
  if (err instanceof StudioError) return fail(err.status === 401 || err.status === 403 ? err.status : 502, "studio", err.message);
  const message = err instanceof Error ? err.message : String(err);
  console.error("cms direct: request failed", { error: message });
  return Response.json({ error: message }, { status: 500 });
}

/** The order Studio answers in (§4.1): permission first, then the site, then the draft. */
async function settle<T extends unknown[]>(promises: { [K in keyof T]: Promise<T[K]> }): Promise<T> {
  const results = await Promise.allSettled(promises);
  for (const r of results) if (r.status === "rejected") throw r.reason;
  return results.map((r) => (r as PromiseFulfilledResult<unknown>).value) as T;
}

/** `p`, with a no-op handler, so a refusal nobody ends up awaiting is not an unhandled rejection. Awaiting still throws. */
function quiet<T>(p: Promise<T>): Promise<T> {
  p.catch(() => {});
  return p;
}

/** Thrown into a write that would land on a slug the drafts list no longer gives this name: the request runs again. */
class SlugMoved extends Error {}

/** `store`, with every write held until `gate` resolves (and refused when it rejects). Reads go through at once. */
export function gatedStore(store: DeliveryStore, gate: Promise<unknown>): DeliveryStore {
  return {
    get: store.get,
    listPage: store.listPage,
    putJson: async (key, value, cacheControl, condition) => {
      await gate;
      return store.putJson(key, value, cacheControl, condition);
    },
    putText: async (key, text, cacheControl, condition) => {
      await gate;
      return store.putText(key, text, cacheControl, condition);
    },
    delete: async (key) => {
      await gate;
      return store.delete(key);
    },
  };
}

export interface DirectDeps {
  store: DeliveryStore;
  checks: Checks;
  site: string;
  via: CmsVia;
  /** Runs a checked save next to the bucket (the site's Durable Object); absent, the save runs here. */
  remote?: (job: RpcJob) => Promise<Response>;
}

/** `GET drafts/:name`: the draft resource, as Studio answers it. */
export async function getDraft(deps: DirectDeps, name: string): Promise<Response> {
  const { store, checks, site } = deps;
  const guess = knownSlug(site, name);
  const early = guess ? Promise.all([readDraftState(store, site, guess), readLatest(store, site)]) : null;
  early?.catch(() => {});
  try {
    const [rows, project] = await settle<[CmsDraftRow[], Project]>([checks.drafts(), checks.project()]);
    const row = rows.find((r) => r.name === name);
    if (!row) return fail(404, "draft_not_found", "Draft not found");
    const [state, live] = early && guess === row.slug ? await early : await Promise.all([readDraftState(store, site, row.slug), readLatest(store, site)]);
    const token = draftToken(live?.latest.revision ?? null, state);
    return Response.json(draftResource(row, state.index.etag, token, previewOrigin(project.settings)), { headers: { "cache-control": "no-store" } });
  } catch (err) {
    return storageError(err);
  }
}

const MAX_REQUEST_BYTES = 8 * 1024 * 1024;

/** `POST drafts/:name/rpc`: Studio's route (cms.ts) over the bucket, with the checks above. */
export async function draftRpc(deps: DirectDeps, name: string, text: string): Promise<Response> {
  const { store, checks, site } = deps;
  // Studio's `saveRequestBody`: not JSON, or over the limit, goes to the handler whole.
  let body: unknown;
  if (new TextEncoder().encode(text).length <= MAX_REQUEST_BYTES) {
    try {
      body = JSON.parse(text);
    } catch {
      body = undefined;
    }
  }
  const verdict = settle<[CmsDraftRow[], void, Project]>([checks.drafts(), checks.write(name), checks.project()]).then(([rows, , project]) => {
    const row = rows.find((r) => r.name === name);
    return { row: row ?? null, project };
  });
  verdict.catch(() => {});
  const run = async (slug: string, origin: string | null, row: CmsDraftRow | null, gate: Promise<unknown>) =>
    runRpc({
      store: gatedStore(store, gate),
      site,
      name,
      slug,
      userId: await checks.userId(),
      via: deps.via,
      origin,
      // `cms.draft` comes last in a save; read ahead, it takes the row and the preview origin from the checks.
      known: row ? Promise.resolve({ row, origin }) : quiet(verdict.then((v) => ({ row: v.row!, origin: previewOrigin(v.project.settings) }))),
      text,
      body,
    });
  try {
    const unguarded = body === undefined ? null : refuseUnguardedSave(body, "draft");
    // A save goes, after the checks, to the site's Durable Object next to the bucket: its many small R2 round trips
    // cost ~20 ms there instead of ~200 ms from an edge far from the bucket's region.
    if (deps.remote && body !== undefined && !unguarded && hasWrites(body)) {
      const [v, userId] = await Promise.all([verdict, checks.userId()]);
      if (!v.row) return fail(404, "draft_not_found", "Draft not found");
      return await deps.remote({ site, name, slug: v.row.slug, userId, via: deps.via, origin: previewOrigin(v.project.settings), row: v.row, text });
    }
    const guess = knownSlug(site, name);
    // `describe` reports the preview origin, which only the checks give: such a batch waits for them.
    if (guess && !unguarded && body !== undefined && !hasDescribe(body)) {
      // Read while Studio checks; a write waits for the checks, and for the list to give this very slug.
      const gate = verdict.then((v) => {
        if (v.row?.slug !== guess) throw new SlugMoved();
      });
      gate.catch(() => {});
      const early = run(guess, null, null, gate).then(
        (r) => ({ ok: r }),
        (e: unknown) => ({ err: e }),
      );
      const v = await verdict;
      if (!v.row) return fail(404, "draft_not_found", "Draft not found");
      const r = await early;
      if (v.row.slug === guess) {
        if ("ok" in r) return r.ok;
        throw r.err;
      }
      // The name has another slug now (deleted and made again): nothing was written; run it on the right one.
      return await run(v.row.slug, previewOrigin(v.project.settings), v.row, Promise.resolve());
    }
    const v = await verdict;
    if (!v.row) return fail(404, "draft_not_found", "Draft not found");
    if (unguarded) return unguarded;
    return await run(v.row.slug, previewOrigin(v.project.settings), v.row, Promise.resolve());
  } catch (err) {
    return storageError(err);
  }
}

/** A content RPC whose checks passed (or whose writes are gated), as Studio's route runs it. */
export interface RpcJob {
  site: string;
  name: string;
  slug: string;
  userId: string;
  via: CmsVia;
  origin: string | null;
  row: CmsDraftRow;
  text: string;
}

/** Studio's RPC route body (cms.ts): its storage, its handler, its dispatcher. */
export async function runRpc(o: {
  store: DeliveryStore;
  site: string;
  name: string;
  slug: string;
  userId: string;
  via: CmsVia;
  origin: string | null;
  known: Promise<{ row: CmsDraftRow; origin: string | null }>;
  text: string;
  body: unknown;
}): Promise<Response> {
  const { site, body } = o;
  const storage = createCmsStorage({ store: o.store, site, slug: o.slug, userId: o.userId, via: o.via, applyNames: applyNamesOf(body) });
  const onError = (error: unknown) =>
    // A write held by the gate whose checks failed: the request answers the refusal, not this.
    error instanceof Refused ||
    error instanceof SlugMoved ||
    console.error("cms content protocol: internal error", { site, error: error instanceof Error ? error.message : String(error) });
  const handler = createContentHandler(storage, { server: { name: "studio-cms", version: "1" }, maxCommitAttempts: 1, bodyCacheBytes: 0, preview: o.origin ? { url: o.origin } : null, onError });
  const request = new Request(`https://editor.decocms.com/api/cms/${site}/drafts/${encodeURIComponent(o.name)}/rpc`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: o.text,
  });
  if (body === undefined) return handler(request);
  const draftOf = async () => {
    const [{ etag, token }, known] = await Promise.all([storage.pointerState(), o.known]);
    return draftResource(known.row, etag, token, known.origin);
  };
  return dispatchCmsRpc(storage, handler, request, body, onError, draftOf);
}

/** A job run where its checks already passed (the site's Durable Object). */
export function runRpcJob(store: DeliveryStore, job: RpcJob): Promise<Response> {
  let body: unknown;
  try {
    body = JSON.parse(job.text);
  } catch {
    body = undefined;
  }
  return runRpc({ ...job, store, known: Promise.resolve({ row: job.row, origin: job.origin }), body });
}

/** A batch that writes the draft (`blocks.apply`, `changes.discard`). */
export function hasWrites(body: unknown): boolean {
  const calls = Array.isArray(body) ? body : [body];
  return calls.some((c) => {
    const m = (c as { method?: unknown } | null)?.method;
    return m === "blocks.apply" || m === "changes.discard";
  });
}

/** A batch with `describe`, whose answer reports the preview origin. */
function hasDescribe(body: unknown): boolean {
  const calls = Array.isArray(body) ? body : [body];
  return calls.some((c) => (c as { method?: unknown } | null)?.method === "describe");
}

/** One direct call: the R2 binding, Studio's checks, then the route. */
export async function legacyDirectCall(env: Env, org: string, site: string, auth: StudioAuth, method: string, path: string, body: string | null, ctx?: EditorContext): Promise<Response> {
  if (!env.DELIVERY) return fail(503, "storage_unconfigured", "This deco Editor has no binding to the CMS storage (DELIVERY).");
  const name = draftNameOf(path);
  if (!name) return fail(404, "draft_not_found", "Draft not found");
  const started = performance.now();
  const timing: string[] = [];
  const checks = timedChecks(studioChecks(env, org, site, auth), timing);
  const ops = new Map<string, { n: number; ms: number; max: number }>();
  const trace = (op: string, ms: number) => {
    const o = ops.get(op) ?? { n: 0, ms: 0, max: 0 };
    ops.set(op, { n: o.n + 1, ms: o.ms + ms, max: Math.max(o.max, ms) });
  };
  const ns = env.CMS_SITE;
  const remote = ns && ctx
    ? async (job: RpcJob) => {
        const t = performance.now();
        const res = await ns.get(ns.idFromName(job.site), { locationHint: "enam" }).fetch("https://cms-site/rpc", {
          method: "POST",
          headers: { [RPC_JOB_HEADER]: "1", [CTX_HEADER]: encodeURIComponent(JSON.stringify(ctx)), "content-type": "application/json" },
          body: JSON.stringify(job),
        });
        timing.push(`do;desc="${res.headers.get("x-do-timing") ?? ""}";dur=${Math.round(performance.now() - t)}`);
        return new Response(res.body, { status: res.status, headers: { "content-type": "application/json" } });
      }
    : undefined;
  const deps: DirectDeps = { store: createR2DeliveryStore(env.DELIVERY, { trace }), checks, site, via: viaOf(auth), remote };
  const res = method === "GET" ? await getDraft(deps, name) : await draftRpc(deps, name, body ?? "{}");
  // Where the time went (the browser's devtools show it): each Studio check, and the whole call.
  const out = new Response(res.body, res);
  // R2 and CDN operations: count, summed and longest duration (they overlap, so the sum is not wall time).
  const r2 = [...ops].map(([op, o]) => `r2-${op};desc="${o.n}x max ${Math.round(o.max)}";dur=${Math.round(o.ms)}`);
  out.headers.set("server-timing", [...timing, ...r2, `total;dur=${Math.round(performance.now() - started)}`].join(", "));
  return out;
}

/** `checks`, with each one's duration written into `timing` (Server-Timing entries). */
function timedChecks(checks: Checks, timing: string[]): Checks {
  const time =
    <A extends unknown[], T>(label: string, fn: (...a: A) => Promise<T>) =>
    async (...a: A): Promise<T> => {
      const t = performance.now();
      try {
        return await fn(...a);
      } finally {
        timing.push(`${label};dur=${Math.round(performance.now() - t)}`);
      }
    };
  return { drafts: time("studio-read", checks.drafts), write: time("studio-write", checks.write), project: time("studio-org", checks.project), userId: time("studio-user", checks.userId) };
}

// ---- Studio's routes for the sites on hold (was `cmsCall` in src/studio.ts), and the labels in `metadata.releases`.

interface DraftLabel {
  branch: string;
  name: string;
  color: string;
}

/** Studio's cap on `metadata.releases` (RELEASES_MAX). */
const DRAFT_LABELS_MAX = 300;

type DraftLabelOp = { branch: string; name?: string; color?: string } | { branch: string; remove: true };

export function labelsOf(releases: unknown): DraftLabel[] {
  if (!Array.isArray(releases)) return [];
  return releases.flatMap((r) => {
    const e = r as Record<string, unknown> | null;
    return e && typeof e.branch === "string" && typeof e.name === "string" ? [{ branch: e.branch, name: e.name, color: typeof e.color === "string" ? e.color : "" }] : [];
  });
}

/** Apply a label change to the raw `metadata.releases`, keeping every other entry and field as Studio wrote it. */
export function applyDraftLabel(releases: unknown, op: DraftLabelOp, who: string | null, now = new Date().toISOString()): unknown[] {
  const list = Array.isArray(releases) ? [...releases] : [];
  const at = list.findIndex((r) => (r as { branch?: unknown } | null)?.branch === op.branch);
  if ("remove" in op) return at < 0 ? list : list.filter((_, i) => i !== at);
  if (at >= 0) {
    list[at] = { ...(list[at] as object), ...(op.name !== undefined ? { name: op.name } : {}), ...(op.color !== undefined ? { color: op.color } : {}) };
    return list;
  }
  if (list.length >= DRAFT_LABELS_MAX) throw new StudioError(400, `A site holds at most ${DRAFT_LABELS_MAX} named drafts.`);
  const entry: Record<string, unknown> = { branch: op.branch, name: op.name ?? op.branch, color: op.color ?? "orange", createdAt: now };
  if (who) entry.createdBy = who;
  return [...list, entry];
}

/** The site's project as Studio lists it, with its raw metadata. */
async function rawProject(env: Env, org: string, site: string, auth: StudioAuth): Promise<{ id: string; metadata: Record<string, unknown> }> {
  const out = (await selfTool(env, org, auth, "COLLECTION_VIRTUAL_MCP_LIST", { limit: 500 })) as { items?: unknown[] };
  const raw = (out.items ?? []).find((r) => toProject(r)?.site === site) as { id: string; metadata?: Record<string, unknown> | null } | undefined;
  if (!raw) throw new StudioError(404, "Site not found in this organization.");
  return { id: raw.id, metadata: raw.metadata ?? {} };
}

/** Change one draft's label in `metadata.releases` (read fresh, written whole with Studio's update tool). */
async function updateDraftLabel(env: Env, org: string, site: string, auth: StudioAuth, op: DraftLabelOp): Promise<DraftLabel[]> {
  const project = await rawProject(env, org, site, auth);
  const next = applyDraftLabel(project.metadata.releases, op, null);
  await selfTool(env, org, auth, "COLLECTION_VIRTUAL_MCP_UPDATE", { id: project.id, data: { metadata: { releases: next } } });
  return labelsOf(next);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

/**
 * One CMS call of a site on hold, with the answers of an owned site: `GET drafts/:name` and `rpc` from the bucket
 * (`legacyDirectCall`), the rest forwarded to Studio after an uncached org check; `GET drafts` rows carry `label` and
 * `color` from `metadata.releases`, and `PATCH drafts/:name` writes there.
 */
export async function legacyCmsCall(env: Env, org: string, site: string, auth: StudioAuth, method: string, path: string, search: string, body: string | null, ctx?: EditorContext): Promise<Response> {
  if (isDirectRoute(method, path)) return legacyDirectCall(env, org, site, auth, method, path, body, ctx);
  const name = /^drafts\/[^/]+$/.test(path) ? draftNameOf(path) : null;
  if (method === "PATCH") {
    if (!name) return fail(404, "draft_not_found", "Draft not found");
    const patch = parseLabelPatch(parseJson(body ?? ""));
    if (!patch) return fail(400, "invalid_body", "A label (1-80 characters) and/or a color.");
    try {
      // CMS write first (the label is the draft's), as on an owned site.
      await studioChecks(env, org, site, auth).write(name);
      const rows = await studioChecks(env, org, site, auth).drafts();
      const row = rows.find((r) => r.name === name);
      if (!row) return fail(404, "draft_not_found", "Draft not found");
      const labels = await updateDraftLabel(env, org, site, auth, { branch: name, ...(patch.label !== undefined ? { name: patch.label } : {}), ...(patch.color !== undefined ? { color: patch.color } : {}) });
      const l = labels.find((x) => x.branch === name);
      return json({ ...row, label: l?.name ?? null, color: l?.color || null });
    } catch (e) {
      return storageError(e);
    }
  }
  const inOrg = studioChecks(env, org, site, auth).project();
  inOrg.catch(() => {});
  // A write goes to Studio only after the org check; a read runs beside it and is answered after it.
  if (method !== "GET") {
    try {
      await inOrg;
    } catch (e) {
      if (e instanceof Refused) return e.response;
      throw e;
    }
  }
  const labels = method === "GET" && path === "drafts" ? rawProject(env, org, site, auth).then((p) => labelsOf(p.metadata.releases), () => [] as DraftLabel[]) : null;
  const res = await fetch(`${studioOrigin(env)}/api/cms/${encodeURIComponent(site)}/${path}${search}`, {
    method,
    headers: { ...authHeaders(auth), accept: "application/json", ...(body !== null ? { "content-type": "application/json" } : {}) },
    body,
  });
  try {
    await inOrg;
  } catch (e) {
    await res.body?.cancel();
    if (e instanceof Refused) return e.response;
    throw e;
  }
  let text = await res.text();
  if (res.ok && method === "GET" && path === "drafts") {
    const rows = ((parseJson(text) as { drafts?: CmsDraftRow[] } | null)?.drafts ?? []) as CmsDraftRow[];
    rememberDrafts(site, rows);
    const byName = new Map((await labels!).map((l) => [l.branch, l]));
    text = JSON.stringify({ drafts: rows.map((r) => ({ ...r, label: byName.get(r.name)?.name ?? null, color: byName.get(r.name)?.color || null })) });
  }
  if (res.ok && method === "POST" && path === "drafts") {
    const row = parseJson(text) as { name?: unknown; slug?: unknown } | null;
    if (typeof row?.name === "string" && typeof row.slug === "string") rememberDrafts(site, [{ name: row.name, slug: row.slug }]);
  }
  if (method === "DELETE" && name) {
    forgetDraft(site, name);
    if (res.ok) await updateDraftLabel(env, org, site, auth, { branch: name, remove: true }).catch(() => {});
  }
  return new Response(text, { status: res.status, headers: { "content-type": res.headers.get("content-type") ?? "application/json", "cache-control": "no-store" } });
}
