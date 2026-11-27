// deco Studio is the identity provider and the source of truth for orgs, members, projects and site access.
// This Worker stores no org or member: every decision asks Studio (cached for a few seconds per isolate).
import * as z from "zod/mini";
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
      client_name: "deco Sites",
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
const authHeaders = (auth: StudioAuth): Record<string, string> => ({ authorization: `Bearer ${"bearer" in auth ? auth.bearer : auth.studioToken}` });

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

/** What this Worker knows about a person's access to a v8 site, from routes Studio already has. */
export interface SiteAccess {
  org: { slug: string };
  site: string;
  /** The project is not known without a Studio change; the site slug stands in for its title. */
  project: { id: string; title: string } | null;
  blocksV8: boolean;
  /** Not known without a Studio change. */
  role: string | null;
  canRead: boolean;
  /** Assumed equal to canRead; Studio still refuses a write the person may not make. */
  canWrite: boolean;
  previewUrl: string | null;
}

// A few seconds per isolate: a permission removed in Studio stops working within ACCESS_TTL_MS.
const ACCESS_TTL_MS = 10_000;
const accessCache = new Map<string, { at: number; value: SiteAccess }>();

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
  await studioGet<unknown>(env, `/api/cms/${encodeURIComponent(site)}/drafts`, auth);
  const value: SiteAccess = { org: { slug: org }, site, project: null, blocksV8: true, role: null, canRead: true, canWrite: true, previewUrl: await previewUrl(env, site) };
  if (accessCache.size > 5_000) accessCache.clear();
  accessCache.set(key, { at: Date.now(), value });
  return value;
}

async function sha256(s: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
