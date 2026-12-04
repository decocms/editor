/**
 * A Hono app with the hosted CMS routes over in-memory buckets and tables,
 * for the route and lifecycle tests.
 *
 * Vendored from decocms/studio cfb1d11 `apps/api/src/api/routes/cms-test-app.ts`. deco Editor: Studio's gates are
 * a stub `gate` (the editor's Worker asks Studio for them over HTTP; its own tests are test/cms/direct.test.ts), so
 * the caller's plan, project scope, org block and API key permissions are not modelled here.
 */

import { Hono } from "hono";
import { type CmsEnv, createCmsRoutes } from "../../src/cms/studio/routes-cms";
import type { StudioContext } from "../../src/cms/studio/shared";
import { viaOf } from "../../src/cms/studio/via";
import { memoryDraftTable } from "./cms-test-helpers";
import { memoryDeliveryStore } from "./hosted-test-helpers";

const ORG = "org_1";

export interface CmsTestCaller {
  userId: string | null;
  method?: StudioContext["auth"]["method"];
  onBehalfOf?: boolean;
  /** The organizations the caller is admitted to (default: `ORG`). */
  orgs?: string[];
}

export function cmsTestApp(
  options: {
    configured?: boolean;
    sites?: Record<string, string>;
    /** The project `org_sites` links each site to (default: acme to p1). */
    siteProjects?: Record<string, string>;
  } = {},
) {
  const delivery = memoryDeliveryStore();
  const table = memoryDraftTable();
  const project = {
    id: "p1",
    organization_id: ORG,
    metadata: {
      previewServerUrl: "https://Preview.Acme.com/x",
      blocksV8: true,
    } as Record<string, unknown>,
  };
  const sites = options.sites ?? { acme: ORG };
  const siteProjects = options.siteProjects ?? { acme: "p1" };
  let caller: CmsTestCaller = { userId: "usr_ana", method: "session" };
  const app = new Hono<CmsEnv>();
  // Mounted as app.ts mounts it, at /api/cms (tests call /cms).
  app.route(
    "/cms",
    createCmsRoutes({
      buckets: () =>
        options.configured === false
          ? null
          : { store: delivery.store, purge: delivery.purge },
      draftTable: () => table,
      siteDomains: async () => ["www.acme.com"],
      gate: async (c) => {
        if (!caller.userId) return c.json({ error: "Unauthorized" }, 401);
        const slug = c.req.param("site") ?? "";
        const organizationId = Object.hasOwn(sites, slug) ? sites[slug]! : null;
        if (!organizationId || !(caller.orgs ?? [ORG]).includes(organizationId)) {
          return c.json({ error: "Site not found", code: "site_not_found" }, 404);
        }
        return {
          organizationId,
          site: slug,
          project: siteProjects[slug] === project.id ? { id: project.id, metadata: project.metadata } : null,
          userId: caller.userId,
          via: viaOf({ method: caller.method, onBehalfOf: caller.onBehalfOf }),
        };
      },
    }),
  );
  const call = async (
    method: string,
    path: string,
    body?: unknown,
    raw?: string,
  ) => {
    const res = await app.request(`/cms/${path}`, {
      method,
      ...(body !== undefined || raw !== undefined
        ? {
            headers: { "content-type": "application/json" },
            body: raw ?? JSON.stringify(body),
          }
        : {}),
    });
    const text = await res.text();
    let json: unknown = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
    return { status: res.status, body: json as Record<string, any> };
  };
  const rpc = (
    site: string,
    draft: string,
    method: string,
    params: unknown = {},
  ) =>
    call("POST", `${site}/drafts/${encodeURIComponent(draft)}/rpc`, {
      jsonrpc: "2.0",
      id: 1,
      method,
      params,
    });
  return {
    app,
    delivery,
    table,
    project,
    call,
    rpc,
    as: (next: CmsTestCaller) => {
      caller = next;
    },
  };
}
