// deco Studio is the identity provider and the source of truth for orgs, members, projects and site access.
// This Worker stores no org or member: every decision asks Studio (cached for a few seconds per isolate).
import * as z from "zod/mini";
import { directCmsCall, forgetDraft, isDirectRoute, Refused, rememberDrafts, studioChecks } from "./cms/direct";
import type { CmsDraftRow } from "./cms/studio/shared";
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
  /**
   * `metadata.blocksV8 === true`: the project's "Blocks v8 site" switch in Studio is on. This app opens a site with the
   * switch off too; of the Studio routes it calls, only `deco schema push` (not called here) is refused while it is off.
   */
  blocksV8: boolean;
  settings: SiteSettings;
  /** `metadata.assetStorageConfigId`: an explicit asset storage, else the site's managed one is matched by slug. */
  assetStorageConfigId: string | null;
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

function toProject(raw: unknown): Project | null {
  const vm = raw as { id?: unknown; title?: unknown; icon?: unknown; metadata?: Record<string, unknown> | null };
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
  };
}

/**
 * Call one tool of Studio's management MCP (`POST /api/:org/mcp/self`, stateless JSON-RPC) as the person. These are the
 * tools the Studio app itself uses, so Studio applies the same permission checks. No Studio change.
 */
export async function selfTool(env: Env, org: string, auth: StudioAuth, name: string, args: Record<string, unknown>): Promise<unknown> {
  const res = await fetch(`${studioOrigin(env)}/api/${encodeURIComponent(org)}/mcp/self`, {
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
export async function projects(env: Env, org: string, auth: StudioAuth): Promise<Project[]> {
  const out = (await selfTool(env, org, auth, "COLLECTION_VIRTUAL_MCP_LIST", { limit: 500 })) as { items?: unknown[] };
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
  forgetAccess(org, site);
  return toProject(out.item) ?? project;
}

/**
 * A draft's display name and color, the way Studio stores them: an entry of the project's `metadata.releases`
 * (`{ branch, name, color, createdBy?, createdAt? }`), whose `branch` is the CMS draft's name. The draft's name in R2
 * never changes, so a rename only rewrites this entry, and Studio's version switcher shows the same name and color.
 */
export interface DraftLabel {
  branch: string;
  name: string;
  color: string;
}

/** Studio's cap on `metadata.releases` (RELEASES_MAX). */
export const DRAFT_LABELS_MAX = 300;

/** A change to one draft's label: set its name and/or color (an entry is added when missing), or remove it. */
export type DraftLabelOp = { branch: string; name?: string; color?: string } | { branch: string; remove: true };

const LABEL_COLORS = new Set(["orange", "violet", "blue", "pink", "amber", "teal"]);

/** The body of a label change, or null when it is wrong. */
export function parseDraftLabelOp(body: unknown): DraftLabelOp | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  if (typeof b.branch !== "string" || !/^[A-Za-z0-9][A-Za-z0-9/._-]{0,254}$/.test(b.branch)) return null;
  for (const k of Object.keys(b)) if (!["branch", "name", "color", "remove"].includes(k)) return null;
  if (b.remove === true) return Object.keys(b).length === 2 ? { branch: b.branch, remove: true } : null;
  if (b.remove !== undefined) return null;
  const op: { branch: string; name?: string; color?: string } = { branch: b.branch };
  if (b.name !== undefined) {
    if (typeof b.name !== "string" || !b.name.trim() || b.name.trim().length > 80) return null;
    op.name = b.name.trim();
  }
  if (b.color !== undefined) {
    if (typeof b.color !== "string" || !LABEL_COLORS.has(b.color)) return null;
    op.color = b.color;
  }
  return op.name !== undefined || op.color !== undefined ? op : null;
}

/** The labels in a project's raw `metadata.releases` (entries that are not well formed are skipped). */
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

/** The site's draft labels (Studio's `metadata.releases`). */
export async function draftLabels(env: Env, org: string, site: string, auth: StudioAuth): Promise<DraftLabel[]> {
  return labelsOf((await rawProject(env, org, site, auth)).metadata.releases);
}

/**
 * Change one draft's label: read the project's `metadata.releases` fresh, change that entry and write the whole list
 * back with Studio's update tool (Studio merges metadata by key, so `releases` is replaced as a whole, as Studio does).
 */
export async function updateDraftLabel(env: Env, org: string, site: string, auth: StudioAuth, op: DraftLabelOp, who: string | null = null): Promise<DraftLabel[]> {
  const project = await rawProject(env, org, site, auth);
  const next = applyDraftLabel(project.metadata.releases, op, who);
  await selfTool(env, org, auth, "COLLECTION_VIRTUAL_MCP_UPDATE", { id: project.id, data: { metadata: { releases: next } } });
  forgetAccess(org, site); // the project changed: the next access read sees it
  return labelsOf(next);
}

/**
 * The Studio CMS routes this app may call, below `/api/cms/:site/` (method + path). Schema pushes are left out on
 * purpose: they are the site's build, not editing. Site tokens are listed (key ids only) for Settings; issuing one is
 * refused here and stays in Studio › Settings › Site.
 */
const CMS_ROUTES: Array<[string, RegExp]> = [
  ["GET", /^drafts$/],
  ["POST", /^drafts$/],
  ["GET", /^drafts\/[^/]+$/],
  ["DELETE", /^drafts\/[^/]+$/],
  ["POST", /^drafts\/[^/]+\/rpc$/],
  ["POST", /^drafts\/[^/]+\/publish$/],
  ["GET", /^releases$/],
  ["POST", /^releases\/[^/]+\/rollback$/],
  ["GET", /^site-tokens$/],
];

export const cmsRouteAllowed = (method: string, path: string) => CMS_ROUTES.some(([m, re]) => m === method && re.test(path));

/** Largest request body forwarded to Studio's CMS (Studio's own RPC limit is 8 MiB). */
export const CMS_MAX_BODY = 8 * 1024 * 1024;

/**
 * One call of the editor to the hosted CMS (`/api/cms/:site/<path>`), as the person. `GET drafts/:name` and
 * `POST drafts/:name/rpc` are served here from the delivery bucket (src/cms/direct.ts); the rest is forwarded to
 * Studio and its answer returned as is (the drafts table, publish, rollback, releases and site tokens are Studio's).
 * Every call checks, uncached, that the site is in `org`; Studio checks the person's CMS permission on each call.
 * `path` is the part after the site, already URL-encoded per segment; `search` keeps the query (release cursors).
 */
export async function cmsCall(env: Env, org: string, site: string, auth: StudioAuth, method: string, path: string, search: string, body: string | null): Promise<Response> {
  if (!cmsRouteAllowed(method, path)) return Response.json({ error: "not allowed", code: "route_not_allowed" }, { status: 404 });
  if (isDirectRoute(method, path)) return directCmsCall(env, org, site, auth, method, path, body);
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
  const text = await res.text();
  // Keep the draft names → slugs this isolate knows in step (src/cms/direct.ts reads ahead with them).
  if (res.ok && method === "GET" && path === "drafts") rememberDrafts(site, ((parseJson(text) as { drafts?: CmsDraftRow[] } | null)?.drafts ?? []) as CmsDraftRow[]);
  if (res.ok && method === "POST" && path === "drafts") {
    const row = parseJson(text) as { name?: unknown; slug?: unknown } | null;
    if (typeof row?.name === "string" && typeof row.slug === "string") rememberDrafts(site, [{ name: row.name, slug: row.slug }]);
  }
  if (method === "DELETE" && /^drafts\/[^/]+$/.test(path)) {
    try {
      forgetDraft(site, decodeURIComponent(path.slice("drafts/".length)));
    } catch {}
  }
  return new Response(text, { status: res.status, headers: { "content-type": res.headers.get("content-type") ?? "application/json", "cache-control": "no-store" } });
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** One release of a v8 site, as Studio's `GET /api/cms/:site/releases` lists it. */
export interface Release {
  id: string;
  status: "current" | "listed" | "unreadable";
  meta?: { previous: string | null; author: string; via: string; message: string; publishedAt: string };
}

export async function releases(env: Env, site: string, auth: StudioAuth, cursor?: string | null) {
  const q = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
  return studioGet<{ live: string | null; revisions: Release[]; nextCursor: string | null }>(env, `/api/cms/${encodeURIComponent(site)}/releases${q}`, auth);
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
  /** The project's "Blocks v8 site" switch (true when the project is not known). Off: Studio refuses the schema push. */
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

// A few seconds per isolate: a permission removed in Studio stops working within ACCESS_TTL_MS.
const ACCESS_TTL_MS = 10_000;
const accessCache = new Map<string, { at: number; value: SiteAccess }>();

/** Drop the cached access of a site (after a settings change), so the next read sees it. */
function forgetAccess(org: string, site: string) {
  for (const key of accessCache.keys()) if (key.startsWith(`${org}/${site}/`)) accessCache.delete(key);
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
 * May this person open this v8 site? Asked to Studio's existing CMS route (`GET /api/cms/:site/drafts`): it admits
 * members of the site's org who hold CMS read (or, with x-studio-token, org owners and admins). No Studio change.
 */
export async function siteAccess(env: Env, org: string, site: string, auth: StudioAuth): Promise<SiteAccess> {
  const who = "bearer" in auth ? `b:${auth.bearer}` : `s:${auth.studioToken}`;
  const key = `${org}/${site}/${await sha256(who)}`;
  const hit = accessCache.get(key);
  if (hit && Date.now() - hit.at < ACCESS_TTL_MS) return hit.value;
  // No sharing of an in-flight check between requests: a Worker request cannot await I/O started by another request
  // ("Cannot perform I/O on behalf of a different request"), which turned concurrent cache misses into 502s.
  return readSiteAccess(env, org, site, auth, key);
}

async function readSiteAccess(env: Env, org: string, site: string, auth: StudioAuth, key: string): Promise<SiteAccess> {
  // The two reads in parallel: on a cache miss (each new isolate, every ACCESS_TTL_MS) they sat in front of every editor
  // call, a save included, one after the other.
  // The project gives the title; it also proves the site is in this org. Best effort: with x-studio-token a plain
  // member may not list projects, and then the site still opens without a title.
  const [, project] = await Promise.all([
    studioGet<unknown>(env, `/api/cms/${encodeURIComponent(site)}/drafts`, auth),
    projects(env, org, auth).then((all) => all.find((p) => p.site === site) ?? null, () => undefined),
  ]);
  if (project === null) throw new StudioError(404, "Site not found in this organization.");
  const value: SiteAccess = {
    org: { slug: org },
    site,
    project: project ? { id: project.id, title: project.title, assetStorageConfigId: project.assetStorageConfigId } : null,
    settings: project ? project.settings : null,
    blocksV8: project ? project.blocksV8 : true,
    role: null,
    canRead: true,
    canWrite: true,
    // Like Studio: the preview server, then the production address, then a host of the live release.
    previewUrl: cleanSiteUrl(project?.settings.previewServerUrl) || cleanSiteUrl(project?.settings.productionUrl) || (await previewUrl(env, site)),
    studioSettingsUrl: project ? `${studioOrigin(env)}/${encodeURIComponent(org)}/projects/${encodeURIComponent(project.id)}/settings` : null,
  };
  if (accessCache.size > 5_000) accessCache.clear();
  accessCache.set(key, { at: Date.now(), value });
  return value;
}

async function sha256(s: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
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
