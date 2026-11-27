// JSON API of the standalone app (cookie session). The MCP app reaches the same data through /mcp tools instead.
import { Hono } from "hono";
import { currentSession } from "./auth";
import type { Env } from "./env";
import { CMS_MAX_BODY, cmsCall, organizations, parseSettingsPatch, projects, releases, siteAccess, StudioError, updateSiteSettings } from "./studio";

export const api = new Hono<{ Bindings: Env }>();

api.use("*", async (c, next) => {
  c.header("cache-control", "no-store");
  await next();
});

// A write must come from this app's own pages: the cookie is SameSite=Lax, and the Origin check closes the rest.
api.use("*", async (c, next) => {
  if (c.req.method !== "GET" && c.req.method !== "HEAD" && c.req.header("origin") !== new URL(c.req.url).origin) {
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
    return c.json(await siteAccess(c.env, org, site, { bearer: s.accessToken }));
  } catch (e) {
    return studioFail(c, e);
  }
});

api.get("/:org/:site/releases", async (c) => {
  const s = await currentSession(c);
  if (!s) return c.json({ error: "unauthenticated" }, 401);
  const { org, site } = c.req.param();
  if (!SLUG.test(org) || !SLUG.test(site)) return c.json({ error: "bad_request" }, 400);
  try {
    const auth = { bearer: s.accessToken };
    await siteAccess(c.env, org, site, auth); // the site must be in this org
    return c.json(await releases(c.env, site, auth, c.req.query("cursor")));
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
 * The editor's calls to Studio's hosted CMS: drafts, the content RPC, publish, releases, rollback. The person must be
 * able to open the site in this org (siteAccess); Studio checks CMS read/write on each call.
 */
api.all("/:org/:site/cms/*", async (c) => {
  const s = await currentSession(c);
  if (!s) return c.json({ error: "unauthenticated" }, 401);
  const { org, site } = c.req.param();
  if (!SLUG.test(org) || !SLUG.test(site)) return c.json({ error: "bad_request" }, 400);
  const url = new URL(c.req.url);
  const prefix = `/api/${org}/${site}/cms/`;
  const path = url.pathname.slice(prefix.length);
  const method = c.req.method;
  let body: string | null = null;
  if (method === "POST") {
    body = await c.req.text();
    if (body.length > CMS_MAX_BODY) return c.json({ error: "too large", code: "too_large" }, 413);
    if (!body) body = "{}";
  }
  try {
    const auth = { bearer: s.accessToken };
    await siteAccess(c.env, org, site, auth);
    return await cmsCall(c.env, site, auth, method, path, url.search, body);
  } catch (e) {
    return studioFail(c, e);
  }
});
