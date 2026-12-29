// DEPRECATED. Scheduled for removal in the near future: this is the last bridge to Studio's CMS. Studio stays only for
// sign-in, identity and auth, and for orgs and projects (Gimenes, 2026-12-29); every site's drafts, publish, rollback
// and releases are the editor's own (src/cms/direct.ts, src/cms/site-object.ts).
// What it does: with a Studio sign-in, `GET drafts` adds the drafts that Studio's Postgres `drafts` table still lists
// for the site (`GET /api/cms/:site/drafts`, waited for at most STUDIO_LIST_TIMEOUT_MS = 1.5 s), and a route on a draft
// that the site's object answers `draft_not_found` adopts Studio's row into the object, then runs again.
// Removing it entails: deleting this file and its test (test/cms/studio-drafts.test.ts); in src/studio.ts `cmsCall`,
// calling `directCmsCall` directly instead of `withStudioDrafts`; in src/cms/site-object.ts, the STUDIO_DRAFTS_HEADER
// routes (`GET drafts` with `dismissed`, `POST drafts/:name/adopt`); in src/cms/direct.ts, the `adopt` allowance; the
// `dismissed` table in src/cms/drafts-table.ts can stay (harmless) or go in a migration. Drafts still only in Studio's
// table then no longer show in the editor (their files stay in R2): tell the teams to publish or discard them first.
//
// Studio's drafts on a site this editor owns (Gimenes, 2026-12-10): a draft made in Studio's editor before the site
// moved here has its files in the same delivery bucket, under the same slug and format (src/cms/studio/cms-drafts.ts);
// only its row is in Studio's Postgres `drafts` table instead of the site's object (./drafts-table.ts). So:
// - `GET drafts` lists the object's drafts, then Studio's that the object does not have (by name and by slug, and not
//   one deleted here), read with the person's Studio sign-in. Studio slow or failing: the object's list alone.
// - A route on one draft that the object answers 404 `draft_not_found` reads Studio's list again, and when the name is
//   there takes its row in (`adopt`, the slug from Studio's answer, never the client's) with its name and color, then
//   runs again. From then on the draft is the object's: edit, publish, label, delete work as for any other.
// Seamless: the UI does not tell them apart. The object's draft wins any conflict of name or slug.
import type { AppAccess } from "../app-token";
import { PERMS } from "../app-token";
import type { Env } from "../env";
import { authHeaders, selfTool, studioOrigin, StudioError, toProject, type StudioAuth } from "../studio";
import { directCmsCall } from "./direct";
import type { DraftIndexRow } from "./drafts-table";
import { STUDIO_DRAFTS_HEADER, type EditorContext } from "./site-object";
import { isValidDraftName } from "./studio/cms-drafts";
import type { CmsDraftRow } from "./studio/shared";

/** How long the list waits for Studio before it answers with the object's drafts alone. */
export const STUDIO_LIST_TIMEOUT_MS = 1500;
/** On a draft not found here, Studio's list decides whether to adopt: a little more time. */
export const STUDIO_ADOPT_TIMEOUT_MS = 4000;

const SLUG_RE = /^[A-Za-z0-9_-]{22}$/;

export interface DraftLabel {
  branch: string;
  name: string;
  color: string;
}

/** A row of Studio's list. `label` and `color` are null for a draft with no name, and absent in an older Studio. */
interface StudioDraftRow extends CmsDraftRow {
  label?: string | null;
  color?: string | null;
}

export function labelsOf(releases: unknown): DraftLabel[] {
  if (!Array.isArray(releases)) return [];
  return releases.flatMap((r) => {
    const e = r as Record<string, unknown> | null;
    return e && typeof e.branch === "string" && typeof e.name === "string" ? [{ branch: e.branch, name: e.name, color: typeof e.color === "string" ? e.color : "" }] : [];
  });
}

/** The site's project as Studio lists it, with its raw metadata. */
export async function rawProject(env: Env, org: string, site: string, auth: StudioAuth): Promise<{ id: string; metadata: Record<string, unknown> }> {
  const out = (await selfTool(env, org, auth, "COLLECTION_VIRTUAL_MCP_LIST", { limit: 500 })) as { items?: unknown[] };
  const raw = (out.items ?? []).find((r) => toProject(r)?.site === site) as { id: string; metadata?: Record<string, unknown> | null } | undefined;
  if (!raw) throw new StudioError(404, "Site not found in this organization.");
  return { id: raw.id, metadata: raw.metadata ?? {} };
}

/** Studio's `GET /api/cms/:site/drafts` as the person: the raw answer (the caller decides what a failure means). */
export function studioDraftsResponse(env: Env, site: string, auth: StudioAuth, f: typeof fetch = fetch, signal?: AbortSignal): Promise<Response> {
  return f(`${studioOrigin(env)}/api/cms/${encodeURIComponent(site)}/drafts`, { headers: { ...authHeaders(auth), accept: "application/json" }, signal });
}

/** The well-formed rows of Studio's drafts list. */
export function draftRowsOf(body: unknown): StudioDraftRow[] {
  const rows = (body as { drafts?: unknown } | null)?.drafts;
  if (!Array.isArray(rows)) return [];
  return rows.filter(
    (r): r is StudioDraftRow =>
      !!r && typeof r.name === "string" && isValidDraftName(r.name) && typeof r.slug === "string" && SLUG_RE.test(r.slug) && typeof r.createdBy === "string" && typeof r.via === "string" && typeof r.createdAt === "string",
  );
}

/** `p`, or `fallback` after `ms`. */
async function within<T>(p: Promise<T>, ms: number, fallback: () => T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((resolve, reject) => {
    timer = setTimeout(() => {
      try {
        resolve(fallback());
      } catch (e) {
        reject(e);
      }
    }, ms);
  });
  try {
    return await Promise.race([p, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Studio's drafts of the site, or [] when Studio fails or takes longer than `ms`. Never throws. */
export async function studioDrafts(env: Env, site: string, auth: StudioAuth, ms: number, f: typeof fetch = fetch): Promise<StudioDraftRow[]> {
  const read = async () => {
    const res = await studioDraftsResponse(env, site, auth, f, AbortSignal.timeout(ms));
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`HTTP ${res.status}`);
    }
    return draftRowsOf(await res.json());
  };
  try {
    return await within(read(), ms, () => {
      throw new Error(`timeout after ${ms} ms`);
    });
  } catch (e) {
    console.warn(JSON.stringify({ event: "cms.studio_drafts.failed", site, error: e instanceof Error ? e.message : String(e) }));
    return [];
  }
}

/**
 * The labels of Studio's rows: on the rows, or in the project's `metadata.releases` while Studio does not send them.
 * [] when that read fails or takes longer than `ms`. Never throws.
 */
async function studioLabels(rows: StudioDraftRow[], env: Env, org: string, site: string, auth: StudioAuth, ms: number): Promise<DraftLabel[]> {
  if (rows.every((r) => r.label !== undefined)) return labelsOf(rows.map((r) => ({ branch: r.name, name: r.label, color: r.color })));
  return within(rawProject(env, org, site, auth).then((p) => labelsOf(p.metadata.releases), () => []), ms, () => []);
}

/**
 * The object's drafts, then Studio's it lacks: not a name or a slug of the object's, nor a slug deleted here. A draft of
 * Studio's that nobody named here has its name and color from `labels`, also one taken in before `adopt` kept them.
 */
export function mergeDrafts(own: DraftIndexRow[], studio: CmsDraftRow[], dismissed: Iterable<string>, labels: DraftLabel[] = []): DraftIndexRow[] {
  const names = new Set(own.map((r) => r.name));
  const slugs = new Set([...own.map((r) => r.slug), ...dismissed]);
  const studioSlugs = new Set(studio.map((r) => r.slug));
  const all = [...own];
  for (const r of studio) {
    if (names.has(r.name) || slugs.has(r.slug)) continue;
    names.add(r.name);
    slugs.add(r.slug);
    all.push({ site: r.site, name: r.name, slug: r.slug, createdBy: r.createdBy, via: r.via, createdAt: r.createdAt, label: null, color: null, previewServerUrl: null, ownSchema: false });
  }
  return all
    .map((r) => {
      const l = studioSlugs.has(r.slug) ? labels.find((x) => x.branch === r.name) : undefined;
      return l ? { ...r, label: r.label ?? l.name, color: r.color ?? (l.color || null) } : r;
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.name.localeCompare(b.name));
}

/** The draft name of `drafts/<name>[/<action>]`, or null. */
function draftOf(path: string): string | null {
  const m = /^drafts\/([^/]+)(?:\/(rpc|publish|schema))?$/.exec(path);
  if (!m) return null;
  try {
    const name = decodeURIComponent(m[1]!);
    return isValidDraftName(name) ? name : null;
  } catch {
    return null;
  }
}

async function isDraftNotFound(res: Response): Promise<boolean> {
  if (res.status !== 404) return false;
  const body = (await res.clone().json().catch(() => null)) as { code?: unknown } | null;
  return body?.code === "draft_not_found";
}

/**
 * One call to an owned site's object, with Studio's drafts (see the top of this file). `studio` is the person's Studio
 * sign-in; the caller checked the route's permission in `access`.
 */
export async function withStudioDrafts(
  env: Env,
  org: string,
  site: string,
  access: AppAccess,
  ctx: EditorContext,
  studio: StudioAuth,
  method: string,
  path: string,
  search: string,
  body: string | null,
): Promise<Response> {
  const internal = { [STUDIO_DRAFTS_HEADER]: "1" };
  if (method === "GET" && path === "drafts") {
    const studioRows = studioDrafts(env, site, studio, STUDIO_LIST_TIMEOUT_MS);
    const labels = studioRows.then((rows) => studioLabels(rows, env, org, site, studio, STUDIO_LIST_TIMEOUT_MS));
    const res = await directCmsCall(env, site, ctx, method, path, search, body, internal);
    if (!res.ok) return res;
    const text = await res.text();
    let own: { drafts?: DraftIndexRow[]; dismissed?: string[] } | null = null;
    try {
      own = JSON.parse(text);
    } catch {}
    if (!own || !Array.isArray(own.drafts)) return new Response(text, res);
    const drafts = mergeDrafts(own.drafts, await studioRows, Array.isArray(own.dismissed) ? own.dismissed : [], await labels);
    const out = Response.json({ drafts }, { headers: { "cache-control": "no-store" } });
    const timing = res.headers.get("server-timing");
    if (timing) out.headers.set("server-timing", timing);
    return out;
  }
  const res = await directCmsCall(env, site, ctx, method, path, search, body);
  const name = draftOf(path);
  // Adopting writes the object's index: it needs editor:draft.write, whatever the route.
  if (!name || !access.grant.perms.has(PERMS.draft) || !(await isDraftNotFound(res))) return res;
  const row = (await studioDrafts(env, site, studio, STUDIO_ADOPT_TIMEOUT_MS)).find((r) => r.name === name);
  if (!row) return res;
  const label = (await studioLabels([row], env, org, site, studio, STUDIO_ADOPT_TIMEOUT_MS)).find((l) => l.branch === name);
  const adopted = await directCmsCall(
    env,
    site,
    ctx,
    "POST",
    `drafts/${encodeURIComponent(name)}/adopt`,
    "",
    JSON.stringify({ slug: row.slug, createdBy: row.createdBy, via: row.via, createdAt: row.createdAt, label: label?.name ?? null, color: label?.color || null }),
    internal,
  );
  await adopted.body?.cancel();
  // 409: taken meanwhile (another request adopted it, or the name or slug is the object's): the retry answers that.
  if (!adopted.ok && adopted.status !== 409) return res;
  await res.body?.cancel();
  return directCmsCall(env, site, ctx, method, path, search, body);
}
