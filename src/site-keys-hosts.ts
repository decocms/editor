// The "Site data" screen (Settings): the site's two keys, and the hosts that may send its browser data.
//
// Studio is the vault: it signs the keys and, for each action on the hosts, a permission in the person's name (at most
// 5 minutes, one site). This Worker asks for that permission, uses it at once at Deco Analytics' admin API and forgets
// it: it is not cached, logged or sent to the browser. It says which analytics site is the project's
// (`analyticsSiteId`, proven by Studio); nothing here guesses that id.
//
// The private key is in one answer of Studio. `createKeyPair` hands it to the caller and to nothing else: only the
// standalone app's route calls it (src/api.ts), never an MCP tool, and no answer or error of Studio is logged here.
import { dataHostOf, isSharedDomain } from "./data-hosts";
import { studioOrigin, type Env } from "./env";
import { authHeaders, type StudioAuth } from "./studio";

type SiteDataEnv = Pick<Env, "STUDIO_ORIGIN" | "ANALYTICS_ADMIN_ORIGIN">;

/** An answer for the screen: `status`, and a body that on a refusal is `{ code, error }`. The screen words it by `code`. */
export interface DataAnswer {
  status: number;
  body: Record<string, unknown>;
}

const TIMEOUT_MS = 15_000;
const refuse = (status: number, code: string, error: string): DataAnswer => ({ status, body: { code, error } });
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export const analyticsAdminOrigin = (env: Pick<Env, "ANALYTICS_ADMIN_ORIGIN">) => (env.ANALYTICS_ADMIN_ORIGIN || "https://deco-analytics-admin.deco-cx.workers.dev").replace(/\/+$/, "");

/** A JSON request: its status and body, or null when there was no answer. */
async function request(url: string, init: RequestInit): Promise<{ status: number; body: unknown } | null> {
  try {
    // Not "error": Workers refuse that value, so no request would go out. A redirect is no answer from who we asked.
    const res = await fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (res.status >= 300 && res.status < 400) return null;
    return { status: res.status, body: await res.json().catch(() => null) };
  } catch {
    return null;
  }
}

/** Studio's refusal, by its code. A Studio that does not have the route yet answers 404 with no code of ours. */
function studioRefusal(r: { status: number; body: unknown }): DataAnswer {
  const code = isRecord(r.body) && typeof r.body.code === "string" && /^[a-z_]{1,60}$/.test(r.body.code) ? r.body.code : null;
  if (r.status === 401) return refuse(401, "unauthenticated", "Sign in again.");
  if (r.status === 404 && (code === null || code === "not_found")) return refuse(503, "key_pairs_disabled", "deco Studio does not have this yet.");
  if (r.status === 429) return refuse(429, "rate_limited", "Too many requests; try again in a minute.");
  const status = [403, 404, 409, 422, 503].includes(r.status) ? r.status : 502;
  return refuse(status, code ?? (status === 403 ? "forbidden" : "studio_failed"), `deco Studio refused (${code ?? `HTTP ${r.status}`}).`);
}

/** The payload of a JWT that came straight from Studio, not verified here; null when it is not one. */
function payloadOf(token: unknown): Record<string, unknown> | null {
  if (typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const bytes = Uint8Array.from(atob(parts[1]!.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
    const v: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return isRecord(v) ? v : null;
  } catch {
    return null;
  }
}

/** Creates the site's two keys. The private one is in this answer only: never log, store or pass it on elsewhere. */
export async function createKeyPair(env: SiteDataEnv, site: string, auth: StudioAuth): Promise<DataAnswer> {
  const r = await request(`${studioOrigin(env)}/api/cms/${encodeURIComponent(site)}/key-pairs`, { method: "POST", headers: { ...authHeaders(auth), accept: "application/json" } });
  if (!r) return refuse(502, "keys_unknown", "deco Studio did not answer; the keys may exist.");
  if (r.status !== 200) return studioRefusal(r);
  const b = isRecord(r.body) ? r.body : {};
  const [priv, pub] = [payloadOf(b.privateKey), payloadOf(b.publicKey)];
  // The page shows one as a secret and the other as public: never the wrong way round.
  if (!priv || priv.site !== site || !pub || pub.use !== "analytics" || "site" in pub) return refuse(502, "keys_unknown", "deco Studio's answer was not two keys.");
  return { status: 200, body: { privateKey: b.privateKey, publicKey: b.publicKey } };
}

interface Permission {
  token: string;
  siteId: string;
  canWrite: boolean;
}

/** Studio's permission for one action on this site's hosts. */
async function permission(env: SiteDataEnv, org: string, site: string, auth: StudioAuth): Promise<Permission | DataAnswer> {
  const r = await request(`${studioOrigin(env)}/api/_apps/analytics/token`, {
    method: "POST",
    headers: { ...authHeaders(auth), "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ org, site }),
  });
  if (!r) return refuse(502, "studio_unreachable", "deco Studio did not answer.");
  if (r.status !== 200) return studioRefusal(r);
  const token = isRecord(r.body) ? r.body.token : null;
  const sites = payloadOf(token)?.sites;
  const grant = isRecord(sites) && Object.hasOwn(sites, site) ? sites[site] : null;
  if (typeof token !== "string" || !isRecord(grant) || typeof grant.analyticsSiteId !== "string" || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(grant.analyticsSiteId)) {
    return refuse(502, "studio_failed", "deco Studio's permission names no analytics site.");
  }
  return { token, siteId: grant.analyticsSiteId, canWrite: Array.isArray(grant.perms) && grant.perms.includes("analytics:settings.write") };
}

/** One call to Deco Analytics' admin API with the permission. */
const admin = (env: SiteDataEnv, p: Permission, path = "", body?: unknown) =>
  request(`${analyticsAdminOrigin(env)}/origins/${p.siteId}${path}`, {
    method: body === undefined ? "GET" : "PUT",
    headers: { authorization: `Bearer ${p.token}`, accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

function adminRefusal(r: { status: number; body: unknown } | null, saving = true): DataAnswer {
  if (!r) return refuse(502, "analytics_unreachable", "Deco Analytics did not answer.");
  const code = isRecord(r.body) ? r.body.code : null;
  // Deco Analytics' map from slugs to its older ids: not ready for any site, or in doubt about this one.
  if (r.status === 503 && code === "slug_map_not_loaded") return refuse(503, "key_pairs_disabled", "Deco Analytics does not have this yet.");
  if (r.status === 409 && code === "slug_in_doubt") return refuse(409, "analytics_site_unproven", "Deco Analytics cannot say which data is this site's. Ask deco support.");
  if (r.status === 401 || r.status === 403) return refuse(502, "analytics_refused", "Deco Analytics did not accept deco Studio's permission.");
  if (r.status === 400) return refuse(400, "bad_hosts", "Deco Analytics did not accept a host of the list.");
  if (r.status === 503 && !saving) return refuse(503, "analytics_unreachable", "Deco Analytics could not read the list. Try again.");
  if (r.status === 503) return refuse(503, "not_saved", "Deco Analytics did not save the list.");
  return refuse(502, "analytics_failed", `Deco Analytics answered HTTP ${r.status}.`);
}

/** The list in force. `enforce` null: nobody chose yet, so a signed key refuses the other hosts and a `dq_` key marks them. */
function policyOf(body: unknown) {
  if (!isRecord(body) || !Array.isArray(body.hosts)) return null;
  return {
    source: body.source === "saved" || body.source === "registration" ? body.source : "none",
    hosts: body.hosts.filter((h): h is string => typeof h === "string"),
    enforce: typeof body.enforce === "boolean" ? body.enforce : null,
    updatedAt: typeof body.updated_at === "string" ? body.updated_at : null,
  };
}

/** The refused hosts of the last days. Their own failure never hides the list: the table may not exist yet (503). */
function refusedOf(r: { status: number; body: unknown } | null) {
  if (r?.status === 503) return { state: "unavailable" };
  if (r?.status !== 200 || !isRecord(r.body) || !Array.isArray(r.body.hosts)) return { state: "error" };
  const hosts = r.body.hosts.filter(isRecord).flatMap((h) => (typeof h.host === "string" ? [{ host: h.host, events: Number(h.events) || 0, lastHour: typeof h.last_hour === "string" ? h.last_hour : null }] : []));
  return { state: "ok", days: Number(r.body.days) || 7, hosts };
}

/** The allowed hosts and the hosts refused lately, with one permission. */
export async function readDataHosts(env: SiteDataEnv, org: string, site: string, auth: StudioAuth): Promise<DataAnswer> {
  const p = await permission(env, org, site, auth);
  if ("status" in p) return p;
  const [list, refused] = await Promise.all([admin(env, p), admin(env, p, "/refused")]);
  const policy = list?.status === 200 ? policyOf(list.body) : null;
  if (!policy) return adminRefusal(list, false);
  return { status: 200, body: { canWrite: p.canWrite, ...policy, refused: refusedOf(refused) } };
}

/**
 * Replaces the list. The API keeps the last write, so a list changed since the caller read it (`seen`, its `updatedAt`)
 * is refused: a host that a colleague just allowed must not disappear. An older answer than `seen` is a slow copy of
 * the storage and does not count as a change.
 */
export async function saveDataHosts(env: SiteDataEnv, org: string, site: string, auth: StudioAuth, input: unknown): Promise<DataAnswer> {
  const i = isRecord(input) ? input : {};
  if (!Array.isArray(i.hosts) || !i.hosts.every((h) => typeof h === "string") || typeof i.enforce !== "boolean" || !(i.seen === null || typeof i.seen === "string")) {
    return refuse(400, "bad_request", "Send hosts (a list of host names), enforce (true or false) and seen (the updatedAt you read, or null).");
  }
  const p = await permission(env, org, site, auth);
  if ("status" in p) return p;
  if (!p.canWrite) return refuse(403, "forbidden", "Only owners and admins change the allowed hosts.");
  const now = await admin(env, p);
  const current = now?.status === 200 ? policyOf(now.body) : null;
  if (!current) return adminRefusal(now);
  if (current.updatedAt && (i.seen === null || current.updatedAt > i.seen)) return refuse(409, "hosts_changed", "Somebody else changed the list. Read it again.");
  // Only what the change adds: a list with an older entry of this kind can still be changed.
  const bad = i.hosts.find((h) => {
    if (current.hosts.includes(h)) return false;
    const host = dataHostOf(h);
    return !host || isSharedDomain(host);
  });
  if (bad !== undefined) return refuse(400, "bad_hosts", `${JSON.stringify(bad.slice(0, 253))} is not a host of one site. Send names like www.example.com: no IP address, and no domain that many sites share (workers.dev, com.br).`);
  const saved = await admin(env, p, "", { hosts: i.hosts, enforce: i.enforce });
  const policy = saved?.status === 200 ? policyOf(saved.body) : null;
  if (!policy) return adminRefusal(saved);
  return { status: 200, body: { canWrite: true, ...policy } };
}
