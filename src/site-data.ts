/**
 * The one read layer of a site's data: the Monitoring screens (`GET /api/:org/:site/monitor/*`), the org home's cards, the
 * `deco` CLI (`GET /api/cli/v1/:org/:site/data/*`) and the MCP tool `monitor_call` read through `readSiteData`, and
 * nothing else reads the databases.
 *
 * Every read, whatever its source:
 *   - access: the person's app token must open this org and site (`appAccess`), before anything else;
 *   - limits: known parameters only, at most MAX_PARAM characters each; the queries have closed windows and LIMITs;
 *   - cache: a good answer of a database is kept for TTL_MS in this isolate, per organization, site, analytics id,
 *     path and query, and served only after the access check. Answers of Studio are not kept: Studio decides per person.
 *     `fresh=1` (the refresh button) reads again, and keeps the new answer, unless the kept one is under FRESH_FLOOR_MS old.
 *
 * Sources:
 *   - `site/*`: the server telemetry warehouse (src/monitor-*.ts through `monitorCall`), scoped by the site's slug;
 *   - `visitors`: Deco Analytics (src/site-analytics.ts), scoped by the site's proven analytics id. When it cannot be read
 *     it answers `{ available: false, reason }` and asks no other source;
 *   - `audience`, `analytics/status` and the vitals of `analytics/data` (what the Traffic tab reads): Deco Analytics when it
 *     is ready for the site (`analyticsOf`), else the source each had before (`monitorCall`). The choice is made before the
 *     read: a read of Deco Analytics that fails is an error, and is never asked again somewhere else. When the choice
 *     itself fails, the site keeps the source it has: most sites are not in Deco Analytics.
 *     `source` tells them apart: `deco-analytics` is Deco Analytics; `customer-lake` and `onedollar` are the older ones.
 */
import { resolveAnalyticsSlug, type NotResolved } from "./analytics-slug";
import { appAccess, AppTokenError, provenAnalyticsSiteId, sha256hex, type AppAccess, type AppCredential, type NotProven } from "./app-token";
import type { Env } from "./env";
import { analyticsSiteOf, AUDIENCE_REPORTS, AUDIENCE_ROUTE } from "./monitor-audience";
import { ERROR_KINDS_ROUTE, PAGES_ROUTE, ROUTE_EVENTS_ROUTE } from "./monitor-pages";
import { collectorConfigured, PATHS_ROUTE } from "./monitor-paths";
import { RUNTIME_ROUTE } from "./monitor-runtime";
import { SITE_DATA_ROUTE, SITE_EVENTS_ROUTE } from "./monitor-site";
import { analyticsConfigured, AnalyticsError, hasAnalytics, visitorsData, visitorsQuery } from "./site-analytics";
import { monitorCall, projects, StudioError, type StudioAuth } from "./studio";

export const VISITORS_ROUTE = "visitors";
/** What `readSiteData` answers. */
export const SITE_DATA_PATHS = [SITE_DATA_ROUTE, SITE_EVENTS_ROUTE, PAGES_ROUTE, PATHS_ROUTE, ERROR_KINDS_ROUTE, ROUTE_EVENTS_ROUTE, RUNTIME_ROUTE, VISITORS_ROUTE, AUDIENCE_ROUTE, "analytics/status", "analytics/data"];

const PARAMS = new Set(["view", "range", "kinds", "levels", "services", "q", "cursor", "source", "route", "page", "device"]);
const MAX_PARAM = 512;

/** Who reads: the CMS credential, and the one for Studio's own routes when the caller has it (a Bearer call does not). */
export interface SiteDataCaller {
  cred: AppCredential;
  studio?: StudioAuth | null;
}
type Opts = { now?: number; fetch?: typeof fetch };

// --- Cache -----------------------------------------------------------------------------------------------------------

/** Under the screens' refresh of one minute, so each refresh reads new numbers. */
const TTL_MS = 55_000;
/** The youngest answer that `fresh=1` replaces: repeated refreshes cost one read per this time. */
const FRESH_FLOOR_MS = 10_000;
/** A site that has data in Deco Analytics keeps it, so an outage there is shown as one and not as another source. */
const READY_TTL_MS = 6 * 3600_000;
/** A slug's warehouse id. Deco Analytics allows five minutes, and only for a good answer: an operator can correct the map. */
const RESOLVED_TTL_MS = 5 * 60_000;
const MAX_ENTRIES = 200;
const MAX_ENTRY_CHARS = 200_000;

function ttlCache<T>() {
  const m = new Map<string, { at: number; until: number; value: T }>();
  return {
    get(key: string, now: number, maxAge = Infinity): T | undefined {
      const hit = m.get(key);
      return hit && hit.until > now && now - hit.at < maxAge ? hit.value : undefined;
    },
    set(key: string, value: T, now: number, ttl = TTL_MS) {
      m.delete(key);
      m.set(key, { at: now, until: now + ttl, value });
      if (m.size > MAX_ENTRIES) m.delete(m.keys().next().value!);
    },
    clear: () => m.clear(),
  };
}
const answers = ttlCache<string>();
const proofs = ttlCache<Proof>();
const resolved = ttlCache<string>();
const seen = ttlCache<boolean>();

/** For tests. */
export function resetSiteDataCache() {
  answers.clear();
  proofs.clear();
  resolved.clear();
  seen.clear();
}

const headers = { "cache-control": "no-store" };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers });

/** A database's answer, from the cache or read now. Only a 200 is kept. */
async function cached(key: string, now: number, fresh: boolean, read: () => Promise<Response>): Promise<Response> {
  const hit = answers.get(key, now, fresh ? FRESH_FLOOR_MS : undefined);
  if (hit !== undefined) return new Response(hit, { headers: { ...headers, "content-type": "application/json" } });
  const res = await read();
  if (res.status !== 200) return res;
  const text = await res.text();
  if (text.length <= MAX_ENTRY_CHARS) answers.set(key, text, now);
  return new Response(text, { headers: { ...headers, "content-type": "application/json" } });
}

// --- The site's analytics id -------------------------------------------------------------------------------------------

type Off = "not_configured" | "not_connected" | "not_available";
/** Why there is no analytics id. `in_doubt`: Deco Analytics cannot say which data is the site's. */
type NotConnected = NotProven | "in_doubt";
/** What a caller can do about each one, for agents (`monitor_call`). docs/architecture.md and the `deco` CLI say the same. */
export const NOT_CONNECTED_ADVICE: Record<NotConnected, string> = {
  unproven: "ask deco support",
  in_doubt: "ask deco support",
  no_permission: "the person or API key needs the analytics permissions on the site, and on the other site if the project reads another site's analytics",
  app_token: "an editor app token cannot read this, use a deco Studio login or API key",
  unknown_app: "this deco Studio has no analytics app, nothing to do and no use trying again",
};
/**
 * `detail`: why it is `not_connected`, or `not_enabled`: deco
 * has not turned slugs on in Studio or in Deco Analytics. `busy`: Studio's 429, for a caller that can wait.
 */
type NoAnalytics = { off: Off; detail?: NotConnected | "not_enabled"; busy?: AppTokenError };
type Analytics = { id: string } | NoAnalytics;
/** What Studio says of the site: its id, or its slug with the token that may ask Deco Analytics for the id. */
type Proof = Analytics | { slug: string; token: string };

const NOT_ENABLED: NoAnalytics = { off: "not_configured", detail: "not_enabled" };
const UNRESOLVED: Record<NotResolved, NoAnalytics> = {
  not_loaded: NOT_ENABLED,
  in_doubt: { off: "not_connected", detail: "in_doubt" },
  no_permission: { off: "not_connected", detail: "no_permission" },
  no_answer: { off: "not_available" },
};

/**
 * The analytics id that the person may read as this site's, or why there is none: `not_configured` (not set up in this
 * Worker, or not enabled yet), `not_connected` (nobody proved an id for the site), `not_available` (Studio or Deco
 * Analytics did not answer). Every read of Deco Analytics takes its id from here.
 */
async function analyticsOf(env: Env, who: SiteDataCaller, access: AppAccess, org: string, site: string, now: number, f: typeof fetch): Promise<Analytics> {
  const proof = await proofOf(env, who, access, org, site, now, f);
  if (!("slug" in proof)) return proof;
  const { slug, token } = proof;
  const known = resolved.get(slug, now);
  if (known) return { id: known };
  const answer = await resolveAnalyticsSlug(env, slug, token, f);
  if (!("id" in answer)) return UNRESOLVED[answer.why];
  resolved.set(slug, answer.id, now, RESOLVED_TTL_MS);
  return answer;
}

/**
 * What Studio proves about the site's analytics, as this person. Kept per credential, org and site, except a 429: it ends by itself.
 *
 * A project may name another site whose analytics it reads (`analyticsSiteSlug`, a migrated site). Anyone who edits the
 * project can write that name, so the person must have access to that site too, and its id must be proven the same way.
 */
async function proofOf(env: Env, who: SiteDataCaller, access: AppAccess, org: string, site: string, now: number, f: typeof fetch): Promise<Proof> {
  if (!analyticsConfigured(env)) return { off: "not_configured" };
  const key = JSON.stringify([await sha256hex("appToken" in who.cred ? who.cred.appToken : who.cred.studioBearer), org, site]);
  const hit = proofs.get(key, now);
  if (hit) return hit;
  let out: Proof;
  try {
    const auth = studioOf(who);
    const own = auth ? (await projects(env, org, auth, f)).find((p) => p.site?.toLowerCase() === site) : null;
    const traffic = analyticsSiteOf(own, site);
    const a = traffic === site ? access : await appAccess(env, who.cred, org, traffic, { fetch: f });
    const proof = await provenAnalyticsSiteId(env, who.cred, a, org, traffic, { fetch: f });
    out = "why" in proof ? { off: "not_connected", detail: proof.why } : proof;
  } catch (e) {
    if (e instanceof AppTokenError && e.status === 429) return { off: "not_available", busy: e };
    if (!(e instanceof AppTokenError || e instanceof StudioError)) console.warn(JSON.stringify({ event: "site_data.analytics_id_failed", site, error: e instanceof Error ? e.name : "unknown" }));
    // Refused below 500: the person cannot open the other site that the project names.
    if (e instanceof AppTokenError && e.status < 500) out = { off: "not_connected", detail: "no_permission" };
    else out = e instanceof AppTokenError && e.code === "key_pairs_disabled" ? NOT_ENABLED : { off: "not_available" };
  }
  proofs.set(key, out, now);
  return out;
}

const studioOf = (who: SiteDataCaller): StudioAuth | null => who.studio ?? ("studioBearer" in who.cred ? { bearer: who.cred.studioBearer } : null);

/**
 * Whether the Traffic tab reads the site from Deco Analytics: the user works there and it has the site's visits. A check
 * that fails says no for a moment, so the tab keeps the source it has and its other reads do not wait too.
 */
async function ready(env: Env, id: string, now: number, f: typeof fetch): Promise<boolean> {
  const hit = seen.get(id, now);
  if (hit !== undefined) return hit;
  const yes = await hasAnalytics(env, id, f).catch((e: unknown) => {
    console.warn(JSON.stringify({ event: "site_data.analytics_check_failed", setup: e instanceof AnalyticsError && e.setup, error: e instanceof AnalyticsError ? e.message : "unexpected" }));
    return false;
  });
  seen.set(id, yes, now, yes ? READY_TTL_MS : TTL_MS);
  return yes;
}

/**
 * An older source's answer, under its own name: Studio and `siteAudience` call the organization's customer lake
 * `deco-analytics` too, or give no name.
 */
async function older(res: Response): Promise<Response> {
  if (res.status !== 200) return res;
  const body = (await res.clone().json().catch(() => null)) as { source?: unknown; available?: unknown; registered?: unknown } | null;
  if (!body || typeof body !== "object" || Array.isArray(body) || body.available === false || body.registered === false) return res;
  return body.source === undefined || body.source === "deco-analytics" ? json({ ...body, source: "customer-lake" }) : res;
}

// --- The read ----------------------------------------------------------------------------------------------------------

/** Whether a path asks for something that Deco Analytics answers: `visitors`, and what the Traffic tab reads. */
function isVisitorData(path: string, q: URLSearchParams): boolean {
  if (path === AUDIENCE_ROUTE) return !q.has("source") && Object.hasOwn(AUDIENCE_REPORTS, q.get("view") ?? "summary");
  return path === VISITORS_ROUTE || (path === "analytics/data" && q.get("view") === "vitals");
}

/**
 * Read one path of a site's data as a person. Throws AppTokenError when the person may not open the site. `path` is one of
 * SITE_DATA_PATHS and `search` its query (`view`, `range` and what the path takes). Answers JSON:
 * `{ data, window, … }`, `{ available: false, reason, detail? }`, or an error status with `{ error, code, source }`.
 */
export async function readSiteData(env: Env, who: SiteDataCaller, org: string, site: string, path: string, search: string | Record<string, string>, opts: Opts = {}): Promise<Response> {
  const now = opts.now ?? Date.now();
  const f = opts.fetch ?? fetch;
  const access = await appAccess(env, who.cred, org, site, { fetch: f });
  if (!SITE_DATA_PATHS.includes(path)) return json({ error: "not allowed", code: "route_not_allowed", source: "editor" }, 404);
  const asked = new URLSearchParams(search);
  const fresh = asked.get("fresh") === "1";
  const q = new URLSearchParams();
  for (const [k, v] of asked) {
    if (!PARAMS.has(k)) continue;
    if (v.length > MAX_PARAM) return json({ error: `${k} is too long.`, code: "bad_query", source: "editor" }, 400);
    q.set(k, v);
  }
  q.sort();
  const keyOf = (id: string | null) => JSON.stringify([access.claims.org.id, site, id, path, q.toString()]);

  const strict = path === VISITORS_ROUTE;
  const query = isVisitorData(path, q) ? visitorsQuery(q, now) : null;
  // The older paths word their own refusals (`monitorCall`).
  if (strict && typeof query === "string") return json({ error: query, code: "bad_query", source: "editor" }, 400);
  if (path === "analytics/status" || (query && typeof query !== "string")) {
    const analytics = await analyticsOf(env, who, access, org, site, now, f);
    if (strict && "off" in analytics) {
      if (analytics.busy) throw analytics.busy;
      return json({ available: false, reason: analytics.off, detail: analytics.detail, source: "analytics" });
    }
    if ("id" in analytics) {
      const { id } = analytics;
      try {
        if (strict || (await ready(env, id, now, f))) {
          if (!query || typeof query === "string") return json({ registered: true, source: "deco-analytics" });
          return await cached(keyOf(id), now, fresh, async () => json({ available: true, source: "deco-analytics", range: query.range, window: query.window, data: await visitorsData(env, id, query, f) }));
        }
      } catch (e) {
        const setup = e instanceof AnalyticsError && e.setup;
        console.warn(JSON.stringify({ event: "site_data.analytics_failed", site, path, view: q.get("view"), setup, error: e instanceof AnalyticsError ? e.message : "unexpected" }));
        if (setup) return json({ available: false, reason: "not_available", source: "analytics" });
        return json({ error: "Deco Analytics did not answer.", code: "analytics_failed", source: "analytics" }, 502);
      }
    }
  }

  const fromWarehouse = path.startsWith("site/") && collectorConfigured(env);
  const auth = studioOf(who);
  // Only the warehouse can answer a caller that has nothing for Studio's routes.
  if (!auth && !fromWarehouse) return json({ available: false, reason: "not_available", source: "editor" });
  const read = () => monitorCall(env, org, site, auth ?? { studioToken: "" }, path, `?${q}`, who.cred);
  return fromWarehouse ? cached(keyOf(null), now, fresh, read) : path.startsWith("site/") ? read() : older(await read());
}
