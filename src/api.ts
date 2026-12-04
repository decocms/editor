// JSON API of the standalone app (cookie session). The MCP app reaches the same data through /mcp tools instead.
import { Hono } from "hono";
import { currentSession } from "./auth";
import type { Env } from "./env";
import { ASSET_MAX_BYTES, assetStorage, assetTypeAllowed, deleteAsset, listAssets, uploadAsset } from "./assets";
import { CMS_MAX_BODY, cmsCall, hostingCall, monitorCall, organizations, parseSettingsPatch, projects, siteAccess, StudioError, updateSiteSettings, type StudioAuth } from "./studio";

export const api = new Hono<{ Bindings: Env }>();

api.use("*", async (c, next) => {
  c.header("cache-control", "no-store");
  await next();
});

/** A CMS call that carries its own credential (the `deco` CLI): `Authorization` on `/api/:org/:site/cms/*` only. */
const CMS_PATH = /^\/api\/[^/]+\/[^/]+\/cms\//;
export const isBearerCmsCall = (req: Request) => req.headers.has("authorization") && CMS_PATH.test(new URL(req.url).pathname);

// A write must come from this app's own pages: the cookie is SameSite=Lax, and the Origin check closes the rest. A
// Bearer CMS call is not an ambient credential (no cookie is used for it), so it needs no Origin (AGENTS.md, rule 4).
api.use("*", async (c, next) => {
  if (c.req.method !== "GET" && c.req.method !== "HEAD" && !isBearerCmsCall(c.req.raw) && c.req.header("origin") !== new URL(c.req.url).origin) {
    return c.json({ error: "bad_origin" }, 403);
  }
  await next();
});

/** Studio's status for the client: 401/403/404 as they are, the rest as 502. 400 carries Studio's message. */
function studioFail(c: import("hono").Context, e: unknown) {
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

const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/i;

/** The org's v8 sites (projects with a site slug and Blocks v8 on), for the site picker. */
api.get("/:org/sites", async (c) => {
  const s = await currentSession(c);
  if (!s) return c.json({ error: "unauthenticated" }, 401);
  const { org } = c.req.param();
  if (!SLUG.test(org)) return c.json({ error: "bad_request" }, 400);
  try {
    const all = await projects(c.env, org, { bearer: s.accessToken });
    return c.json({ sites: all.filter((p) => p.site && p.blocksV8).map(({ settings: _, ...p }) => p) });
  } catch (e) {
    return studioFail(c, e);
  }
});

api.get("/:org/:site/access", async (c) => {
  const s = await currentSession(c);
  if (!s) return c.json({ error: "unauthenticated" }, 401);
  const { org, site } = c.req.param();
  if (!SLUG.test(org) || !SLUG.test(site)) return c.json({ error: "bad_request" }, 400);
  try {
    const started = performance.now();
    const timing: string[] = [];
    const access = await siteAccess(c.env, org, site, { bearer: s.accessToken }, timing);
    c.header("server-timing", [...timing, `total;dur=${Math.round(performance.now() - started)}`].join(", "));
    return c.json(access);
  } catch (e) {
    return studioFail(c, e);
  }
});

api.patch("/:org/:site/settings", async (c) => {
  const s = await currentSession(c);
  if (!s) return c.json({ error: "unauthenticated" }, 401);
  const { org, site } = c.req.param();
  if (!SLUG.test(org) || !SLUG.test(site)) return c.json({ error: "bad_request" }, 400);
  const patch = parseSettingsPatch(await c.req.json().catch(() => null));
  if (!patch) return c.json({ error: "bad_request", message: "previewServerUrl must be an http(s) address or null; fastPreviewInPlace a boolean." }, 400);
  try {
    const project = await updateSiteSettings(c.env, org, site, { bearer: s.accessToken }, patch);
    return c.json({ settings: project.settings });
  } catch (e) {
    return studioFail(c, e);
  }
});

/**
 * The Bearer token of a CMS call, or a refusal. Only a Studio OAuth access token is passed on: the tokens this Worker's
 * own OAuth provider issues (`<user>:<grant>:<secret>`) are refused and never sent to Studio.
 */
export function bearerOf(header: string): { auth: StudioAuth } | { refuse: string } {
  const m = /^Bearer\s+(\S+)$/i.exec(header.trim());
  if (!m) return { refuse: "Authorization must be `Bearer <deco Studio access token>`." };
  if (/^[^:]+:[^:]+:[^:]+$/.test(m[1]!)) return { refuse: "This token is deco Editor's own MCP token; send a deco Studio access token." };
  return { auth: { bearer: m[1]! } };
}

/**
 * The editor's calls to the hosted CMS: drafts, the content RPC, publish, releases, rollback (see cmsCall). Every call
 * checks, uncached, the person's access to the site in this org and their CMS read/write. The `deco` CLI calls the same
 * routes with `Authorization: Bearer <its Studio token>` (Gimenes, 2026-12-04, an exception to AGENTS.md rule 4): when
 * the header is there it is the only credential (no cookie fallback). No CORS.
 */
api.all("/:org/:site/cms/*", async (c) => {
  let auth: StudioAuth;
  const authorization = c.req.header("authorization");
  if (authorization !== undefined) {
    const b = bearerOf(authorization);
    if ("refuse" in b) return c.json({ error: b.refuse, code: "unauthenticated" }, 401);
    auth = b.auth;
  } else {
    const s = await currentSession(c);
    if (!s) return c.json({ error: "unauthenticated" }, 401);
    auth = { bearer: s.accessToken };
  }
  const { org, site } = c.req.param();
  if (!SLUG.test(org) || !SLUG.test(site)) return c.json({ error: "bad_request" }, 400);
  const url = new URL(c.req.url);
  const prefix = `/api/${org}/${site}/cms/`;
  const path = url.pathname.slice(prefix.length);
  const method = c.req.method;
  let body: string | null = null;
  if (method === "POST" || method === "PATCH") {
    body = await c.req.text();
    if (body.length > CMS_MAX_BODY) return c.json({ error: "too large", code: "too_large" }, 413);
    if (!body) body = "{}";
  }
  try {
    // No cached siteAccess here: cmsCall asks Studio for the person's access on every call.
    return await cmsCall(c.env, org, site, auth, method, path, url.search, body, { bearer: authorization !== undefined });
  } catch (e) {
    return studioFail(c, e);
  }
});

/** The site's assets: its storage and a page of files (newest first), or `storage: null` when the site has none. */
async function storageOf(c: import("hono").Context<{ Bindings: Env }>) {
  const s = await currentSession(c);
  if (!s) return { fail: c.json({ error: "unauthenticated" }, 401) } as const;
  const { org, site } = c.req.param() as { org: string; site: string };
  if (!SLUG.test(org) || !SLUG.test(site)) return { fail: c.json({ error: "bad_request" }, 400) } as const;
  const auth = { bearer: s.accessToken };
  const access = await siteAccess(c.env, org, site, auth);
  const storage = await assetStorage(c.env, org, site, access.project, auth);
  return { org, site, auth, storage } as const;
}

api.get("/:org/:site/assets", async (c) => {
  try {
    const r = await storageOf(c);
    if ("fail" in r) return r.fail;
    if (!r.storage) return c.json({ storage: null, items: [], next: null });
    const page = await listAssets(c.env, r.org, r.auth, r.storage.id, { cursor: c.req.query("cursor"), search: c.req.query("search") });
    return c.json({ storage: r.storage, ...page });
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
    const r = await storageOf(c);
    if ("fail" in r) return r.fail;
    if (!r.storage) return c.json({ error: "no_storage", message: "This site has no asset storage in Studio." }, 409);
    const body = c.req.raw.body ?? "";
    const out = await uploadAsset(c.env, r.org, r.auth, r.storage.id, {
      body,
      type,
      length: Number.isFinite(length) ? length : null,
      filename: c.req.query("filename"),
      replace: c.req.query("replace"),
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
    const r = await storageOf(c);
    if ("fail" in r) return r.fail;
    if (!r.storage) return c.json({ error: "no_storage" }, 409);
    await deleteAsset(c.env, r.org, r.auth, r.storage.id, key);
    return c.json({ deleted: true });
  } catch (e) {
    return studioFail(c, e);
  }
});

/** Monitoring reads (see monitorCall): GET /api/:org/:site/monitor/<site/data|site/events|audience|analytics/...>. */
api.get("/:org/:site/monitor/*", async (c) => {
  const s = await currentSession(c);
  if (!s) return c.json({ error: "unauthenticated" }, 401);
  const { org, site } = c.req.param();
  if (!SLUG.test(org) || !SLUG.test(site)) return c.json({ error: "bad_request" }, 400);
  const url = new URL(c.req.url);
  const path = url.pathname.slice(`/api/${org}/${site}/monitor/`.length);
  try {
    const auth = { bearer: s.accessToken };
    await siteAccess(c.env, org, site, auth);
    return await monitorCall(c.env, org, site, auth, path, url.search);
  } catch (e) {
    return studioFail(c, e);
  }
});

/** Hosting (see hostingCall): GET/PUT/POST/DELETE /api/:org/:site/hosting/<path>, the calls of Studio's Hosting tab. */
api.all("/:org/:site/hosting/*", async (c) => {
  const s = await currentSession(c);
  if (!s) return c.json({ error: "unauthenticated" }, 401);
  const { org, site } = c.req.param();
  if (!SLUG.test(org) || !SLUG.test(site)) return c.json({ error: "bad_request" }, 400);
  const url = new URL(c.req.url);
  const path = url.pathname.slice(`/api/${org}/${site}/hosting/`.length);
  const method = c.req.method;
  const body = method === "PUT" || method === "POST" ? await c.req.json().catch(() => null) : undefined;
  try {
    const auth = { bearer: s.accessToken };
    await siteAccess(c.env, org, site, auth);
    return await hostingCall(c.env, org, site, auth, method, path, url.search, body);
  } catch (e) {
    return studioFail(c, e);
  }
});
