/**
 * The hosted CMS's Studio API, keyed by site (contract §4). The only writer
 * to the delivery and record buckets; Studio's editor, the `deco` CLI and
 * agents all call it. No route here reads a repository or calls GitHub.
 *
 *   GET    /api/cms/:site/drafts                      list (the drafts table)
 *   POST   /api/cms/:site/drafts                      create, idempotent { name }
 *   GET    /api/cms/:site/drafts/:name                resolve (slug, ETag, preview link)
 *   DELETE /api/cms/:site/drafts/:name                discard (files, index, then row)
 *   POST   /api/cms/:site/drafts/:name/rpc            content protocol + cms.index / cms.blocks
 *                                                    + cms.draft (the draft resource, after the batch)
 *   POST   /api/cms/:site/drafts/:name/publish        publish { message? }
 *   GET    /api/cms/:site/releases?cursor=            Releases, 50 revisions a page
 *   POST   /api/cms/:site/releases/:revision/rollback rollback / roll-forward { message? }
 *   PUT    /api/cms/:site/schema                      `deco schema push`
 *   GET    /api/cms/:site/site-tokens                 list
 *   POST   /api/cms/:site/site-tokens                 issue (shown once)
 *
 * The path names no organization: `org_sites` (slug is its key) resolves
 * the site's. Every route runs, in order (§4.1): an authenticated caller
 * (401); the site and the caller's admission to its organization (404,
 * the same answer for an unknown site and for one the caller can't reach,
 * so existence doesn't leak); the caller's project scope over the site's
 * project (403 `project_not_allowed`, `isProjectAllowed`); the route's
 * `CMS_READ` / `CMS_WRITE` / `CMS_SITE_TOKEN_ISSUE` permission (403
 * `forbidden`, `ctx.access.check`); the `cms` plan
 * gate on that organization (403, failing open); a blocked organization's
 * writes (403 `org_blocked`); then a configured delivery bucket (503). No
 * repository binding. Only the schema push reads the project's "Blocks v8
 * site" switch (409 `not_blocks_v8_site` while it is off), and nothing here
 * writes it. A draft name travels
 * `encodeURIComponent`-encoded (`/` as `%2F`).
 *
 * deco Editor (see ./README.md): `gates()` takes its verdict from an injected
 * `options.gate` (the editor's Worker asks Studio for each check over HTTP,
 * src/cms/direct.ts); the routes `PUT schema` and `site-tokens` are removed
 * (they stay Studio's). The rest is Studio's file.
 */

import { createContentHandler } from "@decocms/blocks-npm/protocol/server";
import { StorageUnavailableError } from "@decocms/blocks-npm/protocol";
import { resolvePreviewServerUrl } from "./shared";
import { type Context, Hono } from "hono";
import { createMiddleware } from "hono/factory";
import {
  type CmsDrafts,
  createCmsDrafts,
  type DraftState,
  draftResource,
  draftToken,
  isValidDraftName,
} from "./cms-drafts";
import {
  NotPublishedError,
  ProductionMovedError,
  PublishConflictError,
  ReleaseUnknownError,
  publishCmsDraft,
  RevisionNotFoundError,
  RevisionTooLargeError,
  rollbackToRevision,
} from "./cms-publish";
import { type LatestObject, MalformedObjectError, readLatest } from "./cms-release";
import { InvalidCursorError, listCmsReleases } from "./cms-releases";
import { applyNamesOf, dispatchCmsRpc } from "./cms-rpc";
import { createCmsStorage } from "./cms-storage";
import type { DeliveryPurge } from "./delivery-purge";
import {
  type DeliveryStore,
  DeliveryUnavailableError,
} from "./delivery-store";
import {
  type SiteDomainsReader,
  sitePreviewHosts,
} from "./preview-hosts";
import { isRevisionId } from "./revision-id";
import { refuseUnguardedSave, saveRequestBody } from "./save-guards";
import type { CmsVia, DraftStoragePort } from "./shared";

/** deco Editor: Studio's Hono env, with no Studio context. */
type Env = { Variables: Record<string, never> };

export interface CmsSite {
  organizationId: string;
  site: string;
  /** The project `org_sites` links to the site, if any. */
  project: { id: string; metadata: Record<string, unknown> | null } | null;
  /**
   * deco Editor: the site's own preview settings (the site's object owns them). They win over the project's metadata,
   * and they hold without a linked Studio project.
   */
  settings?: { previewServerUrl: string | null; productionUrl: string | null } | null;
  userId: string;
  via: CmsVia;
}

export interface Buckets {
  store: DeliveryStore;
  purge: DeliveryPurge;
}

export type CmsEnv = Env & {
  Variables: Env["Variables"] & {
    cmsSite: CmsSite;
    buckets: Buckets;
    drafts: CmsDrafts;
  };
};

export interface CmsRoutesOptions {
  /** The buckets and edge purge (tests pass in-memory ones). */
  buckets?: () => Buckets | null;
  /** The drafts table (deco Editor: the site's Durable Object; tests pass one in memory). */
  draftTable: (c: Context<CmsEnv>) => DraftStoragePort;
  /** The site's deco.cx domains, for its preview hosts (tests pass a fake; deco Editor: always injected). */
  siteDomains: SiteDomainsReader;
  /**
   * deco Editor: the caller's checks, already decided (Studio answered each one
   * on this request): the site's context, or the refusal to answer.
   */
  gate: (c: Context<CmsEnv>) => Promise<CmsSite | Response>;
}

function defaultBuckets(): Buckets | null {
  // deco Editor: no settings; the buckets are always injected.
  return null;
}

function fail(
  c: Context<CmsEnv>,
  status: 400 | 401 | 403 | 404 | 409 | 413 | 500 | 503,
  code: string,
  error: string,
) {
  return c.json({ error, code }, status);
}

/** The origin of the site's preview server, or null when it has none. */
function previewOrigin(site: CmsSite): string | null {
  const url = resolvePreviewServerUrl(
    (site.settings ?? site.project?.metadata) as Parameters<
      typeof resolvePreviewServerUrl
    >[0],
  );
  if (!url) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

function cmsError(c: Context<CmsEnv>, err: unknown) {
  // deco Editor addition: the write of latest.json has no sure end (as `publishUnknown` in ../direct.ts).
  if (err instanceof ReleaseUnknownError) {
    console.error("cms: a release may or may not be live", { error: err.message });
    return c.json({ error: "The publish was interrupted. Check Releases to see what is live.", code: "publish_unknown" }, 502);
  }
  // deco Editor addition: the draft would overwrite a change on live (see PublishConflictError).
  if (err instanceof PublishConflictError) {
    return c.json(
      { error: err.message, code: "publish_conflict", data: { conflicts: err.conflicts } },
      409,
    );
  }
  if (err instanceof ProductionMovedError) {
    return fail(c, 409, "production_moved", "production moved, try again");
  }
  if (err instanceof NotPublishedError) {
    return fail(
      c,
      409,
      "not_published",
      "The site has no published release yet; publish a draft first",
    );
  }
  if (err instanceof RevisionNotFoundError) {
    return fail(c, 404, "revision_not_found", "Revision not found");
  }
  if (err instanceof RevisionTooLargeError) {
    return fail(c, 413, "too_large", err.message);
  }
  if (err instanceof InvalidCursorError) {
    return fail(c, 400, "invalid_body", "Invalid cursor");
  }
  if (err instanceof MalformedObjectError) {
    console.error("cms: malformed delivery object", { error: err.message });
    return fail(c, 500, "malformed", err.message);
  }
  if (
    err instanceof DeliveryUnavailableError ||
    err instanceof StorageUnavailableError
  ) {
    console.warn("cms: delivery bucket unavailable", { error: err.message });
    return fail(
      c,
      503,
      "unavailable",
      "The CMS storage is unavailable; try again",
    );
  }
  const message = err instanceof Error ? err.message : String(err);
  console.error("cms: request failed", { error: message });
  // deco Editor: the details stay in the log, not in the answer.
  return fail(c, 500, "internal", "The CMS request failed; try again.");
}

/**
 * deco Editor: what Studio's gates do after its checks (§4.1 ends with the
 * 503), with the checks' verdict from `options.gate`.
 */
function gates(options: CmsRoutesOptions) {
  return createMiddleware<CmsEnv>(async (c, next) => {
    const verdict = await options.gate(c);
    if (verdict instanceof Response) return verdict;
    const buckets = (options.buckets ?? defaultBuckets)();
    if (!buckets) {
      return fail(
        c,
        503,
        "hosted_delivery_unconfigured",
        "hosted delivery not configured",
      );
    }
    c.set("cmsSite", verdict);
    c.set("buckets", buckets);
    c.set(
      "drafts",
      createCmsDrafts({
        table: options.draftTable(c),
        store: buckets.store,
      }),
    );
    return next();
  });
}

function draftNameParam(c: Context<CmsEnv>): string | null {
  const name = c.req.param("name");
  return isValidDraftName(name) ? name : null;
}

function publishDeps(c: Context<CmsEnv>, options: CmsRoutesOptions) {
  const site = c.get("cmsSite");
  const { store, purge } = c.get("buckets");
  return {
    store,
    purge,
    site: site.site,
    // deco Editor: read in each attempt, not once before the publish, over
    // the attempt's read of latest.json.
    previewHosts: (live: LatestObject) =>
      sitePreviewHosts({
        site: site.site,
        metadata: site.settings ?? site.project?.metadata,
        domains: options.siteDomains,
        live,
      }),
    author: site.userId,
    via: site.via,
  };
}

async function messageOf(c: Context<CmsEnv>): Promise<string> {
  const body = (await c.req.json().catch(() => ({}))) as { message?: unknown };
  return typeof body.message === "string" ? body.message : "";
}

/** The request without `Accept-Encoding`: the route reads the handler's answers. */
function uncompressed(request: Request): Request {
  const headers = new Headers(request.headers);
  headers.delete("accept-encoding");
  return new Request(request, { headers });
}

/** A draft's pointer version: the `draftToken` over the live revision. */
async function tokenOf(c: Context<CmsEnv>, state: DraftState) {
  const live = await readLatest(c.get("buckets").store, c.get("cmsSite").site);
  return draftToken(live?.latest.revision ?? null, state);
}

export function createCmsRoutes(options: CmsRoutesOptions) {
  const app = new Hono<CmsEnv>();
  app.use("/:site", gates(options));
  app.use("/:site/*", gates(options));

  app.get("/:site/drafts", async (c) => {
    try {
      const drafts = await c.get("drafts").list(c.get("cmsSite").site);
      return c.json({ drafts }, 200, { "Cache-Control": "no-store" });
    } catch (err) {
      return cmsError(c, err);
    }
  });

  app.post("/:site/drafts", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { name?: unknown };
    if (!isValidDraftName(body.name)) {
      return fail(c, 400, "invalid_draft_name", "Invalid draft name");
    }
    const site = c.get("cmsSite");
    try {
      const { row, created, state } = await c
        .get("drafts")
        .ensure(site.site, body.name, { userId: site.userId, via: site.via });
      const token = await tokenOf(c, state);
      return c.json(
        {
          ...draftResource(row, state.index.etag, token, previewOrigin(site)),
          created,
        },
        200,
        {
          "Cache-Control": "no-store",
        },
      );
    } catch (err) {
      return cmsError(c, err);
    }
  });

  app.get("/:site/drafts/:name", async (c) => {
    const name = draftNameParam(c);
    const site = c.get("cmsSite");
    if (!name) return fail(c, 404, "draft_not_found", "Draft not found");
    try {
      const found = await c.get("drafts").resolve(site.site, name);
      if (!found) return fail(c, 404, "draft_not_found", "Draft not found");
      const token = await tokenOf(c, found.state);
      return c.json(
        draftResource(
          found.row,
          found.state.index.etag,
          token,
          previewOrigin(site),
        ),
        200,
        {
          "Cache-Control": "no-store",
        },
      );
    } catch (err) {
      return cmsError(c, err);
    }
  });

  app.delete("/:site/drafts/:name", async (c) => {
    const name = draftNameParam(c);
    if (!name) return fail(c, 404, "draft_not_found", "Draft not found");
    try {
      const discarded = await c
        .get("drafts")
        .discard(c.get("cmsSite").site, name);
      if (!discarded) return fail(c, 404, "draft_not_found", "Draft not found");
      return c.json({ discarded: true });
    } catch (err) {
      return cmsError(c, err);
    }
  });

  app.post("/:site/drafts/:name/rpc", async (c) => {
    const name = draftNameParam(c);
    const site = c.get("cmsSite");
    if (!name) return fail(c, 404, "draft_not_found", "Draft not found");
    let row: Awaited<ReturnType<DraftStoragePort["get"]>>;
    try {
      row = await c.get("drafts").row(site.site, name);
    } catch (err) {
      return cmsError(c, err);
    }
    if (!row) return fail(c, 404, "draft_not_found", "Draft not found");
    // Every block a save touches carries its precondition (the draft rule).
    const body = await saveRequestBody(c.req.raw);
    const unguarded = refuseUnguardedSave(body, "draft");
    if (unguarded) return unguarded;
    const { store } = c.get("buckets");
    const storage = createCmsStorage({
      store,
      site: site.site,
      slug: row.slug,
      userId: site.userId,
      via: site.via,
      applyNames: applyNamesOf(body),
      ownSchema: row.ownSchema === true,
    });
    // deco Editor addition: the draft's own preview address wins over the site's (the row is already read).
    const origin = row.previewServerUrl ?? previewOrigin(site);
    const onError = (error: unknown) =>
      console.error("cms content protocol: internal error", {
        site: site.site,
        error: error instanceof Error ? error.message : String(error),
      });
    const handler = createContentHandler(storage, {
      server: { name: "studio-cms", version: "1" },
      // All or nothing per file write: a lost race answers Unavailable.
      maxCommitAttempts: 1,
      bodyCacheBytes: 0,
      preview: origin ? { url: origin } : null,
      onError,
    });
    const request = uncompressed(c.req.raw);
    // Not JSON, or over the size limit: the handler answers it whole.
    if (body === undefined) return handler(request);
    // `cms.draft`: what `GET drafts/:name` answers, read after the batch's
    // earlier calls, so a save asks for its new preview pointer in the same
    // request instead of a second one through the gates.
    const draftOf = async () => {
      const { etag, token } = await storage.pointerState();
      return draftResource(row, etag, token, origin);
    };
    return dispatchCmsRpc(storage, handler, request, body, onError, draftOf);
  });

  app.post("/:site/drafts/:name/publish", async (c) => {
    const name = draftNameParam(c);
    const site = c.get("cmsSite");
    if (!name) return fail(c, 404, "draft_not_found", "Draft not found");
    try {
      const row = await c.get("drafts").row(site.site, name);
      if (!row) return fail(c, 404, "draft_not_found", "Draft not found");
      const result = await publishCmsDraft(
        publishDeps(c, options),
        { name, slug: row.slug },
        await messageOf(c),
      );
      return c.json(result);
    } catch (err) {
      return cmsError(c, err);
    }
  });

  app.get("/:site/releases", async (c) => {
    try {
      const page = await listCmsReleases(
        c.get("buckets").store,
        c.get("cmsSite").site,
        c.req.query("cursor") ?? null,
      );
      return c.json(page, 200, { "Cache-Control": "no-store" });
    } catch (err) {
      return cmsError(c, err);
    }
  });

  app.post("/:site/releases/:revision/rollback", async (c) => {
    const revision = c.req.param("revision");
    if (!isRevisionId(revision)) {
      return fail(c, 404, "revision_not_found", "Revision not found");
    }
    try {
      return c.json(
        await rollbackToRevision(
          publishDeps(c, options),
          revision,
          await messageOf(c),
        ),
      );
    } catch (err) {
      return cmsError(c, err);
    }
  });

  return app;
}
