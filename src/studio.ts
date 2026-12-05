// deco Studio is the identity provider and the source of truth for orgs, members, projects and site access.
// This Worker stores no org or member: every decision asks Studio, on every request (no cache of permissions).
import * as z from "zod/mini";
import { directCmsCall, fail, ownsSite, Refused, studioChecks, timed } from "./cms/direct";
import { legacyCmsCall } from "./cms/legacy";
import { resolvePreviewServerUrl } from "./cms/studio/shared";
import type { Env } from "./env";

export const studioOrigin = (env: Pick<Env, "STUDIO_ORIGIN">) => (env.STUDIO_ORIGIN || "https://studio.decocms.com").replace(/\/+$/, "");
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

async function tokenRequest(env: Env, body: Record<string, string>): Promise<Token | null> {
  const res = await fetch(`${studioOrigin(env)}/api/auth/mcp/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams(body),
  }).catch(() => null);
  if (!res?.ok) return null;
  const parsed = Token.safeParse(await res.json().catch(() => null));
  return parsed.success ? parsed.data : null;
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

/** How a call proves who the user is: the session's OAuth access token, or the x-studio-token Studio sends to MCP. */
export type StudioAuth = { bearer: string } | { studioToken: string };

// Studio already accepts its own x-studio-token as a Bearer token on every route (no Studio change): with it, an org
// owner or admin passes the CMS checks; a plain member does not (the token carries the connection's tool scopes, not
// the member's role). Decided with the PO (27/11): only admins edit from inside Studio for now.
export const authHeaders = (auth: StudioAuth): Record<string, string> => ({ authorization: `Bearer ${"bearer" in auth ? auth.bearer : auth.studioToken}` });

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

/** The site settings that live in the Studio project's metadata (the same keys as Studio › Project settings › Site). */
export interface SiteSettings {
  /** The site's address, where the editor previews drafts (`metadata.previewServerUrl`). */
  previewServerUrl: string | null;
  /** The deco.cx production address (`metadata.productionUrl`); read only here. Studio previews on it when no preview server is set. */
  productionUrl: string | null;
  /** "Instant preview (experimental)": refresh edits in place through the site's /live/previews route (`metadata.fastPreviewInPlace`). */
  fastPreviewInPlace: boolean;
}

/** The settings that this app may write. Each key is merged into the project's metadata by Studio. */
export type SiteSettingsPatch = Partial<Pick<SiteSettings, "previewServerUrl" | "fastPreviewInPlace">>;

/** A project of the org, as Studio's own management MCP lists it (`COLLECTION_VIRTUAL_MCP_LIST`). */
export interface Project {
  id: string;
  title: string;
  icon: string | null;
  /** The v8 site slug (`metadata.siteSlug`), or null when the project is not a site. */
  site: string | null;
  /** `metadata.blocksV8 === true`: the project runs on Blocks v8. */
  blocksV8: boolean;
  settings: SiteSettings;
  /** `metadata.assetStorageConfigId`: an explicit asset storage, else the site's managed one is matched by slug. */
  assetStorageConfigId: string | null;
  /** The org's id (`organization_id`), when Studio lists it. */
  organizationId: string | null;
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

export function toProject(raw: unknown): Project | null {
  const vm = raw as { id?: unknown; title?: unknown; icon?: unknown; organization_id?: unknown; metadata?: Record<string, unknown> | null };
  if (typeof vm?.id !== "string") return null;
  const m = vm.metadata ?? {};
  return {
    id: vm.id,
    title: str(vm.title) ?? vm.id,
    icon: str(vm.icon),
    site: str(m.siteSlug),
    blocksV8: m.blocksV8 === true,
    settings: { previewServerUrl: str(m.previewServerUrl), productionUrl: str(m.productionUrl), fastPreviewInPlace: m.fastPreviewInPlace === true },
    assetStorageConfigId: str(m.assetStorageConfigId),
    organizationId: str(vm.organization_id),
  };
}

/**
 * Call one tool of Studio's management MCP (`POST /api/:org/mcp/self`, stateless JSON-RPC) as the person. These are the
 * tools the Studio app itself uses, so Studio applies the same permission checks. No Studio change.
 */
export async function selfTool(env: Env, org: string, auth: StudioAuth, name: string, args: Record<string, unknown>, f: typeof fetch = fetch): Promise<unknown> {
  const res = await f(`${studioOrigin(env)}/api/${encodeURIComponent(org)}/mcp/self`, {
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

/** A site address as Studio stores it: an http(s) URL, without path. Null clears it. */
export function cleanSiteUrl(value: unknown): string | null | undefined {
  if (value === null || value === "") return null;
  if (typeof value !== "string") return undefined;
  const raw = /^[a-z][a-z0-9+.-]*:\/\//i.test(value.trim()) ? value.trim() : `https://${value.trim()}`;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" && u.protocol !== "http:") return undefined;
    return u.origin;
  } catch {
    return undefined;
  }
}

/** The body of a settings change, or null when a key is wrong. Unknown keys are refused. */
export function parseSettingsPatch(body: unknown): SiteSettingsPatch | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const out: SiteSettingsPatch = {};
  for (const [k, v] of Object.entries(body)) {
    if (k === "previewServerUrl") {
      const url = cleanSiteUrl(v);
      if (url === undefined) return null;
      out.previewServerUrl = url;
    } else if (k === "fastPreviewInPlace" && typeof v === "boolean") out.fastPreviewInPlace = v;
    else return null;
  }
  return Object.keys(out).length ? out : null;
}

/** Write site settings into the project's metadata with Studio's own update tool (Studio merges the keys). */
export async function updateSiteSettings(env: Env, org: string, site: string, auth: StudioAuth, patch: SiteSettingsPatch): Promise<Project> {
  const project = (await projects(env, org, auth)).find((p) => p.site === site);
  if (!project) throw new StudioError(404, "Site not found in this organization.");
  const metadata: Record<string, unknown> = {};
  if (patch.previewServerUrl !== undefined) metadata.previewServerUrl = patch.previewServerUrl;
  if (patch.fastPreviewInPlace !== undefined) metadata.fastPreviewInPlace = patch.fastPreviewInPlace;
  const out = (await selfTool(env, org, auth, "COLLECTION_VIRTUAL_MCP_UPDATE", { id: project.id, data: { metadata } })) as { item?: unknown };
  return toProject(out.item) ?? project;
}

/**
 * The CMS routes this app answers, below `cms/` (method + path), with Studio's paths and answers (`PATCH drafts/:name`,
 * a draft's label, is the editor's own). Schema pushes are left out on purpose: they are the site's build, not editing.
 * Site tokens are listed (key ids only) for Settings, from Studio; issuing one stays in Studio › Settings › Site.
 */
const CMS_ROUTES: Array<[string, RegExp]> = [
  ["GET", /^drafts$/],
  ["POST", /^drafts$/],
  ["GET", /^drafts\/[^/]+$/],
  ["DELETE", /^drafts\/[^/]+$/],
  ["PATCH", /^drafts\/[^/]+$/],
  ["POST", /^drafts\/[^/]+\/rpc$/],
  ["POST", /^drafts\/[^/]+\/publish$/],
  ["GET", /^releases$/],
  ["POST", /^releases\/[^/]+\/rollback$/],
  ["GET", /^site-tokens$/],
];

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

export const cmsRouteAllowed = (method: string, path: string) => cmsPathSafe(path) && CMS_ROUTES.some(([m, re]) => m === method && re.test(path));

/** Largest request body forwarded to Studio's CMS (Studio's own RPC limit is 8 MiB). */
export const CMS_MAX_BODY = 8 * 1024 * 1024;

/**
 * One call of the editor to the hosted CMS (`cms/<path>`), as the person. A site this editor owns (`ownsSite`) is
 * served by its Durable Object after Studio's checks (src/cms/direct.ts); a site on hold keeps Studio's routes
 * (src/cms/legacy.ts). The list of site tokens is always Studio's, after an uncached org check. `path` is the part after
 * `cms/`, URL-encoded per segment; `search` keeps the query (release cursors).
 */
export async function cmsCall(
  env: Env,
  org: string,
  site: string,
  auth: StudioAuth,
  method: string,
  path: string,
  search: string,
  body: string | null,
  opts: { bearer?: boolean } = {},
): Promise<Response> {
  if (!cmsRouteAllowed(method, path) || !cmsPathSafe(path, search)) return Response.json({ error: "not allowed", code: "route_not_allowed" }, { status: 404 });
  if (path === "site-tokens") {
    try {
      await studioChecks(env, org, site, auth).org();
    } catch (e) {
      if (e instanceof Refused) return e.response;
      throw e;
    }
    const res = await fetch(`${studioOrigin(env)}/api/cms/${encodeURIComponent(site)}/site-tokens`, { headers: { ...authHeaders(auth), accept: "application/json" } });
    return new Response(res.body, { status: res.status, headers: { "content-type": res.headers.get("content-type") ?? "application/json", "cache-control": "no-store" } });
  }
  if (ownsSite(env, site)) return directCmsCall(env, org, site, auth, method, path, search, body, opts);
  // The hold: the CLI's Bearer path reaches only owned sites (its drafts would land in Postgres otherwise).
  if (opts.bearer) return fail(409, "site_not_on_editor", "This site's drafts are still Studio's: use Studio's API.");
  return legacyCmsCall(env, org, site, auth, method, path, search, body);
}

/** One release of a v8 site, as `GET cms/releases` lists it. */
export interface Release {
  id: string;
  status: "current" | "listed" | "unreadable";
  meta?: { previous: string | null; author: string; via: string; message: string; publishedAt: string };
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

/** What this Worker knows about a person's access to a v8 site, from routes Studio already has. */
export interface SiteAccess {
  org: { slug: string };
  site: string;
  /** The project is not known without a Studio change; the site slug stands in for its title. */
  project: { id: string; title: string; assetStorageConfigId: string | null } | null;
  /** The site settings from the project, or null when the project could not be read. */
  settings: SiteSettings | null;
  blocksV8: boolean;
  /** Not known without a Studio change. */
  role: string | null;
  canRead: boolean;
  /** Assumed equal to canRead; Studio still refuses a write the person may not make. */
  canWrite: boolean;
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
 * May this person open this v8 site? The CMS read check and the org check (src/cms/direct.ts, `studioChecks`), and the
 * site's project in the org (title, settings, preview server), in parallel, as the person, on every call (no cache).
 * The live release (the preview fallback, a public CDN read) is read beside them, not after; it is used only when the
 * project has no preview server. `timing` gets each one's duration (Server-Timing entries).
 */
export async function siteAccess(env: Env, org: string, site: string, auth: StudioAuth, timing: string[] = []): Promise<SiteAccess> {
  const checks = timed(studioChecks(env, org, site, auth), timing);
  const t = performance.now();
  const live = previewUrl(env, site).finally(() => timing.push(`cdn-latest;dur=${Math.round(performance.now() - t)}`));
  let project: Awaited<ReturnType<typeof checks.meta>>;
  try {
    const [, , meta] = await Promise.all([checks.read(), checks.org(), checks.meta()]);
    project = meta;
  } catch (e) {
    if (e instanceof Refused) throw new StudioError(e.response.status === 401 || e.response.status === 403 || e.response.status === 404 ? e.response.status : 502, `Studio refused (HTTP ${e.response.status}).`);
    throw e;
  }
  return {
    org: { slug: org },
    site,
    project: { id: project.id, title: project.title, assetStorageConfigId: project.assetStorageConfigId },
    settings: project.settings,
    blocksV8: project.blocksV8,
    role: null,
    canRead: true,
    canWrite: true,
    // As Studio: the preview server, then the production address (`resolvePreviewServerUrl`), then a host of the live release.
    previewUrl: originOf(resolvePreviewServerUrl(project.settings)) ?? (await live),
    studioSettingsUrl: `${studioOrigin(env)}/${encodeURIComponent(org)}/projects/${encodeURIComponent(project.id)}/settings`,
  };
}

function originOf(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/**
 * Monitoring reads of a site, as the person (Studio's REST routes; no MCP tool wraps them). GET only, allowlisted:
 * `site/data` and `site/events` (the v8 site's OpenTelemetry: requests, latency, errors, logs), `audience` (traffic),
 * `analytics/status` and `analytics/data` (Deco Analytics: Web Vitals). Studio checks org ownership and the plan.
 */
const MONITOR_ROUTES: Record<string, (org: string, site: string) => string> = {
  "site/data": (o, s) => `/api/${o}/monitor/${s}/site/data`,
  "site/events": (o, s) => `/api/${o}/monitor/${s}/site/events`,
  audience: (o, s) => `/api/${o}/monitor/${s}/audience`,
  "analytics/status": (o, s) => `/api/${o}/hosting/${s}/analytics/status`,
  "analytics/data": (o, s) => `/api/${o}/hosting/${s}/analytics/data`,
};
export const monitorRouteAllowed = (path: string) => Object.hasOwn(MONITOR_ROUTES, path);
const MONITOR_PARAMS = new Set(["view", "range", "kinds", "levels", "services", "q", "cursor", "source"]);

export async function monitorCall(env: Env, org: string, site: string, auth: StudioAuth, path: string, search: string): Promise<Response> {
  const route = MONITOR_ROUTES[path];
  if (!route) return Response.json({ error: "not allowed", code: "route_not_allowed" }, { status: 404 });
  const q = new URLSearchParams();
  for (const [k, v] of new URLSearchParams(search)) if (MONITOR_PARAMS.has(k)) q.set(k, v.slice(0, 500));
  const res = await fetch(`${studioOrigin(env)}${route(encodeURIComponent(org), encodeURIComponent(site))}${q.size ? `?${q}` : ""}`, {
    headers: { ...authHeaders(auth), accept: "application/json" },
  });
  return new Response(res.body, { status: res.status, headers: { "content-type": res.headers.get("content-type") ?? "application/json", "cache-control": "no-store" } });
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
/** A dot segment (also percent-encoded) would let the URL climb out of the site's hosting routes. */
const DOT_SEGMENT = /(^|\/)(\.|%2e){1,2}(\/|$)/i;
export const hostingRouteAllowed = (method: string, path: string) => !DOT_SEGMENT.test(path) && HOSTING_ROUTES.some(([m, re]) => m === method && re.test(path));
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
