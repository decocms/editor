// deco Studio is the identity provider; this Worker decides every CMS request from Studio's app token alone, with no
// call to Studio per request (Gimenes, 2026-12-04/05). The token (Studio's apps/api/src/hosted/app-token.ts) is a JWT:
//
//   header  {"alg":"EdDSA","typ":"at+jwt","kid":"<Better Auth jwks row id>"}
//   payload {"iss":"<Studio origin>","aud":"deco:editor","sub":"<user id>","org":{"id","slug"},
//            "sites":{"<slug>":{"projectId","perms":[...],"settings"?}},"cred","iat","nbf","exp","jti"}
//
// It is checked here against Studio's public keys (Better Auth's JWKS, `/api/auth/jwks`: the `jwt` plugin's key pair
// signs app tokens; only OKP Ed25519 keys are imported, looked up by `kid`), with an allowlist of one
// algorithm (EdDSA), `typ` at+jwt, our audience, Studio's origin as issuer, and at most five minutes of life. Studio's
// own session JWT (`set-auth-jwt`) is signed by the same key but has no `typ` and Studio's URL as audience, so it never
// passes.
//
// How a request gets a token:
// - Standalone (cookie) and the `deco` CLI with its Studio OAuth token: `appTokenFor` exchanges the OAuth token at
//   `POST /api/_apps/editor/token` (one Studio call), and keeps the token per OAuth token, org and site, in this
//   isolate and in KV, until less than a minute is left.
// - The `deco` CLI may also send an app token directly (`Authorization: Bearer <app token>`).
// - Inside deco Studio, Studio's proxy sends it in `x-deco-app-token` on each call to `/mcp`.
import { studioOrigin, type Env } from "./env";

export const APP_TOKEN_HEADER = "x-deco-app-token";
export const APP_AUDIENCE = "deco:editor";
/** The apps whose tokens this Worker asks Studio for. An `analytics` token proves which analytics id is the site's. */
const AUDIENCES = { editor: APP_AUDIENCE, analytics: "deco:analytics" } as const;
type App = keyof typeof AUDIENCES;
const APP_TOKEN_TYPE = "at+jwt";

/** The editor's permissions (Studio's static catalog for the app `editor`). */
export const PERMS = {
  read: "editor:site.read",
  draft: "editor:draft.write",
  publish: "editor:site.publish",
  rollback: "editor:release.rollback",
  settings: "editor:settings.write",
} as const;
export type Perm = (typeof PERMS)[keyof typeof PERMS];

/** Site settings in the token: origins only, for the one-time import into the site's object. */
export interface SeedSettings {
  previewServerUrl: string | null;
  productionUrl: string | null;
  fastPreviewInPlace: boolean;
}

export interface SiteGrant {
  projectId: string | null;
  perms: ReadonlySet<string>;
  settings: SeedSettings | null;
  /** The site's id in Deco Analytics (`s123`), when Studio proved that it is the project's and signed it. */
  analyticsSiteId: string | null;
}

export interface AppClaims {
  sub: string;
  org: { id: string; slug: string };
  sites: ReadonlyMap<string, SiteGrant>;
  /** The Studio credential the token came from. */
  cred: "mcpOAuth" | "apiKey" | "session";
  exp: number;
  jti: string;
  /** Studio cut the site list (an org with more sites than a token names). */
  sitesTruncated: boolean;
}

/** A refusal: its status and code go to the caller as `{ error, code }`. */
export class AppTokenError extends Error {
  constructor(
    readonly status: 401 | 403 | 404 | 409 | 422 | 429 | 502 | 503,
    readonly code: string,
    message: string,
    /** Seconds to wait before asking again (a 429). */
    readonly retryAfter?: number,
  ) {
    super(message);
  }
  response(): Response {
    return Response.json({ error: this.message, code: this.code }, { status: this.status, headers: { "cache-control": "no-store", ...(this.retryAfter ? { "retry-after": String(this.retryAfter) } : {}) } });
  }
}

const unauthenticated = (why: string) => new AppTokenError(401, "unauthenticated", `Invalid deco Editor token: ${why}.`);

/** Org slugs and site slugs: lowercase only, as Studio stores them (a DO name and an R2 prefix are case-sensitive). */
export const ORG_SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const SITE_SLUG = /^[a-z0-9][a-z0-9-]{0,59}$/;

/** Seconds of clock difference with Studio that are tolerated. */
const SKEW = 30;
/** The longest life of a token Studio issues. */
const MAX_LIFE = 5 * 60;

function b64urlBytes(s: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error("not base64url");
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  return Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad), (c) => c.charCodeAt(0));
}

function b64urlJson(s: string): unknown {
  return JSON.parse(new TextDecoder().decode(b64urlBytes(s)));
}

/** The token's protected header, unverified; null when it is not a JWT. */
export function peekHeader(token: string): Record<string, unknown> | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const h = b64urlJson(parts[0]!);
    return h && typeof h === "object" && !Array.isArray(h) ? (h as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Does this bearer value look like an app token (a JWT whose header says at+jwt)? Not a verification. */
export const looksLikeAppToken = (token: string) => peekHeader(token)?.typ === APP_TOKEN_TYPE;

// Studio's public keys, per kid, kept JWKS_TTL_MS; after that a known key is still served while a refresh runs in the
// background. An unknown kid refetches the set, at most once per MIN_REFETCH_MS per isolate (the attempt time is set
// before the fetch, so a failing Studio is not hammered). Concurrent refetches share one fetch (single flight): it
// resolves to plain data, and a waiter gives up after FETCH_TIMEOUT_MS (Workers may cancel the request that started it).
// With no key at all (a cold isolate) and Studio unreachable, the answer is 503, not 401.
const jwks = { keys: new Map<string, CryptoKey>(), fetchedAt: 0, attemptedAt: 0, inflight: null as Promise<boolean> | null };
const JWKS_TTL_MS = 10 * 60_000;
const MIN_REFETCH_MS = 30_000;
const FETCH_TIMEOUT_MS = 5_000;

/** For tests: forget the keys. */
export function resetJwksCache() {
  jwks.keys = new Map();
  jwks.fetchedAt = 0;
  jwks.attemptedAt = 0;
  jwks.inflight = null;
}

async function loadJwks(env: Pick<Env, "STUDIO_ORIGIN">, f: typeof fetch): Promise<boolean> {
  const res = await f(`${studioOrigin(env)}/api/auth/jwks`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) }).catch(() => null);
  if (!res?.ok) {
    await res?.body?.cancel().catch(() => {});
    return false;
  }
  const body = (await res.json().catch(() => null)) as { keys?: unknown } | null;
  if (!Array.isArray(body?.keys)) return false;
  const next = new Map<string, CryptoKey>();
  for (const k of body.keys) {
    const jwk = k as Record<string, unknown>;
    if (jwk?.kty !== "OKP" || jwk.crv !== "Ed25519" || typeof jwk.x !== "string" || typeof jwk.kid !== "string") continue;
    if (jwk.alg !== undefined && jwk.alg !== "EdDSA") continue;
    try {
      next.set(jwk.kid, await crypto.subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519", x: jwk.x }, { name: "Ed25519" }, false, ["verify"]));
    } catch {
      // A key this runtime cannot read is left out.
    }
  }
  jwks.keys = next;
  jwks.fetchedAt = Date.now();
  return true;
}

function refreshJwks(env: Pick<Env, "STUDIO_ORIGIN">, f: typeof fetch): Promise<boolean> {
  if (jwks.inflight) return jwks.inflight;
  jwks.attemptedAt = Date.now();
  const p: Promise<boolean> = loadJwks(env, f)
    .catch(() => false)
    .finally(() => {
      if (jwks.inflight === p) jwks.inflight = null;
    });
  jwks.inflight = p;
  return p;
}

const within = <T>(p: Promise<T>, ms: number): Promise<T | undefined> => Promise.race([p, new Promise<undefined>((r) => setTimeout(r, ms))]);

async function keyFor(env: Pick<Env, "STUDIO_ORIGIN">, kid: string, f: typeof fetch): Promise<CryptoKey | null> {
  const now = Date.now();
  const hit = jwks.keys.get(kid);
  if (hit) {
    if (now - jwks.fetchedAt >= JWKS_TTL_MS && !jwks.inflight && now - jwks.attemptedAt >= MIN_REFETCH_MS) void refreshJwks(env, f);
    return hit;
  }
  if (jwks.inflight || now - jwks.attemptedAt >= MIN_REFETCH_MS) await within(refreshJwks(env, f), FETCH_TIMEOUT_MS + 1_000);
  const key = jwks.keys.get(kid);
  if (key) return key;
  if (jwks.fetchedAt === 0) throw new AppTokenError(503, "keys_unavailable", "deco Studio's token keys could not be read; try again shortly.");
  return null;
}

const isStr = (v: unknown): v is string => typeof v === "string" && v.length > 0;
/** The collector's alphabet of site ids. */
export const ANALYTICS_SITE_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);

function originOrNull(v: unknown): string | null {
  if (typeof v !== "string") return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null;
  } catch {
    return null;
  }
}

function parseSites(raw: unknown): Map<string, SiteGrant> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw unauthenticated("no sites");
  const out = new Map<string, SiteGrant>();
  for (const [slug, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!SITE_SLUG.test(slug)) continue;
    const site = v as { projectId?: unknown; perms?: unknown; settings?: unknown; analyticsSiteId?: unknown } | null;
    if (!site || typeof site !== "object" || !Array.isArray(site.perms)) continue;
    const s = site.settings as Record<string, unknown> | null | undefined;
    out.set(slug, {
      projectId: isStr(site.projectId) ? site.projectId : null,
      perms: new Set(site.perms.filter(isStr)),
      settings:
        s && typeof s === "object"
          ? { previewServerUrl: originOrNull(s.previewServerUrl), productionUrl: originOrNull(s.productionUrl), fastPreviewInPlace: s.fastPreviewInPlace === true }
          : null,
      analyticsSiteId: isStr(site.analyticsSiteId) && ANALYTICS_SITE_ID.test(site.analyticsSiteId) ? site.analyticsSiteId : null,
    });
  }
  return out;
}

/** Verify an app token locally. Throws AppTokenError(401) for any token that is not a valid, live token for us. */
export async function verifyAppToken(env: Pick<Env, "STUDIO_ORIGIN">, token: string, opts: { now?: number; fetch?: typeof fetch; app?: App } = {}): Promise<AppClaims> {
  const parts = token.split(".");
  if (parts.length !== 3) throw unauthenticated("not a JWT");
  const header = peekHeader(token);
  if (!header) throw unauthenticated("bad header");
  if (header.alg !== "EdDSA") throw unauthenticated("algorithm not allowed");
  if (header.typ !== APP_TOKEN_TYPE) throw unauthenticated("not an app token");
  if (header.crit !== undefined) throw unauthenticated("unsupported header");
  if (!isStr(header.kid)) throw unauthenticated("no key id");
  const key = await keyFor(env, header.kid, opts.fetch ?? fetch);
  if (!key) throw unauthenticated("unknown key");
  let sig: Uint8Array<ArrayBuffer>;
  try {
    sig = b64urlBytes(parts[2]!);
  } catch {
    throw unauthenticated("bad signature");
  }
  const ok = await crypto.subtle.verify({ name: "Ed25519" }, key, sig, new TextEncoder().encode(`${parts[0]}.${parts[1]}`)).catch(() => false);
  if (!ok) throw unauthenticated("bad signature");
  let p: Record<string, unknown>;
  try {
    p = b64urlJson(parts[1]!) as Record<string, unknown>;
  } catch {
    throw unauthenticated("bad payload");
  }
  if (!p || typeof p !== "object") throw unauthenticated("bad payload");
  const now = Math.floor((opts.now ?? Date.now()) / 1000);
  if (p.iss !== studioOrigin(env)) throw unauthenticated("wrong issuer");
  const aud = p.aud;
  const expected = AUDIENCES[opts.app ?? "editor"];
  if (!(aud === expected || (Array.isArray(aud) && aud.length === 1 && aud[0] === expected))) throw unauthenticated("wrong audience");
  if (!isInt(p.exp) || !isInt(p.iat)) throw unauthenticated("no lifetime");
  if (p.exp <= now - SKEW) throw unauthenticated("expired");
  if (p.iat > now + SKEW) throw unauthenticated("issued in the future");
  if (p.nbf !== undefined && (!isInt(p.nbf) || p.nbf > now + SKEW)) throw unauthenticated("not valid yet");
  if (p.exp - p.iat > MAX_LIFE) throw unauthenticated("lifetime too long");
  if (!isStr(p.sub) || !isStr(p.jti)) throw unauthenticated("no subject");
  const org = p.org as { id?: unknown; slug?: unknown } | null;
  if (!org || !isStr(org.id) || !isStr(org.slug) || !ORG_SLUG.test(org.slug)) throw unauthenticated("no organization");
  const cred = p.cred === "mcpOAuth" || p.cred === "apiKey" || p.cred === "session" ? p.cred : null;
  if (!cred) throw unauthenticated("no credential kind");
  return { sub: p.sub, org: { id: org.id, slug: org.slug }, sites: parseSites(p.sites), cred, exp: p.exp, jti: p.jti, sitesTruncated: p.sitesTruncated === true };
}

/**
 * The site's grant in a verified token for the URL's org and site, or a refusal. The org must be the token's (by slug;
 * the object checks its id); a site the token does not name is 404, as Studio answers it.
 */
export function siteGrant(claims: AppClaims, org: string, site: string): SiteGrant {
  if (!ORG_SLUG.test(org) || !SITE_SLUG.test(site)) throw new AppTokenError(404, "site_not_found", "Site not found in this organization.");
  if (claims.org.slug !== org) throw new AppTokenError(404, "site_not_found", "Site not found in this organization.");
  const grant = claims.sites.get(site);
  if (!grant && claims.sitesTruncated) {
    throw new AppTokenError(422, "too_many_sites", "This organization has more sites than deco Studio names in one token; open this site from the deco Editor (editor.decocms.com) instead.");
  }
  if (!grant || !grant.perms.has(PERMS.read)) throw new AppTokenError(404, "site_not_found", "Site not found in this organization.");
  return grant;
}

export function requirePerm(grant: SiteGrant, perm: Perm): void {
  if (!grant.perms.has(perm)) throw new AppTokenError(403, "forbidden", `You do not have ${perm} on this site.`);
}

// --- Exchange: a Studio OAuth token for an app token (standalone sessions, MCP grants, the CLI) ---

const REFRESH_BEFORE_S = 60;
type Exchanged = { token: string; exp: number };
const exchanged = new Map<string, Exchanged>();

export async function sha256hex(s: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** For tests: forget the exchanged tokens of this isolate. */
export function resetExchangeCache() {
  exchanged.clear();
}

async function askStudio(env: Pick<Env, "STUDIO_ORIGIN">, app: App, studioBearer: string, org: string, site: string, now: number, f: typeof fetch): Promise<Exchanged> {
  const res = await f(`${studioOrigin(env)}/api/_apps/${app}/token`, {
    method: "POST",
    headers: { authorization: `Bearer ${studioBearer}`, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ org, site }),
  }).catch(() => null);
  if (!res) throw new AppTokenError(502, "studio_unreachable", "deco Studio did not answer.");
  const body = (await res.json().catch(() => null)) as { token?: unknown; expiresAt?: unknown; error?: unknown; code?: unknown } | null;
  if (!res.ok || typeof body?.token !== "string") {
    const said = typeof body?.code === "string" ? body.code : null;
    if (res.status === 429) {
      const wait = Number(res.headers.get("retry-after"));
      throw new AppTokenError(429, said ?? "rate_limited", "deco Studio got too many requests from you. Try again in a minute.", Number.isInteger(wait) && wait > 0 ? Math.min(wait, 3600) : 60);
    }
    const status = res.status === 401 || res.status === 403 || res.status === 404 || res.status === 409 || res.status === 422 || res.status === 503 ? res.status : 502;
    // Only the caller of the `analytics` app tells Studio's kinds of 404 apart (`provenAnalyticsSiteId`).
    const code = status === 404 && app === "editor" ? "site_not_found" : (said ?? "studio_token");
    throw new AppTokenError(status, code, status === 404 ? "Site not found in this organization." : typeof body?.error === "string" ? body.error : `deco Studio answered HTTP ${res.status}.`);
  }
  const exp = Math.floor(Date.parse(String(body.expiresAt)) / 1000);
  return { token: body.token, exp: Number.isFinite(exp) ? exp : now + 60 };
}

/**
 * An app token for the person behind `studioBearer` (a Studio OAuth access token), for one site of `org`. Kept per
 * token, org and site (isolate, then KV under the SHA-256 of the OAuth token) until less than a minute is left; then
 * one call to Studio. Studio's refusals keep their status (401, 403, 404, 409, 422, 429, 503).
 */
export async function exchangeAppToken(
  env: Pick<Env, "STUDIO_ORIGIN" | "OAUTH_KV">,
  studioBearer: string,
  org: string,
  site: string,
  opts: { now?: number; fetch?: typeof fetch; app?: App } = {},
): Promise<string> {
  const app = opts.app ?? "editor";
  const now = Math.floor((opts.now ?? Date.now()) / 1000);
  const key = `app-token:${app === "editor" ? "" : `${app}:`}${await sha256hex(studioBearer)}:${org}:${site}`;
  const hit = exchanged.get(key);
  if (hit && hit.exp - now > REFRESH_BEFORE_S) return hit.token;
  const stored = await env.OAUTH_KV.get<{ token: string; exp: number }>(key, "json").catch(() => null);
  if (stored && typeof stored.token === "string" && typeof stored.exp === "number" && stored.exp - now > REFRESH_BEFORE_S) {
    exchanged.set(key, stored);
    return stored.token;
  }
  // Calls that miss together each ask Studio: a Worker's request cannot wait for the I/O of another one (#62).
  const entry = await askStudio(env, app, studioBearer, org, site, now, opts.fetch ?? fetch);
  if (exchanged.size > 5_000) exchanged.clear();
  exchanged.set(key, entry);
  // KV keeps it for the other isolates; KV needs at least 60 s of life.
  if (entry.exp - now > REFRESH_BEFORE_S + 60) {
    await env.OAUTH_KV.put(key, JSON.stringify(entry), { expiration: entry.exp }).catch(() => {});
  }
  return entry.token;
}

/**
 * The credential of a CMS-type request, before verification:
 * - `appToken`: an app token as sent (Studio's proxy, or the CLI directly);
 * - `studioBearer`: a Studio OAuth access token (a session, an MCP grant, the CLI), exchanged per site.
 */
export type AppCredential = { appToken: string } | { studioBearer: string };

export interface AppAccess {
  claims: AppClaims;
  grant: SiteGrant;
}

/** Verify (and first get, when needed) the app token of `cred` for this org and site. Throws AppTokenError. */
export async function appAccess(
  env: Pick<Env, "STUDIO_ORIGIN" | "OAUTH_KV">,
  cred: AppCredential,
  org: string,
  site: string,
  opts: { now?: number; fetch?: typeof fetch } = {},
): Promise<AppAccess> {
  if (!ORG_SLUG.test(org) || !SITE_SLUG.test(site)) throw new AppTokenError(404, "site_not_found", "Site not found in this organization.");
  const token = "appToken" in cred ? cred.appToken : await exchangeAppToken(env, cred.studioBearer, org, site, opts);
  const claims = await verifyAppToken(env, token, opts);
  return { claims, grant: siteGrant(claims, org, site) };
}

/**
 * Why no id is proven. The `deco` CLI reads these codes: do not rename them.
 * - `unproven`: Studio cannot say which analytics id is the project's;
 * - `no_permission`: the credential may not ask (an API key without the `analytics` permissions, or no access to the
 *   other site that the project names);
 * - `app_token`: the call carries only the editor's token, which has no id (inside deco Studio, or sent to the CLI's API);
 * - `unknown_app`: this Studio has no `analytics` app.
 */
export type NotProven = "unproven" | "no_permission" | "app_token" | "unknown_app";

/**
 * What Studio signed as the site's id in Deco Analytics, or why nobody proved it: `id` can be queried; `slug` cannot, until
 * Deco Analytics says which id it stands for (src/analytics-slug.ts), to who holds this `token`. Never from the request or from the project's editable
 * fields: a wrong id shows another customer's data. The proof is Studio's signature on `analyticsSiteId`, in the
 * editor's token when it has the claim, else in a token of Studio's `analytics` app for this person, org and site.
 * That exchange needs the person's OAuth token, so a call that carries only the editor's token (inside deco Studio)
 * depends on the claim.
 *
 * Studio signs the slug itself. A claim that differs from the slug is from before, when Studio looked the id up, and is
 * the id (the rule of decocms/analytics shared/slugs.ts). Throws AppTokenError 429, 502 or 503 when Studio could not say.
 */
export async function provenAnalyticsSiteId(
  env: Pick<Env, "STUDIO_ORIGIN" | "OAUTH_KV">,
  cred: AppCredential,
  access: AppAccess,
  org: string,
  site: string,
  opts: { now?: number; fetch?: typeof fetch } = {},
): Promise<{ id: string } | { slug: string; token: string } | { why: NotProven }> {
  const own = access.grant.analyticsSiteId;
  if (own && own !== site) return { id: own };
  // The slug in the editor's own token is not enough: Deco Analytics takes only a token of the `analytics` app.
  if ("appToken" in cred) return { why: "app_token" };
  let claims: AppClaims;
  let token: string;
  try {
    token = await exchangeAppToken(env, cred.studioBearer, org, site, { ...opts, app: "analytics" });
    claims = await verifyAppToken(env, token, { ...opts, app: "analytics" });
  } catch (e) {
    if (!(e instanceof AppTokenError) || e.status >= 500 || e.status === 429) throw e;
    if (e.status === 404) return { why: e.code === "site_not_found" || e.code === "org_not_found" ? "no_permission" : "unknown_app" };
    return { why: e.status === 403 ? "no_permission" : "unproven" };
  }
  const grant = claims.sites.get(site);
  // The same person, organization and project as the token that opened the site.
  if (!grant?.analyticsSiteId || claims.sub !== access.claims.sub || claims.org.id !== access.claims.org.id || claims.org.slug !== org || grant.projectId !== access.grant.projectId) return { why: "unproven" };
  return grant.analyticsSiteId === site ? { slug: site, token } : { id: grant.analyticsSiteId };
}
