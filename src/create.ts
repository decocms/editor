// Create an organization or a site (a Studio project with `metadata.siteSlug`), and link an existing project as a
// site, as the person, through the same Studio management tools Studio's own app calls (`/api/:org/mcp/self`). Studio
// applies its own permission checks; nothing here widens them.
//
// - ORGANIZATION_CREATE (Studio apps/api/src/tools/organization/create.ts): the caller becomes the owner. Studio's access
//   check needs the caller's role in the org of the path, so it is called through an org the person is in (an owner or
//   admin passes). A person in no org has no such path: the org-less `/mcp/self` is tried, which Studio refuses today.
// - COLLECTION_VIRTUAL_MCP_CREATE (apps/api/src/tools/virtual/create.ts) with `metadata.siteSlug`: the slug is set once,
//   here, and Studio links it to the project (org_sites).
// - COLLECTION_VIRTUAL_MCP_UPDATE (apps/api/src/tools/virtual/update.ts): Studio refuses to set a slug on an existing
//   project unless it is the project's title as a slug (site-slug-guard.ts), so "Link site" works for those only.
import type { Env } from "./env";
import { organizations, projects, selfTool, selfToolAt, StudioError, toProject, type Organization, type Project, type StudioAuth } from "./studio";
import { ORG_SLUG_MAX, SITE_SLUG_MAX, slugify, uniqueSlug, validSlug } from "./slug";

export const NAME_MAX = 255;

/** A name as the person typed it, trimmed; null when empty or over NAME_MAX. */
export const cleanName = (v: unknown): string | null => {
  const name = typeof v === "string" ? v.trim() : "";
  return name && name.length <= NAME_MAX ? name : null;
};

/** The slug for `name` (or the one asked for), unique among `taken`. Throws a 400 when nothing usable is left. */
function baseSlug(name: string, asked: unknown, max: number): string {
  const base = asked === undefined || asked === null || asked === "" ? slugify(name, max) : String(asked);
  if (!validSlug(base, max)) throw new StudioError(400, `The name must have letters or digits (a slug of at most ${max} characters: a-z, 0-9 and dashes).`);
  return base;
}

/** Studio refused the slug because another org already has it (the slug is global). */
const slugTaken = (e: unknown) => e instanceof StudioError && e.status === 400 && /slug|already exists|taken/i.test(e.message);

/** A new organization named `name`; the person becomes its owner. On a slug another org has, the next free suffix is tried. */
export async function createOrganization(env: Env, auth: StudioAuth, input: { name: string; slug?: unknown }, f: typeof fetch = fetch): Promise<Organization> {
  const mine = await organizations(env, auth);
  const taken = new Set(mine.map((o) => o.slug));
  const base = baseSlug(input.name, input.slug, ORG_SLUG_MAX);
  // Studio checks ORGANIZATION_CREATE against the role in the path's org: try the person's orgs (an owner or admin passes).
  const paths = mine.length ? mine.slice(0, 3).map((o) => `/api/${encodeURIComponent(o.slug)}/mcp/self`) : ["/mcp/self"];
  let slug = uniqueSlug(base, taken, ORG_SLUG_MAX);
  for (let attempt = 0; attempt < 5; attempt++) {
    for (const [i, path] of paths.entries()) {
      try {
        const out = (await selfToolAt(env, path, auth, "ORGANIZATION_CREATE", { name: input.name, slug }, f)) as Partial<Organization>;
        if (typeof out?.id !== "string" || typeof out.slug !== "string") throw new StudioError(502, "Studio answered no organization.");
        return { id: out.id, slug: out.slug, name: out.name ?? input.name, logo: out.logo ?? null };
      } catch (e) {
        // Refused through this org: try the next one (the last refusal is the answer).
        if (e instanceof StudioError && e.status === 403 && i < paths.length - 1) continue;
        if (!slugTaken(e)) throw e;
        break;
      }
    }
    taken.add(slug);
    slug = uniqueSlug(base, taken, ORG_SLUG_MAX);
  }
  throw new StudioError(400, "Could not find a free slug for this organization: pick another name.");
}

/** The slugs a new site of the org must not take: its sites', and its older projects' titles (Studio reads those as slugs). */
const takenSites = (all: Project[]) => all.flatMap((p) => (p.site ? [p.site] : [slugify(p.title, SITE_SLUG_MAX)]).filter(Boolean));

/** A new site of `org`: a Studio project named `name` whose `metadata.siteSlug` is derived from it (`-2`, `-3`… on collision). */
export async function createSite(env: Env, org: string, auth: StudioAuth, input: { name: string; slug?: unknown }, f: typeof fetch = fetch): Promise<Project & { site: string }> {
  const slug = uniqueSlug(baseSlug(input.name, input.slug, SITE_SLUG_MAX), takenSites(await projects(env, org, auth, f)), SITE_SLUG_MAX);
  const out = (await selfTool(env, org, auth, "COLLECTION_VIRTUAL_MCP_CREATE", { data: { title: input.name, connections: [], metadata: { siteSlug: slug } } }, f)) as { item?: unknown };
  const project = toProject(out?.item);
  if (!project) throw new StudioError(502, "Studio answered no project.");
  return { ...project, site: project.site ?? slug };
}

/** The slug "Link site" would give a project: its title as a slug, unique among the org's other sites. */
export const linkSlugFor = (project: Project, all: Project[]) =>
  uniqueSlug(slugify(project.title, SITE_SLUG_MAX), all.filter((p) => p.id !== project.id && p.site).map((p) => p.site!), SITE_SLUG_MAX);

/** Links an existing project of `org` as a site: saves `metadata.siteSlug` derived from its title. */
export async function linkSite(env: Env, org: string, auth: StudioAuth, projectId: string, f: typeof fetch = fetch): Promise<Project & { site: string }> {
  const all = await projects(env, org, auth, f);
  const project = all.find((p) => p.id === projectId);
  if (!project) throw new StudioError(404, "Project not found in this organization.");
  if (project.site) return { ...project, site: project.site };
  const slug = linkSlugFor(project, all);
  if (!validSlug(slug, SITE_SLUG_MAX) || !slug) throw new StudioError(400, "The project's name has no letters or digits to make a site slug from: rename it in deco Studio.");
  const out = (await selfTool(env, org, auth, "COLLECTION_VIRTUAL_MCP_UPDATE", { id: projectId, data: { metadata: { siteSlug: slug } } }, f)) as { item?: unknown };
  const saved = toProject(out?.item);
  return { ...(saved ?? project), site: saved?.site ?? slug };
}

/** Projects of the org with no site slug, for the pickers' "Link site" (nothing is written by listing them). */
export const unlinked = (all: Project[]) => all.filter((p) => !p.site).map((p) => ({ id: p.id, title: p.title, icon: p.icon, suggested: linkSlugFor(p, all) }));
