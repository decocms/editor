// JSON API of the standalone app (cookie session). The MCP app reaches the same data through /mcp tools instead.
import { Hono } from "hono";
import { currentSession } from "./auth";
import type { Env } from "./env";
import { organizations, projects, siteAccess, StudioError } from "./studio";

export const api = new Hono<{ Bindings: Env }>();

api.use("*", async (c, next) => {
  c.header("cache-control", "no-store");
  await next();
});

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
    return c.json({ sites: all.filter((p) => p.site && p.blocksV8) });
  } catch (e) {
    const status = e instanceof StudioError ? e.status : 502;
    return c.json({ error: "studio", status }, status === 401 || status === 403 || status === 404 ? status : 502);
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
    const status = e instanceof StudioError ? e.status : 502;
    return c.json({ error: "studio", status }, status === 401 || status === 403 || status === 404 ? status : 502);
  }
});
