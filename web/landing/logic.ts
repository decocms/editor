import { tr } from "@/i18n/use-t.ts";
// The home at `/`: the pure parts (search, recent sites, the first-run wizard's step), kept apart from React so tests
// can read them.

export interface LandingOrg {
  slug: string;
  name: string;
}

export interface LandingSite {
  id: string;
  title: string;
  site: string | null;
  url?: string | null;
}

export type SearchHit = { kind: "org"; org: LandingOrg } | { kind: "site"; org: LandingOrg; site: LandingSite };

/** At most this many hits are listed. */
export const SEARCH_MAX = 50;

/**
 * The orgs and sites that match `query` (case-insensitive substring of a name, slug or address). An org's name
 * matching also lists its sites. Orgs come first, then sites in the order of `orgs`. An empty query lists everything.
 * Orgs whose sites are not loaded yet only match by themselves.
 */
export function searchHits(query: string, orgs: LandingOrg[], sitesByOrg: ReadonlyMap<string, LandingSite[]>): SearchHit[] {
  const q = query.trim().toLowerCase();
  const has = (s: string | null | undefined) => !q || !!s?.toLowerCase().includes(q);
  const orgHit = (o: LandingOrg) => has(o.name) || has(o.slug);
  const out: SearchHit[] = orgs.filter(orgHit).map((org) => ({ kind: "org", org }));
  for (const org of orgs) {
    const all = orgHit(org);
    for (const site of sitesByOrg.get(org.slug) ?? []) if (all || has(site.title) || has(site.site) || has(site.url)) out.push({ kind: "site", org, site });
  }
  return out.slice(0, SEARCH_MAX);
}

/** Runs `fn` on every item with at most `limit` running at once; each result goes to `onEach` as it settles. */
export async function eachLimited<T>(items: T[], limit: number, fn: (item: T) => Promise<unknown>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++]!;
      await fn(item).catch(() => {});
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/** Org site lists the search reads at once. */
export const SEARCH_PARALLEL = 4;

// ---- Recent sites (this browser only) ----

export interface RecentSite {
  org: string;
  site: string;
  title: string;
  /** Epoch ms of the last open. */
  at: number;
}

export const RECENT_KEY = "editor.recent";
export const RECENT_MAX = 8;

/** `list` with `entry` moved (or added) to the front, without repeats, at most RECENT_MAX long. */
export function withRecent(list: RecentSite[], entry: RecentSite): RecentSite[] {
  return [entry, ...list.filter((r) => r.org !== entry.org || r.site !== entry.site)].slice(0, RECENT_MAX);
}

/** The recent sites stored in `storage`; [] when missing or not readable. */
export function readRecent(storage: Pick<Storage, "getItem"> = localStorage): RecentSite[] {
  try {
    const v = JSON.parse(storage.getItem(RECENT_KEY) ?? "[]") as unknown;
    if (!Array.isArray(v)) return [];
    return v.filter((r): r is RecentSite => !!r && typeof r.org === "string" && typeof r.site === "string" && typeof r.at === "number").map((r) => ({ ...r, title: typeof r.title === "string" ? r.title : r.site }));
  } catch {
    return [];
  }
}

export function rememberRecent(entry: RecentSite, storage: Pick<Storage, "getItem" | "setItem"> = localStorage) {
  try {
    storage.setItem(RECENT_KEY, JSON.stringify(withRecent(readRecent(storage), entry)));
  } catch {
    // Storage full or blocked: recents are a convenience.
  }
}

// ---- First run ----

/** 1 create the org · 2 create the site · 3 connect the repo (push the schema) · 4 open the editor. */
export type WizardStep = 1 | 2 | 3 | 4;
export const WIZARD_STEPS = ["wizard.organization", "wizard.site", "wizard.connectRepo", "wizard.openEditor"] as const;

/**
 * The step to show, from what exists: no org → 1; the org has no site → 2; the site has no schema (or it is not known
 * yet) → 3; otherwise 4. `sites` is the number of sites in the wizard's org, null while loading (stays on 2 only when
 * known to be 0; while loading, the step of the stored site wins).
 */
export function wizardStep(s: { orgs: number; sites: number | null; site: string | null; schema: "present" | "missing" | "unknown" }): WizardStep {
  if (s.orgs === 0) return 1;
  if (!s.site && (s.sites ?? 0) === 0) return 2;
  if (s.schema !== "present") return 3;
  return 4;
}

/** The first run in progress: the org (and site) it created, so it resumes after a reload. */
export interface Onboarding {
  org: string | null;
  site: string | null;
}
export const ONBOARDING_KEY = "editor.onboarding";

export function readOnboarding(storage: Pick<Storage, "getItem"> = localStorage): Onboarding | null {
  try {
    const v = JSON.parse(storage.getItem(ONBOARDING_KEY) ?? "null") as Partial<Onboarding> | null;
    if (!v || typeof v !== "object") return null;
    return { org: typeof v.org === "string" ? v.org : null, site: typeof v.site === "string" ? v.site : null };
  } catch {
    return null;
  }
}

export function writeOnboarding(v: Onboarding | null, storage: Pick<Storage, "setItem" | "removeItem"> = localStorage) {
  try {
    if (v) storage.setItem(ONBOARDING_KEY, JSON.stringify(v));
    else storage.removeItem(ONBOARDING_KEY);
  } catch {
    // ignore
  }
}

/** "Good morning" etc. by the local hour, then the first name when known. */
export function greeting(name: string | null, hour = new Date().getHours()): string {
  const part = tr(hour < 5 ? "home.hi" : hour < 12 ? "home.goodMorning" : hour < 18 ? "home.goodAfternoon" : "home.goodEvening");
  const first = name?.trim().split(/\s+/)[0];
  return first ? `${part}, ${first}` : part;
}

// ---- The org / site selector (web/selector.tsx) ----

/**
 * An org's projects for its page: the sites (a site slug, `metadata.siteSlug` in Studio) first, in their order, and the
 * projects with no site slug yet apart, behind "Show more (N)".
 */
export function splitSites<T extends { site: string | null }>(items: T[]): { sites: T[]; more: T[] } {
  return { sites: items.filter((s) => !!s.site), more: items.filter((s) => !s.site) };
}

export type SwitcherOption<O, S> =
  | { kind: "recent"; key: string; recent: RecentSite }
  | { kind: "org"; key: string; org: O }
  | { kind: "site"; key: string; org: string; site: S };

/**
 * The switcher popover's one list, in order: the recent sites (only with no query, at most `maxRecent`, in known
 * orgs), the sites of `org` (sites with a slug first), then the orgs. A query filters each group by name, slug or
 * address (case-insensitive substring); recents also match by title.
 */
export function switcherOptions<O extends LandingOrg, S extends LandingSite>(
  query: string,
  { orgs, org, sites, recent, maxRecent = 4 }: { orgs: O[]; org: string | null; sites: S[] | undefined; recent: RecentSite[]; maxRecent?: number },
): SwitcherOption<O, S>[] {
  const q = query.trim().toLowerCase();
  const has = (s: string | null | undefined) => !q || !!s?.toLowerCase().includes(q);
  const known = new Set(orgs.map((o) => o.slug));
  const out: SwitcherOption<O, S>[] = [];
  if (!q)
    for (const r of recent.filter((r) => known.has(r.org)).slice(0, maxRecent)) out.push({ kind: "recent", key: `r:${r.org}/${r.site}`, recent: r });
  if (org) {
    const { sites: withSlug, more } = splitSites(sites ?? []);
    // No query: only the sites with a site slug. A query searches every project, those with no slug too.
    for (const s of q ? [...withSlug, ...more] : withSlug) if (has(s.title) || has(s.site) || has(s.url)) out.push({ kind: "site", key: `s:${org}/${s.id}`, org, site: s });
  }
  for (const o of orgs) if (has(o.name) || has(o.slug)) out.push({ kind: "org", key: `o:${o.slug}`, org: o });
  return out;
}
