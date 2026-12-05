// The hosted CMS of the sites this editor owns: every route of `/api/cms/:site/*` that Studio's editor uses (drafts,
// the content JSON-RPC, publish, releases, rollback, plus `PATCH drafts/:name` for a draft's label), served by the
// site's Durable Object (./site-object.ts) with Studio's own route code over the delivery bucket and a drafts index in
// the object's SQLite. Nothing is written to Studio's Postgres (Gimenes, 2026-12-04).
//
// The Worker only authenticates, asks Studio for the checks of the route (in parallel, as the person, never cached,
// failing closed) and, when every one passes, forwards the request to the object with what they proved
// (`x-editor-ctx`). There is no fallback to Studio's proxy: a refusal or a failure is the answer.
//
// - read / write: `GET` / `POST rpc` on a draft that never exists (`editor-check-7c1e2b9d4f3a`). Studio runs its gates
//   (site, org membership, project scope, CMS_READ / CMS_WRITE, plan, blocked org) before it looks the row up, so only
//   a caller who passed them gets the row's 404. Only that exact 404 (or a 200) passes; any other answer is a refusal.
// - org: `GET /api/:org/hosting/:site/access` must say `owned: true` (Studio's `org_sites`: the URL's org owns the site).
// - meta: the site's project in that org (`COLLECTION_VIRTUAL_MCP_LIST`): its preview server and the org's id.
// - domains: the site's deco.cx domains (`GET /api/:org/hosting/:site/domains`), for a release's `previewHosts`.
// - user: the person's Studio user id (OAuth userinfo, kept per token for 10 minutes; or the x-studio-token's `sub`).
import type { Env } from "../env";
import { authHeaders, projects, studioOrigin, StudioError, type Project, type StudioAuth } from "../studio";
import { CTX_HEADER, READ_AHEAD_HEADER, readAheadOf, type EditorContext } from "./site-object";
import { createR2DeliveryStore } from "./r2-store";
import { readLatest } from "./studio/cms-release";
import { createDeliveryPurge } from "./studio/delivery-purge";
import { deliveryKeys } from "./studio/delivery-store";
import { resolvePreviewServerUrl, type CmsVia } from "./studio/shared";
import { viaOf } from "./studio/via";

/** A draft name that is valid and never created: Studio answers its lookup only after its gates. */
export const CHECK_DRAFT = "editor-check-7c1e2b9d4f3a";

/** The routes the site's object serves, below `cms/` (method + path), and the checks each one needs. */
type Check = "read" | "write" | "org" | "meta" | "domains" | "user";
const ROUTES: Array<[string, RegExp, Check[]]> = [
  ["GET", /^drafts$/, ["read", "org", "user"]],
  ["POST", /^drafts$/, ["write", "org", "meta", "user"]],
  ["GET", /^drafts\/[^/]+$/, ["read", "org", "meta", "user"]],
  ["DELETE", /^drafts\/[^/]+$/, ["write", "org", "meta", "user"]],
  ["PATCH", /^drafts\/[^/]+$/, ["write", "org", "meta", "user"]],
  ["POST", /^drafts\/[^/]+\/rpc$/, ["write", "org", "meta", "user"]],
  ["POST", /^drafts\/[^/]+\/publish$/, ["write", "org", "meta", "domains", "user"]],
  ["GET", /^releases$/, ["read", "org", "user"]],
  ["POST", /^releases\/[^/]+\/rollback$/, ["write", "org", "meta", "domains", "user"]],
];
export const checksOf = (method: string, path: string): Check[] | null => ROUTES.find(([m, re]) => m === method && re.test(path))?.[2] ?? null;

/** Does this editor own the site's drafts and releases (`CMS_EDITOR_SITES`)? The others stay on Studio's routes. */
export function ownsSite(env: Pick<Env, "CMS_EDITOR_SITES">, site: string): boolean {
  const list = (env.CMS_EDITOR_SITES ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return list.includes("*") || list.includes(site);
}

/** Studio's error answer (`{ error, code }`). */
export const fail = (status: number, code: string, error: string) => Response.json({ error, code }, { status, headers: { "cache-control": "no-store" } });

/** A check that did not pass: its answer goes back to the caller. */
export class Refused extends Error {
  constructor(readonly response: Response) {
    super(`refused: HTTP ${response.status}`);
  }
}

/** A Studio answer that refused: a 4xx as Studio gave it, anything else as 502 (with `code`). */
async function refusal(res: Response, code: string): Promise<Refused> {
  if (res.status >= 400 && res.status < 500) {
    const text = await res.text();
    return new Refused(new Response(text, { status: res.status, headers: { "content-type": res.headers.get("content-type") ?? "application/json", "cache-control": "no-store" } }));
  }
  await res.body?.cancel();
  return new Refused(fail(502, code, `Studio answered HTTP ${res.status}`));
}

/** The one 404 a check accepts: Studio's draft lookup, after its gates. */
async function isDraftNotFound(res: Response): Promise<boolean> {
  if (res.status !== 404 || !(res.headers.get("content-type") ?? "").includes("application/json")) return false;
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  return !!body && Object.keys(body).length === 2 && body.error === "Draft not found" && body.code === "draft_not_found";
}

// The person's Studio user id (written into drafts, revisions and the drafts index, as Studio does). Identity, not a
// permission: kept per token for 10 minutes.
const users = new Map<string, { id: string; at: number }>();
const USER_TTL_MS = 10 * 60_000;

export async function sha256(s: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The `sub` of Studio's JWT. Its signature is checked by Studio on the same request (the read or write check). */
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

/** `via` as Studio derives it from the sign-in (via.ts): this app's OAuth tokens are MCP OAuth, x-studio-token Studio's JWT. */
export const editorVia = (auth: StudioAuth): CmsVia => viaOf({ method: "bearer" in auth ? "mcpOAuth" : "studioJwt" });

/** The checks Studio answers, one request each, never cached. Each throws Refused. */
export interface Checks {
  read(): Promise<void>;
  write(): Promise<void>;
  /** The URL's org owns the site. */
  org(): Promise<void>;
  /** The site's project in the URL's org. */
  meta(): Promise<Project>;
  /** The site's deco.cx domains; null when the control plane does not know the site (404). */
  domains(): Promise<string[] | null>;
  userId(): Promise<string>;
}

export function studioChecks(env: Env, org: string, site: string, auth: StudioAuth, f: typeof fetch = fetch, bearerPath = false): Checks {
  const studio = studioOrigin(env);
  const cms = `${studio}/api/cms/${encodeURIComponent(site)}/drafts/${CHECK_DRAFT}`;
  const hosting = `${studio}/api/${encodeURIComponent(org)}/hosting/${encodeURIComponent(site)}`;
  const headers = { ...authHeaders(auth), accept: "application/json" };
  const draftCheck = async (res: Response, code: string) => {
    if (res.ok) {
      await res.body?.cancel();
      return;
    }
    if (res.status === 404 && (await isDraftNotFound(res.clone()))) return;
    throw await refusal(res, code);
  };
  return {
    async read() {
      await draftCheck(await f(cms, { headers }), "studio_read");
    },
    async write() {
      const res = await f(`${cms}/rpc`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        // Never run: the draft does not exist. Were it found, `cms.draft` refuses the unknown param before any read.
        body: JSON.stringify({ jsonrpc: "2.0", id: 0, method: "cms.draft", params: { writeCheck: true } }),
      });
      await draftCheck(res, "studio_write");
    },
    async org() {
      const res = await f(`${hosting}/access`, { headers });
      if (!res.ok) throw await refusal(res, "studio_org");
      const body = (await res.json().catch(() => null)) as { owned?: unknown } | null;
      if (body?.owned !== true) throw new Refused(fail(404, "site_not_found", "Site not found in this organization."));
    },
    async meta() {
      try {
        const found = (await projects(env, org, auth, f)).find((p) => p.site === site);
        if (!found) throw new Refused(fail(404, "site_not_found", "Site not found in this organization."));
        return found;
      } catch (e) {
        if (e instanceof Refused) throw e;
        const status = e instanceof StudioError ? e.status : 502;
        throw new Refused(fail(status === 401 || status === 403 || status === 404 ? status : 502, "studio_projects", e instanceof Error ? e.message : String(e)));
      }
    },
    async domains() {
      const res = await f(`${hosting}/domains`, { headers });
      if (res.status === 404) {
        await res.body?.cancel();
        return null;
      }
      if (!res.ok) throw await refusal(res, "studio_domains");
      const body = (await res.json().catch(() => null)) as { items?: unknown } | unknown[] | null;
      const items = Array.isArray(body) ? body : Array.isArray((body as { items?: unknown } | null)?.items) ? ((body as { items: unknown[] }).items) : null;
      if (!items) throw new Refused(fail(502, "studio_domains", "Studio's domains answer has no items."));
      return items.flatMap((d) => {
        const host = (d as { host?: unknown } | null)?.host;
        return typeof host === "string" && host.trim() ? [host.trim()] : [];
      });
    },
    async userId() {
      try {
        return await studioUserId(env, auth, f);
      } catch (e) {
        const status = e instanceof StudioError ? e.status : 502;
        if (status === 401 && bearerPath) {
          throw new Refused(
            fail(401, "api_key_unsupported", "Only a deco Studio sign-in (an OAuth access token) works here. API keys are not supported yet; an expired token must be refreshed."),
          );
        }
        throw new Refused(fail(status === 401 ? 401 : 502, "studio_user", e instanceof Error ? e.message : String(e)));
      }
    },
  };
}

/** `checks`, with each one's duration written into `timing` (Server-Timing entries). */
export function timed(checks: Checks, timing: string[]): Checks {
  const time =
    <T>(label: string, fn: () => Promise<T>) =>
    async (): Promise<T> => {
      const t = performance.now();
      try {
        return await fn();
      } finally {
        timing.push(`studio-${label};dur=${Math.round(performance.now() - t)}`);
      }
    };
  return {
    read: time("read", checks.read),
    write: time("write", checks.write),
    org: time("org", checks.org),
    meta: time("meta", checks.meta),
    domains: time("domains", checks.domains),
    userId: time("user", checks.userId),
  };
}

const isReleaseRoute = (method: string, path: string) => method === "POST" && (/^drafts\/[^/]+\/publish$/.test(path) || /^releases\/[^/]+\/rollback$/.test(path));

/** Runs the route's checks together; the first refusal (in the order below) is the answer. */
export async function decide(checks: Checks, needs: Check[], opts: { rollback: boolean }): Promise<{ project: Project | null; domains: string[] | null; userId: string }> {
  const run = <T>(c: Check, fn: () => Promise<T>): Promise<T | undefined> => {
    if (!needs.includes(c)) return Promise.resolve(undefined);
    const p = fn();
    p.catch(() => {});
    return p;
  };
  const read = run("read", checks.read);
  const write = run("write", checks.write);
  const inOrg = run("org", checks.org);
  const meta = run("meta", checks.meta);
  // A rollback never waits on domains that fail: it keeps the hosts the live release has (logged).
  const domains = run("domains", () =>
    opts.rollback
      ? checks.domains().catch((e: unknown) => {
          console.warn(JSON.stringify({ event: "cms.rollback.domains_failed", error: e instanceof Refused ? e.response.status : String(e) }));
          return null;
        })
      : checks.domains(),
  );
  const user = run("user", checks.userId);
  const settled = await Promise.allSettled([read, write, inOrg, meta, domains, user]);
  for (const r of settled) if (r.status === "rejected") throw r.reason;
  return { project: (await meta) ?? null, domains: (await domains) ?? null, userId: (await user)! };
}

/** One call to an owned site's CMS: the checks, then the site's object. `path` is below `cms/`, URL-encoded. */
export async function directCmsCall(
  env: Env,
  org: string,
  site: string,
  auth: StudioAuth,
  method: string,
  path: string,
  search: string,
  body: string | null,
  opts: { bearer?: boolean; f?: typeof fetch } = {},
): Promise<Response> {
  const routeNeeds = checksOf(method, path);
  if (!routeNeeds) return fail(404, "route_not_allowed", "not allowed");
  // Reads start in the object while Studio checks (below). A content RPC of pure reads builds no link and writes
  // nothing, so it does not wait for the project list (meta: the preview server and the owner, not a permission).
  const readAhead = readAheadOf(method, path, body);
  const needs = readAhead && method === "POST" ? routeNeeds.filter((c) => c !== "meta") : routeNeeds;
  if (!env.DELIVERY || !env.CMS_SITE) return fail(503, "storage_unconfigured", "This deco Editor has no binding to the CMS storage (DELIVERY, CMS_SITE).");
  const started = performance.now();
  const timing: string[] = [];
  const ns = env.CMS_SITE;
  const object = () => ns.get(ns.idFromName(site), { locationHint: "enam" });
  const url = `https://cms-site/${encodeURIComponent(site)}/${path}${search}`;
  // Defense in depth: the parsed URL must still name this site and this exact path (no dot segments, no backslashes).
  if (new URL(url).pathname !== `/${encodeURIComponent(site)}/${path}`) return fail(404, "route_not_allowed", "not allowed");
  // Read-ahead (the latency gate of the plan, D3): a pure read (the drafts list, a draft, releases, a content RPC of
  // reads) starts in the object while Studio checks, and its answer is used only when every check passed; on a
  // refusal it is dropped unread.
  const ahead = readAhead
    ? object().fetch(url, { method, headers: { [READ_AHEAD_HEADER]: "1", ...(body !== null ? { "content-type": "application/json" } : {}) }, body })
    : null;
  ahead?.catch(() => {});
  const t0 = performance.now();
  const checks = timed(studioChecks(env, org, site, auth, opts.f ?? fetch, !!opts.bearer), timing);
  let verdict: Awaited<ReturnType<typeof decide>>;
  try {
    verdict = await decide(checks, needs, { rollback: /^releases\//.test(path) });
  } catch (e) {
    if (!(e instanceof Refused)) throw e;
    ahead?.then((r) => r.body?.cancel(), () => {});
    console.warn(JSON.stringify({ event: "cms.refused", site, method, route: path.replace(/^drafts\/[^/]+/, "drafts/:name").replace(/^releases\/[^/]+/, "releases/:id"), status: e.response.status }));
    return withTiming(e.response, timing, started);
  }
  const ctx: EditorContext = {
    userId: verdict.userId,
    via: editorVia(auth),
    owner: verdict.project?.organizationId ?? org,
    project: verdict.project ? { id: verdict.project.id, metadata: { previewServerUrl: verdict.project.settings.previewServerUrl, productionUrl: verdict.project.settings.productionUrl } } : null,
    domains: verdict.domains,
  };
  const t = ahead ? t0 : performance.now();
  let res: Response;
  try {
    res = ahead
      ? await ahead
      : await object().fetch(url, {
          method,
          headers: { [CTX_HEADER]: encodeURIComponent(JSON.stringify(ctx)), ...(body !== null ? { "content-type": "application/json" } : {}) },
          body,
        });
  } catch (e) {
    timing.push(`do;desc="threw";dur=${Math.round(performance.now() - t)}`);
    if (isReleaseRoute(method, path)) return withTiming(await publishUnknown(env, site, e), timing, started);
    throw e;
  }
  timing.push(`do;desc="${ahead ? "read-ahead " : ""}${res.headers.get("x-do-timing") ?? ""}";dur=${Math.round(performance.now() - t)}`);
  if (ahead && method === "GET" && /^drafts\/[^/]+$/.test(path) && res.ok) {
    // The object read the draft without the project: its link is built here, as Studio's `draftResource` does.
    const draft = (await res.json()) as { pointer?: string | null; previewUrl?: string | null };
    draft.previewUrl = draftPreviewUrl(ctx.project?.metadata ?? null, draft.pointer ?? null);
    return withTiming(Response.json(draft, { headers: { "cache-control": "no-store" } }), timing, started);
  }
  return withTiming(new Response(res.body, { status: res.status, headers: { "content-type": res.headers.get("content-type") ?? "application/json", "cache-control": "no-store" } }), timing, started);
}

/** A draft's preview link, as Studio's `draftResource` builds it: the preview server's origin (`previewOrigin` in
 * routes-cms.ts: `resolvePreviewServerUrl`) and the `?__draft=` pointer; null without either. */
export function draftPreviewUrl(metadata: { previewServerUrl?: string | null; productionUrl?: string | null } | null, pointer: string | null): string | null {
  const url = resolvePreviewServerUrl(metadata);
  if (!url || !pointer) return null;
  let origin: string;
  try {
    origin = new URL(url).origin;
  } catch {
    return null;
  }
  return `${origin}/?__draft=${encodeURIComponent(pointer)}`;
}

/**
 * A publish or rollback whose object call broke (a deploy or a reset of the object): it may or may not have moved
 * latest.json. Purge it (best effort), read what is live and say so: the client reloads Releases.
 */
async function publishUnknown(env: Env, site: string, error: unknown): Promise<Response> {
  console.error(JSON.stringify({ event: "cms.release.unknown", site, error: error instanceof Error ? error.message : String(error) }));
  await createDeliveryPurge({ zoneId: env.CF_DELIVERY_ZONE_ID, apiToken: env.CF_PURGE_API_TOKEN })
    .purge(deliveryKeys.latest(site))
    .catch(() => {});
  const live = env.DELIVERY ? await readLatest(createR2DeliveryStore(env.DELIVERY), site).catch(() => null) : null;
  return Response.json(
    { error: "The publish was interrupted. Check Releases to see what is live.", code: "publish_unknown", live: live?.latest.revision ?? null },
    { status: 502, headers: { "cache-control": "no-store" } },
  );
}

function withTiming(res: Response, timing: string[], started: number): Response {
  const out = new Response(res.body, res);
  out.headers.set("server-timing", [...timing, `total;dur=${Math.round(performance.now() - started)}`].join(", "));
  return out;
}
