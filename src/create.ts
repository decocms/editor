// Create an organization or a site (a Studio project with `metadata.siteSlug`), and give the org's projects that have
// no site slug one, as the person, through the same Studio management tools Studio's own app calls
// (`/api/:org/mcp/self`). Studio applies its own permission checks; nothing here widens them.
//
// Slugs are never asked of the person: they come from the name. Site and org slugs are global (across orgs and
// deco.cx), so a slug that is taken gets `-` and 6 random a-z0-9 (src/slug.ts), up to SUFFIX_TRIES times.
//
// - ORGANIZATION_CREATE (Studio apps/api/src/tools/organization/create.ts): any signed-in person; the caller becomes the
//   owner. Called through an org the person is in, or the org-less `/mcp/self` for a person in none.
// - SITE_SLUG_CHECK (apps/api/src/tools/organization/site-slug-check.ts): whether a site slug is free, read-only.
// - COLLECTION_VIRTUAL_MCP_CREATE (apps/api/src/tools/virtual/create.ts) with `metadata.siteSlug`: Studio links the slug
//   to the new project (org_sites).
// - COLLECTION_VIRTUAL_MCP_UPDATE (apps/api/src/tools/virtual/update.ts) with `metadata.siteSlug`, on a project that has
//   none: Studio claims and links it, or refuses a slug that is taken (and writes nothing).
import type { Env } from "./env";
import { organizations, selfTool, selfToolAt, StudioError, toProject, type Organization, type Project, type StudioAuth } from "./studio";
import { ORG_SLUG_MAX, randomSuffix, SITE_SLUG_MAX, slugify, suffixedSlug } from "./slug";

export const NAME_MAX = 255;
/** Suffixed slugs tried after the plain one is taken. */
export const SUFFIX_TRIES = 3;
/** Projects with no site slug given one per listing (the rest on later listings): bounds the listing's extra calls. */
export const AUTO_SLUGS_PER_LIST = 3;

/** A name as the person typed it, trimmed; null when empty or over NAME_MAX. */
export const cleanName = (v: unknown): string | null => {
  const name = typeof v === "string" ? v.trim() : "";
  return name && name.length <= NAME_MAX ? name : null;
};

/** The slugs to try for `name`: its slug (or, with no letter or digit in it, a suffixed `fallback`), then suffixed ones. */
function* slugsFor(name: string, max: number, fallback: string, rand: () => string): Generator<string> {
  const base = slugify(name, max);
  yield base || suffixedSlug(fallback, max, rand());
  for (let i = 0; i < SUFFIX_TRIES; i++) yield suffixedSlug(base || fallback, max, rand());
}

/** Studio refused the slug because it is taken (or reserved): another one may pass. */
const slugRefused = (e: unknown) => e instanceof StudioError && e.status !== 401 && e.status !== 403 && /slug|already exists|taken|reserved/i.test(e.message);

/** A new organization named `name`; the person becomes its owner. A slug that is taken gets a random suffix. */
export async function createOrganization(env: Env, auth: StudioAuth, input: { name: string }, f: typeof fetch = fetch, rand: () => string = randomSuffix): Promise<Organization> {
  const mine = await organizations(env, auth);
  const path = mine[0] ? `/api/${encodeURIComponent(mine[0].slug)}/mcp/self` : "/mcp/self";
  let last: unknown = null;
  for (const slug of slugsFor(input.name, ORG_SLUG_MAX, "org", rand)) {
    if (mine.some((o) => o.slug === slug)) continue;
    try {
      const out = (await selfToolAt(env, path, auth, "ORGANIZATION_CREATE", { name: input.name, slug }, f)) as Partial<Organization>;
      if (typeof out?.id !== "string" || typeof out.slug !== "string") throw new StudioError(502, "Studio answered no organization.");
      return { id: out.id, slug: out.slug, name: out.name ?? input.name, logo: out.logo ?? null };
    } catch (e) {
      if (!slugRefused(e)) throw e;
      last = e;
    }
  }
  throw last instanceof StudioError ? last : new StudioError(409, "Could not find a free slug for this organization.");
}

/** Whether `slug` is free for a new site of `org` (Studio's SITE_SLUG_CHECK); null when Studio can't say (an older Studio). */
export async function siteSlugFree(env: Env, org: string, auth: StudioAuth, slug: string, f: typeof fetch = fetch): Promise<boolean | null> {
  try {
    const out = (await selfTool(env, org, auth, "SITE_SLUG_CHECK", { slug }, f)) as { available?: unknown };
    return typeof out?.available === "boolean" ? out.available : null;
  } catch (e) {
    if (e instanceof StudioError && e.status === 401) throw e;
    return null;
  }
}

/** The first free slug for a site named `name` (not in `taken`, free in Studio when it can say). */
async function freeSiteSlug(env: Env, org: string, auth: StudioAuth, name: string, taken: Set<string>, f: typeof fetch, rand: () => string, skip = new Set<string>()): Promise<string> {
  for (const slug of slugsFor(name, SITE_SLUG_MAX, "site", rand)) {
    if (taken.has(slug) || skip.has(slug)) continue;
    if ((await siteSlugFree(env, org, auth, slug, f)) !== false) return slug;
  }
  throw new StudioError(409, "Could not find a free site slug for this name.");
}

/** A new site of `org`: a Studio project named `name` whose `metadata.siteSlug` comes from the name. */
export async function createSite(env: Env, org: string, auth: StudioAuth, input: { name: string }, all: Project[], f: typeof fetch = fetch, rand: () => string = randomSuffix): Promise<Project & { site: string }> {
  const taken = new Set(all.flatMap((p) => (p.site ? [p.site] : [])));
  const slug = await freeSiteSlug(env, org, auth, input.name, taken, f, rand);
  const out = (await selfTool(env, org, auth, "COLLECTION_VIRTUAL_MCP_CREATE", { data: { title: input.name, connections: [], metadata: { siteSlug: slug } } }, f)) as { item?: unknown };
  const project = toProject(out?.item);
  if (!project) throw new StudioError(502, "Studio answered no project.");
  return { ...project, site: project.site ?? slug };
}

/**
 * Gives `project` (which has no site slug) one from its title, saved in Studio. A slug Studio says is taken (another
 * org got it since the check) gets the next suffix, SUFFIX_TRIES times at most.
 */
export async function assignSiteSlug(env: Env, org: string, auth: StudioAuth, project: Project, taken: Set<string>, f: typeof fetch = fetch, rand: () => string = randomSuffix): Promise<Project & { site: string }> {
  const refused = new Set<string>();
  let last: unknown = null;
  for (let attempt = 0; attempt <= SUFFIX_TRIES; attempt++) {
    const slug = await freeSiteSlug(env, org, auth, project.title, taken, f, rand, refused);
    try {
      const out = (await selfTool(env, org, auth, "COLLECTION_VIRTUAL_MCP_UPDATE", { id: project.id, data: { metadata: { siteSlug: slug } } }, f)) as { item?: unknown };
      const saved = toProject(out?.item);
      return { ...(saved ?? project), site: saved?.site ?? slug };
    } catch (e) {
      if (!(e instanceof StudioError && /taken/i.test(e.message))) throw e;
      refused.add(slug);
      last = e;
    }
  }
  throw last;
}

/**
 * The org's projects, AUTO_SLUGS_PER_LIST of those with no site slug given one (assignSiteSlug), so every project is
 * a site with no action from the person. A project that fails keeps no slug (logged) and is tried again on a later
 * listing; the listing itself never fails over it.
 */
export async function withSiteSlugs(env: Env, org: string, auth: StudioAuth, all: Project[], f: typeof fetch = fetch, rand: () => string = randomSuffix): Promise<Project[]> {
  const missing = all.filter((p) => !p.site).slice(0, AUTO_SLUGS_PER_LIST);
  if (!missing.length) return all;
  const taken = new Set(all.flatMap((p) => (p.site ? [p.site] : [])));
  const done = new Map<string, Project>();
  // One at a time: two projects with the same title then don't race for the same slug.
  for (const project of missing) {
    try {
      const site = await assignSiteSlug(env, org, auth, project, taken, f, rand);
      taken.add(site.site);
      done.set(project.id, site);
    } catch (e) {
      console.warn(JSON.stringify({ event: "site.slug_auto_failed", org, project: project.id, error: e instanceof Error ? e.message : String(e) }));
    }
  }
  return all.map((p) => done.get(p.id) ?? p);
}
