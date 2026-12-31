// The hosted CMS of the sites this editor owns: every route of `/api/cms/:site/*` that Studio's editor uses (drafts,
// the content JSON-RPC, publish, releases, rollback, plus `PATCH drafts/:name` for a draft's label, and the site's
// settings), served by the site's Durable Object (./site-object.ts) with Studio's own route code over the delivery
// bucket and a drafts index in the object's SQLite. Nothing is written to Studio's Postgres (Gimenes, 2026-12-04).
//
// The Worker verified the person's app token from deco Studio before it calls this file (src/app-token.ts, src/studio.ts
// `cmsCall`): this file makes no call to Studio. Publish and rollback also trust the token alone (Gimenes, 2026-12-05).
// It forwards the request to the object with what the token proved (`x-editor-ctx`): the user, the organization's id,
// the project id and the settings to import once.
import type { AppAccess, Perm } from "../app-token";
import { PERMS } from "../app-token";
import type { Env } from "../env";
import { CTX_HEADER, type EditorContext } from "./site-object";
import { createR2DeliveryStore } from "./r2-store";
import { MalformedObjectError, readLatest } from "./studio/cms-release";
import { cachedReleaseChanges } from "./release-changes";
import { REVISION_ID } from "./names";
import { createDeliveryPurge } from "./studio/delivery-purge";
import { bareEtag, CACHE_SCHEMA, deliveryKeys } from "./studio/delivery-store";
import { viaOf } from "./studio/via";

/** The routes the site's object serves, below `cms/` (method + path), and the permission each one needs. */
const ROUTES: Array<[string, RegExp, Perm]> = [
  ["GET", /^drafts$/, PERMS.read],
  ["POST", /^drafts$/, PERMS.draft],
  ["GET", /^drafts\/[^/]+$/, PERMS.read],
  ["DELETE", /^drafts\/[^/]+$/, PERMS.draft],
  ["PATCH", /^drafts\/[^/]+$/, PERMS.draft],
  ["POST", /^drafts\/[^/]+\/rpc$/, PERMS.draft],
  ["POST", /^drafts\/[^/]+\/publish$/, PERMS.publish],
  ["GET", /^releases$/, PERMS.read],
  ["POST", /^releases\/[^/]+\/rollback$/, PERMS.rollback],
  // Served by the Worker from the bucket (./release-changes.ts), for every v8 site: no object.
  ["GET", /^releases\/[^/]+\/changes$/, PERMS.read],
  ["GET", /^settings$/, PERMS.read],
  ["PATCH", /^settings$/, PERMS.settings],
  ["PUT", /^schema$/, PERMS.draft],
  ["PUT", /^drafts\/[^/]+\/schema$/, PERMS.draft],
];

/** The content protocol's calls that only read a draft: a batch of these alone needs only editor:site.read. */
const READ_RPC = new Set(["schema.get", "cms.index", "cms.blocks", "cms.draft", "blocks.list", "changes.list", "changes.get", "describe"]);

/** Does this `rpc` body only read (every call a known read)? A body that does not parse is not a read. */
export function rpcOnlyReads(body: string | null): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body ?? "null");
  } catch {
    return false;
  }
  const calls = Array.isArray(parsed) ? parsed : [parsed];
  return calls.length > 0 && calls.every((c) => !!c && typeof c === "object" && READ_RPC.has((c as { method?: unknown }).method as string));
}

/**
 * The permission a route needs. A draft's `rpc` with reads only needs editor:site.read, so a person who may only read
 * the site can open its pages and forms (writes still need editor:draft.write).
 */
export const permOf = (method: string, path: string, body?: string | null): Perm | null => {
  const perm = ROUTES.find(([m, re]) => m === method && re.test(path))?.[2] ?? null;
  return perm === PERMS.draft && body !== undefined && /^drafts\/[^/]+\/rpc$/.test(path) && rpcOnlyReads(body) ? PERMS.read : perm;
};

/** Does this editor own the site's drafts and releases (`CMS_EDITOR_SITES`)? The others stay on Studio's routes. */
export function ownsSite(env: Pick<Env, "CMS_EDITOR_SITES">, site: string): boolean {
  const list = (env.CMS_EDITOR_SITES ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return list.includes("*") || list.includes(site);
}

/** Studio's error answer (`{ error, code }`). */
export const fail = (status: number, code: string, error: string) => Response.json({ error, code }, { status, headers: { "cache-control": "no-store" } });

/**
 * The object's context for a verified token. `session`: the call came with the editor's browser session. The editor
 * signs in to Studio with MCP OAuth, like the CLI, so its token's `cred` is `mcpOAuth` too: only the cookie tells them
 * apart.
 */
export function editorContext(access: AppAccess, session = false): EditorContext {
  return {
    userId: access.claims.sub,
    // From the credential: the editor's own session `editor`, an OAuth token `cli`, an API key `token`.
    via: session || access.claims.cred === "session" ? "editor" : viaOf({ method: access.claims.cred }),
    owner: { id: access.claims.org.id, slug: access.claims.org.slug },
    projectId: access.grant.projectId,
    seed: access.grant.settings,
    settingsWriter: access.grant.perms.has(PERMS.settings),
  };
}

const isReleaseRoute = (method: string, path: string) => method === "POST" && (/^drafts\/[^/]+\/publish$/.test(path) || /^releases\/[^/]+\/rollback$/.test(path));

/**
 * One call to an owned site's object. `path` is below `cms/`, URL-encoded; the caller checked `permOf(method, path)`
 * in the token.
 */
export async function directCmsCall(
  env: Env,
  site: string,
  ctx: EditorContext,
  method: string,
  path: string,
  search: string,
  body: string | null,
  internal?: Record<string, string>,
): Promise<Response> {
  // `adopt` is the Worker's own route (src/cms/studio-drafts.ts): no client path reaches it (permOf has no entry).
  const allowed = permOf(method, path) || (internal && method === "POST" && /^drafts\/[^/]+\/adopt$/.test(path));
  if (!allowed) return fail(404, "route_not_allowed", "not allowed");
  if (!env.DELIVERY || !env.CMS_SITE) return fail(503, "storage_unconfigured", "This deco Editor has no binding to the CMS storage (DELIVERY, CMS_SITE).");
  const started = performance.now();
  const ns = env.CMS_SITE;
  const url = `https://cms-site/${encodeURIComponent(site)}/${path}${search}`;
  // Defense in depth: the parsed URL must still name this site and this exact path (no dot segments, no backslashes).
  if (new URL(url).pathname !== `/${encodeURIComponent(site)}/${path}`) return fail(404, "route_not_allowed", "not allowed");
  let res: Response;
  try {
    res = await ns.get(ns.idFromName(site), { locationHint: "enam" }).fetch(url, {
      method,
      headers: { ...internal, [CTX_HEADER]: encodeURIComponent(JSON.stringify(ctx)), ...(body !== null ? { "content-type": "application/json" } : {}) },
      body,
    });
  } catch (e) {
    if (isReleaseRoute(method, path)) return withTiming(await publishUnknown(env, site, e), started, "threw");
    throw e;
  }
  return withTiming(new Response(res.body, { status: res.status, headers: { "content-type": res.headers.get("content-type") ?? "application/json", "cache-control": "no-store" } }), started, res.headers.get("x-do-timing") ?? "");
}

/**
 * A publish or rollback whose object call broke (a deploy or a reset of the object): it may or may not have moved
 * latest.json. Purge it (best effort), read what is live and say so: the client reloads Releases.
 */
async function publishUnknown(env: Env, site: string, error: unknown): Promise<Response> {
  console.error(JSON.stringify({ event: "cms.release.unknown", site, error: error instanceof Error ? error.message : String(error) }));
  await createDeliveryPurge({ zoneId: env.CF_DELIVERY_ZONE_ID, apiToken: env.CF_PURGE_API_TOKEN })
    .purge(deliveryKeys.latest(site))
    .catch(() => {});
  const live = env.DELIVERY ? await readLatest(createR2DeliveryStore(env.DELIVERY), site).catch(() => null) : null;
  return Response.json(
    { error: "The publish was interrupted. Check Releases to see what is live.", code: "publish_unknown", live: live?.latest.revision ?? null },
    { status: 502, headers: { "cache-control": "no-store" } },
  );
}

function withTiming(res: Response, started: number, desc: string): Response {
  const out = new Response(res.body, res);
  out.headers.set("server-timing", `do;desc="${desc.replace(/"/g, "")}";dur=${Math.round(performance.now() - started)}`);
  return out;
}

/** `blocksMajor` of a Blocks v8 schema (Studio's packages/shared/src/blocks-major.ts). */
const BLOCKS_V8_MAJOR = 8;

/**
 * `deco schema push`: replace the site's `schema.json` in the delivery bucket, the key `schema.get` reads
 * (src/cms/studio/cms-storage.ts `readSiteSchema`). As Studio's `PUT /api/cms/:site/schema`, without its "Blocks v8 site"
 * switch: the app token's `editor:draft.write` (Studio's CMS_WRITE) is the only gate (Gimenes, 2026-12-07). The caller
 * checked the token and the size; the body is a JSON object.
 */
export async function pushSchema(env: Env, site: string, body: string | null): Promise<Response> {
  if (!env.DELIVERY) return fail(503, "storage_unconfigured", "This deco Editor has no binding to the CMS storage (DELIVERY).");
  let schema: unknown;
  try {
    schema = JSON.parse(body ?? "");
  } catch {
    return fail(400, "invalid_body", "The schema isn't JSON");
  }
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return fail(400, "invalid_body", "The schema isn't a JSON object");
  const { etag } = await createR2DeliveryStore(env.DELIVERY).putText(deliveryKeys.schema(site), body!, CACHE_SCHEMA);
  const blocksMajor = (schema as { blocksMajor?: unknown }).blocksMajor === BLOCKS_V8_MAJOR ? BLOCKS_V8_MAJOR : null;
  return Response.json({ etag: bareEtag(etag), blocksMajor }, { headers: { "cache-control": "no-store" } });
}

/** `GET releases/:id/changes`: what the release changed from the one before it (./release-changes.ts). The caller
 * checked `editor:site.read` for this site; the id is checked here, as every key is built from it. */
export async function releaseChangesCall(env: Env, site: string, revision: string): Promise<Response> {
  if (!REVISION_ID.test(revision)) return fail(404, "release_not_found", "No such release.");
  if (!env.DELIVERY) return fail(503, "storage_unconfigured", "This deco Editor has no binding to the CMS storage (DELIVERY).");
  try {
    const body = await cachedReleaseChanges(createR2DeliveryStore(env.DELIVERY), site, revision);
    return Response.json(body, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    if (e instanceof MalformedObjectError) return fail(404, "release_not_found", "This release, or the one before it, can't be read.");
    console.warn(JSON.stringify({ event: "cms.release_changes.failed", site, revision, error: e instanceof Error ? e.message : String(e) }));
    return fail(503, "unavailable", "The release's changes can't be read now.");
  }
}
