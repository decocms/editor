// JSON API of the standalone app (cookie session). The MCP app reaches the same data through /mcp tools instead.
import { Hono, type Context } from "hono";
import { AppTokenError, appAccess, looksLikeAppToken, ORG_SLUG, PERMS, requirePerm, SITE_SLUG, type AppCredential, type Perm } from "./app-token";
import { currentSession } from "./auth";
import type { Env } from "./env";
import { ASSET_MAX_BYTES } from "./asset-limits";
import { assetStorage, assetTypeAllowed, deleteAsset, listAssets, uploadAsset } from "./assets";
import { mapCapped, MAX_SITES, peopleOf, siteStatus, SITES_AT_ONCE, type Person } from "./site-status";
import { callCmsTool, isCmsTool, restCmsCall, serverTiming, toolError } from "./cms/tools";
import { openWatch } from "./cms/watch";
import { readSiteData } from "./site-data";
import { cleanName, createOrganization, createSite, siteForProject } from "./create";
import { createKeyPair, readDataHosts, saveDataHosts, type DataAnswer } from "./site-keys-hosts";
import { CMS_MAX_BODY, SCHEMA_MAX_BYTES, hostingCall, organizations, projects, selfTool, siteAccess, StudioError, type StudioAuth } from "./studio";

export const api = new Hono<{ Bindings: Env }>();

api.use("*", async (c, next) => {
  c.header("cache-control", "no-store");
  await next();
});

/**
 * A CMS call that carries its own credential (the `deco` CLI): `Authorization` on `/api/:org/:site/cms/*` and
 * `/api/:org/:site/tools/:name` only.
 */
const CMS_PATH = /^\/api\/(?:cli\/v1\/(?:sites\/[^/]+$|[^/]+\/[^/]+\/tools\/[^/]+$)|[^/]+\/[^/]+\/(?:cms\/|tools\/[^/]+$))/;
export const isBearerCmsCall = (req: Request) => req.headers.has("authorization") && CMS_PATH.test(new URL(req.url).pathname);

/** The CLI's API (`/api/cli/v1/*`) reads no cookie at all, so it needs no Origin either: no ambient credential. */
const isCliPath = (req: Request) => new URL(req.url).pathname.startsWith("/api/cli/v1/");

// A write must come from this app's own pages: the cookie is SameSite=Lax, and the Origin check closes the rest. A
// Bearer CMS call is not an ambient credential (no cookie is used for it), so it needs no Origin (AGENTS.md, rule 4).
api.use("*", async (c, next) => {
  if (c.req.method !== "GET" && c.req.method !== "HEAD" && !isBearerCmsCall(c.req.raw) && !isCliPath(c.req.raw) && c.req.header("origin") !== new URL(c.req.url).origin) {
    return c.json({ error: "bad_origin" }, 403);
  }
  await next();
});

api.onError((e, c) => {
  // `currentSession` throws when Studio did not answer a renewal: not a 401, the person is still signed in.
  if (e instanceof StudioError) return studioFail(c, e);
  console.error(e);
  return c.text("Internal Server Error", 500);
});

/** Studio's status for the client: 401/403/404 as they are, the rest as 502. 400 carries Studio's message. An app token refusal keeps its own answer. */
function studioFail(c: import("hono").Context, e: unknown) {
  if (e instanceof AppTokenError) return e.response();
  const status = e instanceof StudioError ? e.status : 502;
  if (status === 400) return c.json({ error: "studio", status, message: (e as Error).message }, 400);
  return c.json({ error: "studio", status }, status === 401 || status === 403 || status === 404 ? status : 502);
}

api.get("/me", async (c) => {
  const s = await currentSession(c);
  if (!s) return c.json({ error: "unauthenticated" }, 401);
  const orgs = await organizations(c.env, { bearer: s.accessToken }).catch(() => []);
  return c.json({ email: s.email, name: s.name, organizations: orgs });
});

/** Org and site slugs: lowercase only (a Durable Object name and an R2 prefix are case-sensitive). */
const validSlugs = (org: string, site?: string) => ORG_SLUG.test(org) && (site === undefined || SITE_SLUG.test(site));

type C = Context<{ Bindings: Env }>;

/**
 * The body of a CMS call as text, or null when it is over `CMS_MAX_BODY` bytes: a declared `content-length` over it is
 * refused before the body is read, and the bytes read are counted too (a chunked body has no length).
 */
async function cmsBody(c: C, limit = CMS_MAX_BODY): Promise<string | null> {
  const declared = Number(c.req.header("content-length") ?? "NaN");
  if (Number.isFinite(declared) && declared > limit) return null;
  const bytes = await c.req.arrayBuffer();
  if (bytes.byteLength > limit) return null;
  return new TextDecoder().decode(bytes);
}

/** The credentials of a CMS call: its Bearer token when it has one (the cookie is then never read), else the session's. */
async function cmsCredentials(c: C): Promise<{ cred: AppCredential; studio: StudioAuth | null; bearer: boolean } | { refuse: Response }> {
  const authorization = c.req.header("authorization");
  if (authorization !== undefined) {
    const b = bearerOf(authorization);
    if ("refuse" in b) return { refuse: c.json({ error: b.refuse, code: "unauthenticated" }, 401) };
    // A Bearer call never reaches Studio's routes of a site on hold (its drafts would land in Postgres), so it carries no
    // Studio credential.
    return { cred: b.cred, studio: null, bearer: true };
  }
  const s = await sessionCredentials(c);
  if (!s) return { refuse: c.json({ error: "unauthenticated" }, 401) };
  return { ...s, bearer: false };
}

/** The signed-in session's credentials: its Studio token for Studio, exchanged for app tokens for the CMS. */
async function sessionCredentials(c: C): Promise<{ cred: AppCredential; studio: StudioAuth } | null> {
  const s = await currentSession(c);
  return s ? { cred: { studioBearer: s.accessToken }, studio: { bearer: s.accessToken } } : null;
}

/**
 * The org's sites, for the site picker: every project (Studio's "Blocks v8 site" switch is not read). A project with no
 * site slug yet has `site: null` and is known by its id; it gets a slug when opened (`POST /api/:org/projects/:id/site`).
 * Listing writes nothing.
 */
api.get("/:org/sites", async (c) => {
  const s = await currentSession(c);
  if (!s) return c.json({ error: "unauthenticated" }, 401);
  const { org } = c.req.param();
  if (!validSlugs(org)) return c.json({ error: "bad_request" }, 400);
  try {
    const auth = { bearer: s.accessToken };
    const all = await projects(c.env, org, auth);
    return c.json({ sites: all.map(({ settings, ...p }) => ({ ...p, url: settings.productionUrl })) });
  } catch (e) {
    return studioFail(c, e);
  }
});

/** A create route's failure: as `studioFail`, but a refusal (403/404) keeps Studio's message, which says what to do. */
function createFail(c: C, e: unknown) {
  if (e instanceof StudioError && (e.status === 403 || e.status === 404)) return c.json({ error: "studio", status: e.status, message: e.message }, e.status);
  return studioFail(c, e);
}

/** A JSON object body, or null. */
const jsonBody = async (c: C): Promise<Record<string, unknown> | null> => {
  const body = await c.req.json().catch(() => null);
  return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
};

/** `POST /api/orgs {name}`: a new organization, owned by the person (src/create.ts). */
api.post("/orgs", async (c) => {
  const s = await currentSession(c);
  if (!s) return c.json({ error: "unauthenticated" }, 401);
  const body = await jsonBody(c);
  const name = cleanName(body?.name);
  if (!body || !name) return c.json({ error: "bad_request", message: "A name is required (at most 255 characters)." }, 400);
  try {
    return c.json({ organization: await createOrganization(c.env, { bearer: s.accessToken }, { name }) }, 201);
  } catch (e) {
    return createFail(c, e);
  }
});

/** `POST /api/:org/sites {name}`: a new site, a Studio project whose `metadata.siteSlug` comes from the name. */
api.post("/:org/sites", async (c) => {
  const s = await currentSession(c);
  if (!s) return c.json({ error: "unauthenticated" }, 401);
  const { org } = c.req.param();
  const body = await jsonBody(c);
  const name = cleanName(body?.name);
  if (!validSlugs(org) || !body || !name) return c.json({ error: "bad_request", message: "A name is required (at most 255 characters)." }, 400);
  try {
    const auth = { bearer: s.accessToken };
    const { settings, ...site } = await createSite(c.env, org, auth, { name }, await projects(c.env, org, auth));
    return c.json({ site: { ...site, url: settings.productionUrl } }, 201);
  } catch (e) {
    return createFail(c, e);
  }
});

/**
 * `POST /api/:org/projects/:id/site`: opening project `id` in the editor. A project with no site slug gets one from its
 * title, saved in Studio (src/create.ts `siteForProject`); one that has one is answered as is. A refusal (e.g. no
 * permission to update the project) keeps Studio's message, and nothing is opened.
 */
api.post("/:org/projects/:id/site", async (c) => {
  const s = await currentSession(c);
  if (!s) return c.json({ error: "unauthenticated" }, 401);
  const { org, id } = c.req.param();
  if (!validSlugs(org) || !id || id.length > 200) return c.json({ error: "bad_request" }, 400);
  try {
    const auth = { bearer: s.accessToken };
    const { settings, ...site } = await siteForProject(c.env, org, auth, id, await projects(c.env, org, auth));
    return c.json({ site: { ...site, url: settings.productionUrl } });
  } catch (e) {
    return createFail(c, e);
  }
});

/**
 * The state of the org's sites for the org home's cards (src/site-status.ts): `GET /api/:org/sites/status?sites=a,b`.
 * Read as the person (the same CMS tools and Monitoring route as the editor), SITES_AT_ONCE sites at a time; a part
 * the person can't read is null.
 */
api.get("/:org/sites/status", async (c) => {
  const { org } = c.req.param();
  const sites = [...new Set((c.req.query("sites") ?? "").split(",").filter(Boolean))];
  if (!validSlugs(org) || !sites.length || sites.length > MAX_SITES || !sites.every((s) => SITE_SLUG.test(s))) return c.json({ error: "bad_request" }, 400);
  const s = await sessionCredentials(c);
  if (!s) return c.json({ error: "unauthenticated" }, 401);
  const started = performance.now();
  // The org's members, read once for every site (authors are Studio user ids).
  let members: Promise<Map<string, Person>> | null = null;
  const people = () => (members ??= selfTool(c.env, org, s.studio, "ORGANIZATION_MEMBER_LIST", { limit: 1000 }).then(peopleOf));
  const statuses = await mapCapped(sites, SITES_AT_ONCE, (site) =>
    siteStatus(site, {
      tool: async (name, args) => {
        const out = await callCmsTool(c.env, name, org, site, args, { cred: s.cred, studio: s.studio, session: true });
        return { status: out.isError ? Number(out.structuredContent.status) || 500 : 200, body: out.structuredContent };
      },
      monitor: async (path, query) => {
        const r = await readSiteData(c.env, s, org, site, path, query);
        return { status: r.status, body: await r.json().catch(() => null) };
      },
    }, Date.now(), people),
  );
  c.header("server-timing", `total;dur=${Math.round(performance.now() - started)}`);
  c.header("cache-control", "private, max-age=30");
  return c.json({ statuses });
});

api.get("/:org/:site/access", async (c) => {
  const { org, site } = c.req.param();
  if (!validSlugs(org, site)) return c.json({ error: "bad_request" }, 400);
  const s = await sessionCredentials(c);
  if (!s) return c.json({ error: "unauthenticated" }, 401);
  try {
    const started = performance.now();
    const timing: string[] = [];
    const access = await siteAccess(c.env, org, site, s.cred, timing);
    c.header("server-timing", [...timing, `total;dur=${Math.round(performance.now() - started)}`].join(", "));
    return c.json(access);
  } catch (e) {
    return studioFail(c, e);
  }
});

/**
 * The site's watch channel (src/cms/watch.ts), a WebSocket. Its credential is the ticket of the tool `watch_site`; the
 * cookie is not read.
 */
api.get("/:org/:site/watch", (c) => {
  const { org, site } = c.req.param();
  return validSlugs(org, site) ? openWatch(c.req.raw, c.env, org, site) : c.json({ error: "bad_request" }, 400);
});

/**
 * The CMS tools over HTTP: `POST /api/:org/:site/tools/:name` with the tool's arguments as JSON. The same function as
 * MCP's `tools/call` (src/cms/tools.ts), the same result (`content`, `structuredContent`, `isError`), with the CMS's
 * status as the HTTP status. The standalone app sends its session cookie and its own `Origin`; the `deco` CLI sends
 * `Authorization: Bearer <an app token, or its Studio OAuth token>` (Gimenes, 2026-12-05, AGENTS.md rule 4): then the
 * cookie is never read and no `Origin` is needed (no ambient credential, so no CSRF).
 */
api.post("/:org/:site/tools/:name", (c) => toolsRoute(c, c.req.param("org"), c.req.param("site"), c.req.param("name")));

/** One tool call over HTTP (the tools route, and the CLI's `/api/cli/v1/:org/:site/tools/:name`). */
async function toolsRoute(c: C, org: string, site: string, name: string) {
  if (!isCmsTool(name)) return c.json(toolError(404, "unknown_tool", `Unknown tool: ${name}`), 404);
  if (!validSlugs(org, site)) return c.json(toolError(400, "bad_request", "site and org must be lowercase slugs."), 400);
  const s = await cmsCredentials(c);
  if ("refuse" in s) {
    const b = (await s.refuse.json()) as { error: string };
    return c.json(toolError(401, "unauthenticated", b.error === "unauthenticated" ? "Sign in again." : b.error), 401);
  }
  // The schema may be larger than other arguments (Studio takes 16 MiB); the tool checks its own limit again.
  const raw = await cmsBody(c, name === "push_schema" ? SCHEMA_MAX_BYTES + 1024 : CMS_MAX_BODY);
  if (raw === null) return c.json(toolError(413, "too_large", "The arguments are too large."), 413);
  let args: unknown = {};
  try {
    args = raw ? JSON.parse(raw) : {};
  } catch {
    return c.json(toolError(400, "invalid_arguments", "The arguments must be JSON."), 400);
  }
  // Server-Timing: the page's `save` flow splits its time into the network, this Worker and the site's object (perf.ts).
  const started = performance.now();
  const timing: string[] = [];
  const out = await callCmsTool(c.env, name, org, site, args, { cred: s.cred, studio: s.studio, session: !s.bearer, timing });
  c.header("server-timing", serverTiming(timing, started));
  const status = out.isError ? Number(out.structuredContent.status) || 500 : 200;
  if (status === 429 && out.structuredContent.retryAfter) c.header("retry-after", String(out.structuredContent.retryAfter));
  return c.json(out, status as 200);
}

/**
 * The `deco` CLI's API, version 1 (Gimenes, 2026-12-07: the CLI no longer calls deco Studio). Bearer only (a Studio API
 * key `DECO_TOKEN`, the `decocms auth login` OAuth token, or an app token), no cookie, no CORS:
 * - `POST /api/cli/v1/:org/:site/tools/:name`: the CMS tools, as the tools route above (push_schema included);
 * - `GET /api/cli/v1/:org/:site/data/<one of SITE_DATA_PATHS>`: the site's data (`deco telemetry`), through the same
 *   `readSiteData` as the screens and `monitor_call`: the same access check, limits, cache and answers. Read only;
 * - `GET /api/cli/v1/sites/:site`: the organization of a site, among the caller's organizations (Studio's list, as the
 *   site picker reads it). The CMS calls are still decided by the app token alone.
 */
api.post("/cli/v1/:org/:site/tools/:name", async (c) => {
  if (!c.req.header("authorization")) return c.json(toolError(401, "unauthenticated", "Send `Authorization: Bearer <DECO_TOKEN or decocms auth token>`."), 401);
  return toolsRoute(c, c.req.param("org"), c.req.param("site"), c.req.param("name"));
});

api.get("/cli/v1/:org/:site/data/*", async (c) => {
  const { org, site } = c.req.param();
  const header = c.req.header("authorization");
  if (!header) return c.json({ error: "Send `Authorization: Bearer <DECO_TOKEN or decocms auth token>`.", code: "unauthenticated" }, 401);
  if (!validSlugs(org, site)) return c.json({ error: "site and org must be lowercase slugs.", code: "bad_request" }, 400);
  const b = bearerOf(header);
  if ("refuse" in b) return c.json({ error: b.refuse, code: "unauthenticated" }, 401);
  const url = new URL(c.req.url);
  try {
    return await readSiteData(c.env, b, org, site, url.pathname.slice(`/api/cli/v1/${org}/${site}/data/`.length), url.search);
  } catch (e) {
    return studioFail(c, e);
  }
});

api.get("/cli/v1/sites/:site", async (c) => {
  const { site } = c.req.param();
  const header = c.req.header("authorization");
  if (!header) return c.json({ error: "Send `Authorization: Bearer <DECO_TOKEN or decocms auth token>`.", code: "unauthenticated" }, 401);
  if (!SITE_SLUG.test(site)) return c.json({ error: "site must be a lowercase slug.", code: "bad_request" }, 400);
  const b = bearerOf(header);
  if ("refuse" in b) return c.json({ error: b.refuse, code: "unauthenticated" }, 401);
  if (!b.studio) return c.json({ error: "An app token names its organization: set DECO_ORG.", code: "org_required" }, 400);
  const studio = b.studio;
  try {
    const orgs = await organizations(c.env, studio);
    const found = (
      await Promise.all(
        orgs.map(async (o) => {
          // An org the credential cannot list (an API key fenced to another org) has no site for it.
          const list = await projects(c.env, o.slug, studio).catch((e) => {
            if (e instanceof StudioError && (e.status === 401 || e.status === 403 || e.status === 404)) return [];
            throw e;
          });
          return list.filter((p) => p.site === site).map((p) => ({ org: o.slug, project: { id: p.id, title: p.title } }));
        }),
      )
    ).flat();
    if (found.length === 0) return c.json({ error: `No project of your organizations has site ${site}.`, code: "site_not_found" }, 404);
    if (found.length > 1) return c.json({ error: `${found.length} projects have site ${site}: set DECO_ORG.`, code: "site_ambiguous", orgs: [...new Set(found.map((f) => f.org))] }, 409);
    return c.json({ org: found[0]!.org, site, project: found[0]!.project });
  } catch (e) {
    if (e instanceof StudioError && e.status === 401) return c.json({ error: "deco Studio refused the token.", code: "unauthenticated" }, 401);
    return studioFail(c, e);
  }
});

/**
 * The Bearer token of a CMS call, or a refusal: an app token from Studio (preferred), or a Studio OAuth access token,
 * which is exchanged for one. The tokens this Worker's own OAuth provider issues (`<user>:<grant>:<secret>`) are refused
 * and never sent to Studio.
 */
export function bearerOf(header: string): { cred: AppCredential; studio: StudioAuth | null } | { refuse: string } {
  const m = /^Bearer\s+(\S+)$/i.exec(header.trim());
  if (!m) return { refuse: "Authorization must be `Bearer <deco Editor app token or deco Studio access token>`." };
  const token = m[1]!;
  if (/^[^:]+:[^:]+:[^:]+$/.test(token)) return { refuse: "This token is deco Editor's own MCP token; send a deco Studio access token." };
  if (looksLikeAppToken(token)) return { cred: { appToken: token }, studio: null };
  return { cred: { studioBearer: token }, studio: { bearer: token } };
}

/**
 * Studio's CMS paths and answers (`/api/cms/:site/*`), for the `deco` CLI: each path is parsed into one of the CMS tools
 * (src/cms/tools.ts `restCall`) and runs as that tool, so it can do nothing a tool call cannot. Every call is decided
 * from the person's app token. The CLI sends `Authorization: Bearer <an app token, or its Studio OAuth token>`
 * (Gimenes, 2026-12-04, an exception to AGENTS.md rule 4): when the header is there it is the only credential (no
 * cookie fallback). The cookie still works here, but the app itself uses the tools route above. No CORS.
 */
api.all("/:org/:site/cms/*", async (c) => {
  const creds = await cmsCredentials(c);
  if ("refuse" in creds) return creds.refuse;
  const { org, site } = c.req.param();
  if (!validSlugs(org, site)) return c.json({ error: "bad_request" }, 400);
  const url = new URL(c.req.url);
  const prefix = `/api/${org}/${site}/cms/`;
  const path = url.pathname.slice(prefix.length);
  const method = c.req.method;
  let body: string | null = null;
  if (method === "POST" || method === "PATCH" || method === "PUT") {
    body = await cmsBody(c, method === "PUT" ? SCHEMA_MAX_BYTES : CMS_MAX_BODY);
    if (body === null) return c.json({ error: "too large", code: "too_large" }, 413);
    if (!body) body = "{}";
  }
  try {
    return await restCmsCall(c.env, org, site, method, path, url.search, body, { cred: creds.cred, studio: creds.studio, session: !creds.bearer });
  } catch (e) {
    return studioFail(c, e);
  }
});

/**
 * The site's assets: its storage and a page of files (newest first), or `storage: null` when the site has none. The
 * app token decides that the person may open the site; the storage is Studio's (its project names an explicit one).
 */
async function storageOf(c: C, perm: Perm = PERMS.read) {
  const { org, site } = c.req.param() as { org: string; site: string };
  if (!validSlugs(org, site)) return { fail: c.json({ error: "bad_request" }, 400) } as const;
  const s = await sessionCredentials(c);
  if (!s) return { fail: c.json({ error: "unauthenticated" }, 401) } as const;
  requirePerm((await appAccess(c.env, s.cred, org, site)).grant, perm);
  const auth = s.studio;
  const project = (await projects(c.env, org, auth)).find((p) => p.site === site) ?? null;
  const storage = await assetStorage(c.env, org, site, project, auth);
  // The project's VTEX store takes part only with its VTEX media uploads on: no gallery call, no `project` on uploads.
  return { org, site, auth, storage, projectId: project?.vtexMediaUpload ? project.id : null } as const;
}

api.get("/:org/:site/assets", async (c) => {
  try {
    const r = await storageOf(c);
    if ("fail" in r) return r.fail;
    const vtexMediaUpload = r.projectId !== null;
    if (!r.storage) return c.json({ storage: null, items: [], next: null, vtexMediaUpload });
    const page = await listAssets(c.env, r.org, r.auth, r.storage.id, { cursor: c.req.query("cursor"), search: c.req.query("search"), projectId: r.projectId });
    return c.json({ storage: r.storage, ...page, vtexMediaUpload });
  } catch (e) {
    return studioFail(c, e);
  }
});

api.post("/:org/:site/assets", async (c) => {
  const type = c.req.header("content-type") ?? "";
  if (!assetTypeAllowed(type)) return c.json({ error: "bad_request", message: "Images, videos, audio, PDF and fonts only." }, 400);
  const length = Number(c.req.header("content-length") ?? "NaN");
  if (Number.isFinite(length) && length > ASSET_MAX_BYTES) return c.json({ error: "too_large", message: "Files are limited to 100 MB." }, 413);
  try {
    const r = await storageOf(c, PERMS.draft);
    if ("fail" in r) return r.fail;
    if (!r.storage) return c.json({ error: "no_storage", message: "This site has no asset storage in Studio." }, 409);
    const body = c.req.raw.body ?? "";
    const out = await uploadAsset(c.env, r.org, r.auth, r.storage.id, {
      body,
      type,
      length: Number.isFinite(length) ? length : null,
      filename: c.req.query("filename"),
      replace: c.req.query("replace"),
      project: r.projectId,
    });
    return c.json(out);
  } catch (e) {
    return studioFail(c, e);
  }
});

api.delete("/:org/:site/assets", async (c) => {
  const key = c.req.query("key");
  if (!key) return c.json({ error: "bad_request" }, 400);
  try {
    const r = await storageOf(c, PERMS.draft);
    if ("fail" in r) return r.fail;
    if (!r.storage) return c.json({ error: "no_storage" }, 409);
    await deleteAsset(c.env, r.org, r.auth, r.storage.id, key);
    return c.json({ deleted: true });
  } catch (e) {
    return studioFail(c, e);
  }
});

/** The org's members as user id → person, for naming release authors (CMS revisions record Studio user ids):
 * GET /api/:org/:site/monitor/people. Read with the person's own Studio session; needs read access to the site. */
api.get("/:org/:site/monitor/people", async (c) => {
  const { org, site } = c.req.param();
  if (!validSlugs(org, site)) return c.json({ error: "bad_request" }, 400);
  const s = await sessionCredentials(c);
  if (!s) return c.json({ error: "unauthenticated" }, 401);
  try {
    await appAccess(c.env, s.cred, org, site);
    const people = peopleOf(await selfTool(c.env, org, s.studio, "ORGANIZATION_MEMBER_LIST", { limit: 1000 }));
    c.header("cache-control", "private, max-age=300");
    return c.json({ people: Object.fromEntries(people) });
  } catch (e) {
    return studioFail(c, e);
  }
});

/** The site's data (src/site-data.ts): GET /api/:org/:site/monitor/<one of SITE_DATA_PATHS>. */
api.get("/:org/:site/monitor/*", async (c) => {
  const { org, site } = c.req.param();
  if (!validSlugs(org, site)) return c.json({ error: "bad_request" }, 400);
  const s = await sessionCredentials(c);
  if (!s) return c.json({ error: "unauthenticated" }, 401);
  const url = new URL(c.req.url);
  const path = url.pathname.slice(`/api/${org}/${site}/monitor/`.length);
  try {
    return await readSiteData(c.env, s, org, site, path, url.search);
  } catch (e) {
    return studioFail(c, e);
  }
});

/**
 * Site data (src/site-keys-hosts.ts): `POST .../site-data/keys` creates the site's two keys, `GET` and `PUT .../site-data/hosts`
 * are its allowed hosts. Cookie only. The app token ties the site to the org of the URL (Studio's key route names no
 * org); Studio decides who may create keys and change hosts. Every answer is `no-store` (above): one has the private key.
 */
async function siteDataRoute(c: C, run: (org: string, site: string, auth: StudioAuth) => Promise<DataAnswer>) {
  const { org, site } = c.req.param() as { org: string; site: string };
  if (!validSlugs(org, site)) return c.json({ error: "bad_request", code: "bad_request" }, 400);
  const s = await sessionCredentials(c);
  if (!s) return c.json({ error: "unauthenticated", code: "unauthenticated" }, 401);
  try {
    await appAccess(c.env, s.cred, org, site);
    const out = await run(org, site, s.studio);
    return c.json(out.body, out.status as 200);
  } catch (e) {
    return studioFail(c, e);
  }
}
api.post("/:org/:site/site-data/keys", (c) => siteDataRoute(c, (_org, site, auth) => createKeyPair(c.env, site, auth)));
api.get("/:org/:site/site-data/hosts", (c) => siteDataRoute(c, (org, site, auth) => readDataHosts(c.env, org, site, auth)));
api.put("/:org/:site/site-data/hosts", (c) => siteDataRoute(c, async (org, site, auth) => saveDataHosts(c.env, org, site, auth, await c.req.json().catch(() => null))));

/** Hosting (see hostingCall): GET/PUT/POST/DELETE /api/:org/:site/hosting/<path>, the calls of Studio's Hosting tab. */
api.all("/:org/:site/hosting/*", async (c) => {
  const { org, site } = c.req.param();
  if (!validSlugs(org, site)) return c.json({ error: "bad_request" }, 400);
  const s = await sessionCredentials(c);
  if (!s) return c.json({ error: "unauthenticated" }, 401);
  const url = new URL(c.req.url);
  const path = url.pathname.slice(`/api/${org}/${site}/hosting/`.length);
  const method = c.req.method;
  const body = method === "PUT" || method === "POST" ? await c.req.json().catch(() => null) : undefined;
  try {
    requirePerm((await appAccess(c.env, s.cred, org, site)).grant, method === "GET" ? PERMS.read : PERMS.draft);
    return await hostingCall(c.env, org, site, s.studio, method, path, url.search, body);
  } catch (e) {
    return studioFail(c, e);
  }
});
