// deco Studio is the identity provider and the source of truth for orgs, members and projects. The CMS decides from
// Studio's app token alone (src/app-token.ts): no call to Studio per CMS request. The other calls to Studio here are
// the sign-in, the org and site pickers, assets, hosting, monitoring and the list of site tokens.
import * as z from "zod/mini";
import { AppTokenError, appAccess, PERMS, requirePerm, type AppAccess, type AppCredential } from "./app-token";
import { directCmsCall, editorContext, fail, ownsSite, permOf, pushSchema, releaseChangesCall } from "./cms/direct";
import { legacyCmsCall } from "./cms/legacy";
import { withStudioDrafts } from "./cms/studio-drafts";
import { watchTicket } from "./cms/watch";
import { effectivePreviewAddresses, previewOriginOf, type SiteSettings, type SiteSettingsPatch } from "./cms/settings";
import { studioOrigin, type Env } from "./env";
import { PATHS_ROUTE, sitePaths } from "./monitor-paths";
import { RUNTIME_ROUTE, siteRuntime } from "./monitor-runtime";
import { ERROR_KINDS_ROUTE, PAGES_ROUTE, ROUTE_EVENTS_ROUTE, siteErrorKinds, sitePages, siteRouteEvents } from "./monitor-pages";
import { collectorConfigured } from "./monitor-paths";
import { analyticsSiteOf, AUDIENCE_ROUTE, audienceDirect, audienceQuery, siteAudience } from "./monitor-audience";
import { SITE_DATA_ROUTE, SITE_EVENTS_ROUTE, siteData, siteEvents } from "./monitor-site";

export { studioOrigin };
export const callbackUrl = (origin: string) => `${origin}/auth/studio/callback`;

const SCOPE = "openid profile email offline_access";

const Client = z.object({ client_id: z.string().check(z.minLength(1)) });
export const Token = z.object({
  access_token: z.string().check(z.minLength(1)),
  id_token: z.optional(z.string()),
  refresh_token: z.optional(z.string()),
  expires_in: z.optional(z.number()),
});
export type Token = z.output<typeof Token>;

const Userinfo = z.object({
  email: z.string(),
  email_verified: z.literal(true),
  name: z.optional(z.nullable(z.string())),
});

/** This origin's public OAuth client at Studio (dynamic client registration, no secret), kept in KV. */
export async function studioClient(env: Env, origin: string): Promise<string | null> {
  const key = `studio-client:${origin}`;
  const known = await env.OAUTH_KV.get(key);
  if (known) return known;
  const res = await fetch(`${studioOrigin(env)}/api/auth/mcp/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "deco Editor",
      redirect_uris: [callbackUrl(origin)],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      scope: SCOPE,
    }),
  })
    .then(async (r) => (r.ok ? Client.safeParse(await r.json()) : null))
    .catch(() => null);
  if (!res?.success) return null;
  await env.OAUTH_KV.put(key, res.data.client_id);
  return res.data.client_id;
}

export const authorizeScope = SCOPE;

const TOKEN_TIMEOUT_MS = 10_000;

/** `refused`: Studio said that this code or token is no good. Otherwise it did not answer as it should: ask again later. */
export type TokenAnswer = { token: Token } | { token: null; refused: boolean };

async function tokenRequest(env: Env, body: Record<string, string>): Promise<TokenAnswer> {
  const res = await fetch(`${studioOrigin(env)}/api/auth/mcp/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams(body),
    signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
  }).catch(() => null);
  if (!res?.ok) return { token: null, refused: res?.status === 400 || res?.status === 401 };
  const parsed = Token.safeParse(await res.json().catch(() => null));
  return parsed.success ? { token: parsed.data } : { token: null, refused: false };
}

export const exchangeCode = (env: Env, p: { code: string; origin: string; clientId: string; verifier: string }) =>
  tokenRequest(env, {
    grant_type: "authorization_code",
    code: p.code,
    redirect_uri: callbackUrl(p.origin),
    client_id: p.clientId,
    code_verifier: p.verifier,
  });

export const refreshToken = (env: Env, p: { refreshToken: string; clientId: string }) =>
  tokenRequest(env, { grant_type: "refresh_token", refresh_token: p.refreshToken, client_id: p.clientId });

export async function userinfo(env: Env, accessToken: string) {
  const res = await fetch(`${studioOrigin(env)}/api/auth/mcp/userinfo`, {
    headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
  }).catch(() => null);
  if (!res?.ok) return null;
  const parsed = Userinfo.safeParse(await res.json().catch(() => null));
  return parsed.success ? parsed.data : null;
}

/** Whether Studio still accepts this access token (it can end a login early). Throws when Studio does not answer. */
export async function tokenAccepted(env: Env, accessToken: string): Promise<boolean> {
  const res = await fetch(`${studioOrigin(env)}/api/auth/mcp/userinfo`, {
    headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
    signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
  }).catch(() => null);
  if (res?.ok) return true;
  if (res?.status === 401) return false;
  throw new StudioError(503, STUDIO_SILENT);
}

/**
 * How a call to Studio (not the CMS) proves who the user is: the session's OAuth access token, or the x-studio-token
 * Studio sends to MCP. The CMS never takes the x-studio-token: it takes only an app token (src/app-token.ts).
 */
export type StudioAuth = { bearer: string } | { studioToken: string };

// Studio accepts its own x-studio-token as a Bearer token on its routes (hosting, assets, monitoring, the pickers).
export const authHeaders = (auth: StudioAuth): Record<string, string> => ({ authorization: `Bearer ${"bearer" in auth ? auth.bearer : auth.studioToken}` });

export const STUDIO_SILENT = "deco Studio did not answer. Try again in a moment.";

export class StudioError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function studioGet<T>(env: Env, path: string, auth: StudioAuth): Promise<T> {
  const res = await fetch(`${studioOrigin(env)}${path}`, { headers: { ...authHeaders(auth), accept: "application/json" } });
  if (!res.ok) throw new StudioError(res.status, `Studio ${path}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

export interface Organization {
  id: string;
  slug: string;
  name: string;
  logo?: string | null;
}

export async function organizations(env: Env, auth: StudioAuth): Promise<Organization[]> {
  const out = await studioGet<{ organizations?: Organization[] } | Organization[]>(env, "/api/_me/organizations", auth);
  return Array.isArray(out) ? out : (out.organizations ?? []);
}

export type { SiteSettings, SiteSettingsPatch };

/** A project of the org, as Studio's own management MCP lists it (`COLLECTION_VIRTUAL_MCP_LIST`). */
export interface Project {
  id: string;
  title: string;
  icon: string | null;
  /** The v8 site slug (`metadata.siteSlug`), or null when the project is not a site. */
  site: string | null;
  /** The settings in the Studio project's metadata. Only the sites on hold (src/cms/legacy.ts) still read them. */
  settings: SiteSettings;
  /** `metadata.assetStorageConfigId`: an explicit asset storage, else the site's managed one is matched by slug. */
  assetStorageConfigId: string | null;
  /** The org's id (`organization_id`), when Studio lists it. */
  organizationId: string | null;
  /** When Studio last changed the project (`updated_at`), if listed. */
  updatedAt: string | null;
  /** `metadata.analyticsSiteSlug`: the site its analytics reads instead (Studio's `resolveAnalyticsSiteSlug`). */
  analyticsSite: string | null;
  /** `metadata.decoAnalytics.id`: the Deco Analytics registration Studio stored for a site it doesn't host. */
  decoAnalyticsId: string | null;
  /** `metadata.vtexMediaUpload`: the project's media go to its VTEX store (Studio's Site settings). */
  vtexMediaUpload: boolean;
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

export function toProject(raw: unknown): Project | null {
  const vm = raw as { id?: unknown; title?: unknown; icon?: unknown; organization_id?: unknown; updated_at?: unknown; metadata?: Record<string, unknown> | null };
  if (typeof vm?.id !== "string") return null;
  const m = vm.metadata ?? {};
  return {
    id: vm.id,
    title: str(vm.title) ?? vm.id,
    icon: str(vm.icon),
    site: str(m.siteSlug),
    settings: { previewServerUrl: str(m.previewServerUrl), productionUrl: str(m.productionUrl), fastPreviewInPlace: m.fastPreviewInPlace === true },
    assetStorageConfigId: str(m.assetStorageConfigId),
    organizationId: str(vm.organization_id),
    updatedAt: str(vm.updated_at),
    analyticsSite: str(m.analyticsSiteSlug),
    vtexMediaUpload: m.vtexMediaUpload === true,
    decoAnalyticsId: (() => {
      const r = m.decoAnalytics as { id?: unknown; key?: unknown } | null | undefined;
      return r && typeof r === "object" && str(r.key) ? str(r.id) : null;
    })(),
  };
}

/**
 * Call one tool of Studio's management MCP (`POST /api/:org/mcp/self`, stateless JSON-RPC) as the person. These are the
 * tools the Studio app itself uses, so Studio applies the same permission checks. No Studio change.
 */
export function selfTool(env: Env, org: string, auth: StudioAuth, name: string, args: Record<string, unknown>, f: typeof fetch = fetch): Promise<unknown> {
  return selfToolAt(env, `/api/${encodeURIComponent(org)}/mcp/self`, auth, name, args, f);
}

/** `selfTool` at a given path: `/api/:org/mcp/self`, or Studio's org-less `/mcp/self` (ORGANIZATION_CREATE for a person in no org). */
export async function selfToolAt(env: Env, path: string, auth: StudioAuth, name: string, args: Record<string, unknown>, f: typeof fetch = fetch): Promise<unknown> {
  const res = await f(`${studioOrigin(env)}${path}`, {
    method: "POST",
    headers: { ...authHeaders(auth), "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  if (!res.ok) throw new StudioError(res.status, `Studio ${name}: HTTP ${res.status}`);
  const rpc = parseRpc(await res.text());
  const result = rpc?.result as { isError?: boolean; structuredContent?: unknown; content?: Array<{ type: string; text?: string }> } | undefined;
  const text = result?.content?.find((c) => c.type === "text")?.text;
  if (!result || result.isError) {
    // Studio's tool errors are text; a permission refusal reads "forbidden"/"access denied".
    const forbidden = /forbidden|access denied|not allowed|permission/i.test(text ?? "");
    throw new StudioError(rpc?.error ? 502 : forbidden ? 403 : 400, text?.slice(0, 300) || `Studio ${name} failed`);
  }
  return result.structuredContent ?? JSON.parse(text ?? "{}");
}

/** The org's projects. Studio applies the person's project scope. */
export async function projects(env: Env, org: string, auth: StudioAuth, f: typeof fetch = fetch): Promise<Project[]> {
  const out = (await selfTool(env, org, auth, "COLLECTION_VIRTUAL_MCP_LIST", { limit: 500 }, f)) as { items?: unknown[] };
  return (out.items ?? []).flatMap((raw) => toProject(raw) ?? []);
}

/** The CMS routes this app answers, below `cms/`, besides the owned sites' routes (`permOf`): the list of site tokens, and the ticket of the watch channel. */
export const cmsRouteAllowed = (method: string, path: string) => cmsPathSafe(path) && (permOf(method, path) !== null || (method === "GET" && (path === "site-tokens" || path === "watch")));

/**
 * A CMS path's segments must be plain names: no `.`/`..`, no backslash, no encoded backslash. The route
 * regexes alone accept `..\\victim\\…`, which the URL parser turns into another site's path (security fix).
 */
export function cmsPathSafe(path: string, search = ""): boolean {
  if (/[\\#]/.test(path) || /[\\#]/.test(search)) return false;
  for (const seg of path.split("/")) {
    if (!/^[A-Za-z0-9._~%-]+$/.test(seg)) return false;
    let decoded: string;
    try {
      decoded = decodeURIComponent(seg);
    } catch {
      return false;
    }
    if (decoded === "." || decoded === ".." || decoded.includes("\\")) return false;
  }
  return true;
}

/** Largest request body forwarded to the CMS (Studio's own RPC limit is 8 MiB). */
export const CMS_MAX_BODY = 8 * 1024 * 1024;

/** Largest schema `push_schema` takes (Studio's `PUT /api/cms/:site/schema` limit). */
export const SCHEMA_MAX_BYTES = 16 * 1024 * 1024;

/**
 * The CMS gate: one call to the hosted CMS (`cms/<path>`), as the person. Only the CMS tools (src/cms/tools.ts), which
 * build `path` from validated identifiers, and `siteSettingsCall` call it; no caller passes a path through. The app token (`cred`) is verified here and
 * must name the URL's org and the site with the route's permission (`permOf`); then a site this editor owns
 * (`ownsSite`) is served by its Durable Object (src/cms/direct.ts), with no call to Studio. A site on hold keeps
 * Studio's routes (src/cms/legacy.ts) and needs a Studio credential (`studio`). The list of site tokens is Studio's
 * (it needs `studio` too). `path` is the part after `cms/`, URL-encoded per segment; `search` keeps the query.
 */
export async function cmsCall(
  env: Env,
  org: string,
  site: string,
  cred: AppCredential,
  studio: StudioAuth | null,
  method: string,
  path: string,
  search: string,
  body: string | null,
  /** The call came with the editor's browser session: its writes are recorded as `editor` (./cms/direct.ts). */
  session = false,
): Promise<Response> {
  if (!cmsRouteAllowed(method, path) || !cmsPathSafe(path, search)) return Response.json({ error: "not allowed", code: "route_not_allowed" }, { status: 404 });
  let access: AppAccess;
  try {
    access = await appAccess(env, cred, org, site);
    requirePerm(access.grant, permOf(method, path, body) ?? PERMS.read);
    // A draft's own preview address steers where the editor frames the draft (and sends its pointer), as the site's
    // previewServerUrl does, and its `trustHost` decides whether latest.json lists its host: both need the same
    // permission as the site's settings.
    if (method === "PATCH" && /^drafts\/[^/]+$/.test(path) && body !== null && /"(previewServerUrl|trustHost)"\s*:/.test(body)) requirePerm(access.grant, PERMS.settings);
  } catch (e) {
    if (e instanceof AppTokenError) return e.response();
    throw e;
  }
  if (path === "site-tokens") {
    if (!studio) return fail(401, "studio_sign_in_required", "The list of site tokens needs a deco Studio sign-in.");
    const res = await fetch(`${studioOrigin(env)}/api/cms/${encodeURIComponent(site)}/site-tokens`, { headers: { ...authHeaders(studio), accept: "application/json" } });
    return new Response(res.body, { status: res.status, headers: { "content-type": res.headers.get("content-type") ?? "application/json", "cache-control": "no-store" } });
  }
  // What a release changed: read from the delivery bucket, which holds every v8 site's releases (owned or not).
  const changes = method === "GET" ? /^releases\/([^/]+)\/changes$/.exec(path) : null;
  if (changes) return releaseChangesCall(env, site, decodeURIComponent(changes[1]!));
  if (path === "watch") return watchTicket(env, org, site, editorContext(access, session), { exp: access.claims.exp, writes: access.grant.perms.has(PERMS.draft) });
  // The schema is the site's, in the delivery bucket, for every site the token grants: no Studio switch is read.
  if (method === "PUT" && path === "schema") return pushSchema(env, site, body);
  if (ownsSite(env, site)) {
    // With a Studio sign-in, the drafts that Studio's table still lists are this site's too (src/cms/studio-drafts.ts).
    if (studio) return withStudioDrafts(env, org, site, access, editorContext(access, session), studio, method, path, search, body);
    return directCmsCall(env, site, editorContext(access, session), method, path, search, body);
  }
  // The hold: only a Studio sign-in reaches Studio's routes (the CLI's Bearer path never does: its drafts would land in
  // Postgres otherwise).
  if (!studio || path === "settings") return fail(409, "site_not_on_editor", "This site's drafts are still Studio's: use Studio's API.");
  return legacyCmsCall(env, org, site, studio, method, path, search, body, editorContext(access, session));
}

/** One release of a v8 site, as `GET cms/releases` lists it. */
export interface Release {
  id: string;
  status: "current" | "listed" | "unreadable";
  meta?: { previous: string | null; author: string; via: string; message: string; publishedAt: string; reapplyOf?: string };
}

/** One JSON-RPC answer, sent as JSON or as one SSE `data:` event. */
function parseRpc(text: string): { result?: unknown; error?: unknown } | null {
  const body = text.trimStart().startsWith("{") ? text : (text.split("\n").find((l) => l.startsWith("data:"))?.slice(5) ?? "");
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

/** What this Worker knows about a person's access to a v8 site, from the app token and the site's object. */
export interface SiteAccess {
  org: { slug: string };
  site: string;
  /** The person's Studio user id, from the app token: the `createdBy` of the drafts they made. */
  userId: string;
  /** The site's Studio project (the site slug stands in for its title), or null when none is linked. */
  project: { id: string; title: string } | null;
  /** The site's settings (the site's object owns them), or null when they could not be read. */
  settings: SiteSettings | null;
  /** Not in the token. */
  role: string | null;
  canRead: boolean;
  /** The token has editor:draft.write. */
  canWrite: boolean;
  /** The editor permissions the token names for this site. */
  perms: string[];
  previewUrl: string | null;
  /** Studio's settings page of the project (General, Views, Repository…), or null when the project is not known. */
  studioSettingsUrl: string | null;
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** The site's preview address: the first non-loopback host Studio wrote into `previewHosts` of the live release. */
export async function previewUrl(env: Env, site: string): Promise<string | null> {
  const res = await fetch(`${deliveryOrigin(env)}/sites/${encodeURIComponent(site)}/latest.json`).catch(() => null);
  if (!res?.ok) return null;
  const latest = (await res.json().catch(() => null)) as { previewHosts?: unknown } | null;
  const hosts = Array.isArray(latest?.previewHosts) ? latest.previewHosts.filter((h): h is string => typeof h === "string") : [];
  const host = hosts.find((h) => !LOOPBACK.has(h.replace(/:\d+$/, "")));
  return host ? `https://${host}` : null;
}

export const deliveryOrigin = (env: Pick<Env, "DELIVERY_ORIGIN">) => (env.DELIVERY_ORIGIN || "https://delivery.decocms.com").replace(/\/+$/, "");

/**
 * The settings of a site, read in its object for `siteAccess` (the gate of `get_site_settings`, src/cms/tools.ts); throws
 * AppTokenError. Changes go through the tool `update_site_settings`.
 */
export async function siteSettingsCall(env: Env, org: string, site: string, cred: AppCredential): Promise<SiteSettings & { source?: string }> {
  const res = await cmsCall(env, org, site, cred, null, "GET", "settings", "", null);
  const body = (await res.json().catch(() => null)) as (SiteSettings & { source?: string; error?: string; code?: string }) | null;
  if (!res.ok || !body) {
    const status = ([401, 403, 404, 409, 422, 503] as const).find((s) => s === res.status) ?? 502;
    throw new AppTokenError(status, body?.code ?? "settings", body?.error ?? `Settings: HTTP ${res.status}`);
  }
  return { previewServerUrl: body.previewServerUrl ?? null, productionUrl: body.productionUrl ?? null, fastPreviewInPlace: body.fastPreviewInPlace === true, ...(body.source ? { source: body.source } : {}) };
}

/**
 * May this person open this v8 site? The app token decides (site.read), with no call to Studio; the settings come from
 * the site's object (imported once from the token), and the live release (a public CDN read) is the preview fallback.
 */
export async function siteAccess(env: Env, org: string, site: string, cred: AppCredential, timing: string[] = []): Promise<SiteAccess> {
  const t = performance.now();
  const access = await appAccess(env, cred, org, site);
  timing.push(`token;dur=${Math.round(performance.now() - t)}`);
  const t2 = performance.now();
  const live = previewUrl(env, site);
  live.catch(() => {});
  const settings = ownsSite(env, site)
    ? await siteSettingsCall(env, org, site, cred).catch((e: unknown) => {
        console.warn(JSON.stringify({ event: "site.settings_unreadable", site, error: e instanceof Error ? e.message : String(e) }));
        return null;
      })
    : access.grant.settings;
  timing.push(`settings;dur=${Math.round(performance.now() - t2)}`);
  const projectId = access.grant.projectId;
  return {
    org: { slug: org },
    site,
    userId: access.claims.sub,
    project: projectId ? { id: projectId, title: site } : null,
    settings: settings ? { previewServerUrl: settings.previewServerUrl, productionUrl: settings.productionUrl, fastPreviewInPlace: settings.fastPreviewInPlace } : null,
    role: null,
    canRead: true,
    canWrite: access.grant.perms.has(PERMS.draft),
    perms: [...access.grant.perms],
    // As Studio: the preview server, then the production address (`resolvePreviewServerUrl`), then a host of the live release.
    previewUrl: previewOriginOf(effectivePreviewAddresses(settings, access.grant.settings)) ?? (await live),
    studioSettingsUrl: projectId ? `${studioOrigin(env)}/${encodeURIComponent(org)}/projects/${encodeURIComponent(projectId)}/settings` : null,
  };
}

/**
 * Monitoring reads of a site, as the person (Studio's REST routes; no MCP tool wraps them). GET only, allowlisted:
 * `site/data` and `site/events` (the v8 site's OpenTelemetry: requests, latency, errors, logs), `audience` (traffic),
 * `analytics/status` and `analytics/data` (Deco Analytics: Web Vitals). Studio checks org ownership and the plan.
 * Call it through `readSiteData` (src/site-data.ts), which checks access, bounds the query and caches.
 */
const MONITOR_ROUTES: Record<string, (org: string, site: string) => string> = {
  "site/data": (o, s) => `/api/${o}/monitor/${s}/site/data`,
  "site/events": (o, s) => `/api/${o}/monitor/${s}/site/events`,
  audience: (o, s) => `/api/${o}/monitor/${s}/audience`,
  "analytics/status": (o, s) => `/api/${o}/hosting/${s}/analytics/status`,
  "analytics/data": (o, s) => `/api/${o}/hosting/${s}/analytics/data`,
};
export const monitorRouteAllowed = (path: string) => cmsPathSafe(path) && Object.hasOwn(MONITOR_ROUTES, path);
const MONITOR_PARAMS = new Set(["view", "range", "kinds", "levels", "services", "q", "cursor", "source"]);

export async function monitorCall(env: Env, org: string, site: string, auth: StudioAuth, path: string, search: string, cred?: AppCredential): Promise<Response> {
  // Top pages / paths and tail requests: read from the telemetry warehouse by the editor itself (src/monitor-paths.ts).
  if (path === PATHS_ROUTE) return sitePaths(env, site, search);
  // Node.js runtime health (event loop, heap): the same warehouse, by the editor itself (src/monitor-runtime.ts).
  if (path === RUNTIME_ROUTE) return siteRuntime(env, site, search);
  // Per-route stats, errors by kind over time and a route's logs: the same warehouse (src/monitor-pages.ts).
  if (path === PAGES_ROUTE) return sitePages(env, site, search);
  if (path === ERROR_KINDS_ROUTE) return siteErrorKinds(env, site, search);
  if (path === ROUTE_EVENTS_ROUTE) return siteRouteEvents(env, site, search);
  // Every site/data view and the Logs stream: the same warehouse and SQL as Studio's (src/monitor-site.ts). Studio
  // answers them still when the warehouse isn't configured here. audience and analytics/* stay on Studio: they read
  // the org's customer lake (per-org registration via the control plane), OneDollarStats and Plausible. The audience is
  // answered here too when those sources are configured (src/monitor-audience.ts).
  if (collectorConfigured(env)) {
    if (path === SITE_DATA_ROUTE) return siteData(env, site, search);
    if (path === SITE_EVENTS_ROUTE) return siteEvents(env, site, search);
  }
  const route = monitorRouteAllowed(path) ? MONITOR_ROUTES[path] : undefined;
  if (!route) return Response.json({ error: "not allowed", code: "route_not_allowed" }, { status: 404 });
  const q = new URLSearchParams();
  for (const [k, v] of new URLSearchParams(search)) if (MONITOR_PARAMS.has(k)) q.set(k, v.slice(0, 500));
  let target = site;
  if (path === AUDIENCE_ROUTE || path.startsWith("analytics/")) {
    // Audience and Deco Analytics read the project's analytics site (`analyticsSiteSlug`, else its site), as Studio's
    // Monitor does: a migrated site (acme-tanstack) reports under the original one (acme).
    const list = await projects(env, org, auth);
    const own = list.find((p) => p.site?.toLowerCase() === site.toLowerCase()) ?? null;
    const traffic = analyticsSiteOf(own, site);
    if (path === AUDIENCE_ROUTE) {
      const query = audienceQuery(search, Date.now());
      if (query instanceof Response) return query;
      // Another slug must be the org's too: the person's site access, else Studio checks it (`trafficSite`).
      const owned = traffic === site.toLowerCase() || (!!cred && (await appAccess(env, cred, org, traffic).then(() => true, () => false)));
      const trafficProject = traffic === site.toLowerCase() ? own : (list.find((p) => p.site?.toLowerCase() === traffic) ?? null);
      const organizationId = own?.organizationId ?? trafficProject?.organizationId ?? null;
      if (owned && organizationId && audienceDirect(env, query.source)) {
        return siteAudience(env, { organizationId, traffic, storedRegistration: trafficProject?.decoAnalyticsId ?? null }, search);
      }
      if (traffic !== site.toLowerCase()) q.set("trafficSite", traffic);
    } else target = traffic;
  }
  const res = await fetch(`${studioOrigin(env)}${route(encodeURIComponent(org), encodeURIComponent(target))}${q.size ? `?${q}` : ""}`, {
    headers: { ...authHeaders(auth), accept: "application/json" },
  });
  return withSource(res, "studio");
}

/** Studio's answer, its failures tagged `source: "studio"` so the Monitor says who failed (ClickHouse reads say "clickhouse"). */
export async function withSource(res: Response, source: string): Promise<Response> {
  const headers = { "content-type": res.headers.get("content-type") ?? "application/json", "cache-control": "no-store" };
  if (res.ok) return new Response(res.body, { status: res.status, headers });
  const text = await res.text();
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    // not JSON
  }
  const out = body && typeof body === "object" && !Array.isArray(body) ? { ...(body as object), source } : { error: text.slice(0, 500) || `HTTP ${res.status}`, source };
  return Response.json(out, { status: res.status, headers: { "cache-control": "no-store" } });
}

/**
 * Hosting of a site, as the person: the same `/api/:org/hosting/:site/*` routes Studio's own Hosting tab calls (a BFF
 * over the deco control-plane). Allowlisted below (method + path). Studio checks that the org owns the site, lets
 * every member read, and refuses writes to anyone but org owners and admins.
 */
const HOSTING_ROUTES: Array<[string, RegExp]> = [
  ["GET", /^access$/],
  ["GET", /^deployments$/],
  ["GET", /^deployments\/history$/],
  ["GET", /^deployments\/logs$/],
  ["GET", /^domains$/],
  ["GET", /^env$/],
  ["GET", /^secrets$/],
  ["PUT", /^domains$/],
  ["DELETE", /^domains\/[^/]+$/],
  ["PUT", /^env$/],
  ["POST", /^deploy$/],
];
/** Plain segments only (no dot segments, backslashes, encoded or not), as for the CMS (`cmsPathSafe`). */
export const hostingRouteAllowed = (method: string, path: string) => cmsPathSafe(path) && HOSTING_ROUTES.some(([m, re]) => m === method && re.test(path));
const HOSTING_PARAMS = new Set(["limit", "commit", "env"]);

/** The body of a hosting write, or null when its shape is wrong (checked here so a bad call never reaches Studio). */
export function hostingBody(method: string, path: string, body: unknown): unknown | null {
  const o = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  if (method === "PUT" && path === "domains") return typeof o?.host === "string" && o.host.trim() ? { host: o.host.trim().toLowerCase() } : null;
  if (method === "POST" && path === "deploy") return { mode: "current" };
  if (method === "PUT" && path === "env") {
    if (!Array.isArray(o?.vars)) return null;
    const vars = [];
    for (const v of o.vars as unknown[]) {
      const e = v as { name?: unknown; value?: unknown; scope?: unknown };
      if (typeof e?.name !== "string" || !e.name.trim() || typeof e.value !== "string") return null;
      if (e.scope !== undefined && e.scope !== "runtime" && e.scope !== "build") return null;
      vars.push({ name: e.name.trim(), value: e.value, ...(e.scope ? { scope: e.scope } : {}) });
    }
    return { vars };
  }
  return null;
}

export async function hostingCall(env: Env, org: string, site: string, auth: StudioAuth, method: string, path: string, search: string, body: unknown): Promise<Response> {
  if (!hostingRouteAllowed(method, path)) return Response.json({ error: "not allowed", code: "route_not_allowed" }, { status: 404 });
  let payload: string | null = null;
  if (method === "PUT" || method === "POST") {
    const clean = hostingBody(method, path, body);
    if (clean === null) return Response.json({ error: "bad request", code: "bad_request" }, { status: 400 });
    payload = JSON.stringify(clean);
  }
  const q = new URLSearchParams();
  for (const [k, v] of new URLSearchParams(search)) if (HOSTING_PARAMS.has(k)) q.set(k, v.slice(0, 200));
  const res = await fetch(`${studioOrigin(env)}/api/${encodeURIComponent(org)}/hosting/${encodeURIComponent(site)}/${path}${q.size ? `?${q}` : ""}`, {
    method,
    headers: { ...authHeaders(auth), accept: "application/json", ...(payload !== null ? { "content-type": "application/json" } : {}) },
    body: payload,
  });
  return new Response(res.body, { status: res.status, headers: { "content-type": res.headers.get("content-type") ?? "application/json", "cache-control": "no-store" } });
}
