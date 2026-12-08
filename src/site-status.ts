// The state of each site on the org home (/:org): pending draft changes, the live release, health from Monitoring and
// the next scheduled campaign (Calendar). Read from what the editor already has (the CMS tools and Studio's Monitoring),
// every site in parallel under a cap. Each part is null when it can't be read (no access, no telemetry, a failure):
// the card then leaves that line out.

/** One read: an HTTP status and its JSON body (null when there is none). */
export interface Answer {
  status: number;
  body: unknown;
}

/** How one site is read: a CMS tool (src/cms/tools.ts, structuredContent) and a Monitoring route (src/studio.ts). */
export interface StatusReads {
  tool(name: "list_drafts" | "list_releases" | "content_rpc", args: Record<string, unknown>): Promise<Answer>;
  monitor(path: "site/data", query: Record<string, string>): Promise<Answer>;
}

/** A person as the cards show them: the Studio user's name and email (never the raw id). */
export interface Person {
  name: string | null;
  email: string | null;
  image: string | null;
}

export interface SiteStatus {
  site: string;
  /** Unpublished changes in the site's newest drafts, and who made those drafts. */
  draft: { changes: number; by: Person[] } | null;
  /** The live release: when and by whom. */
  published: { at: string | null; by: Person | null } | null;
  /** The last 24 h: 1 − the 5xx rate, p95 and a level (null with no traffic or no Monitoring). */
  health: { level: "ok" | "warn" | "bad"; availability: number; p95Ms: number | null; requests: number } | null;
  /** The next campaign that starts (Calendar), read through the newest draft (its copy, else the live one). */
  next: { name: string; at: string } | null;
  /** The latest of the publish and the newest draft, for sorting by activity. */
  activityAt: string | null;
}

/** Drafts read for changes (each one round trip, in parallel). */
export const DRAFTS_READ = 3;
/** Sites read at the same time. */
export const SITES_AT_ONCE = 4;
/** Sites per request. */
export const MAX_SITES = 60;

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown) => (typeof v === "string" && v ? v : null);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const later = (a: string | null, b: string | null) => (!a ? b : !b ? a : Date.parse(a) >= Date.parse(b) ? a : b);

/** Health level from the 5xx rate and p95: ok, warn (≥ 1 % or p95 ≥ 1.5 s), bad (≥ 5 % or p95 ≥ 3 s). */
export function healthLevel(errorRate: number, p95Ms: number | null): "ok" | "warn" | "bad" {
  if (errorRate >= 0.05 || (p95Ms ?? 0) >= 3000) return "bad";
  if (errorRate >= 0.01 || (p95Ms ?? 0) >= 1500) return "warn";
  return "ok";
}

/** The campaign that starts next after `now`, from a `campaigns` block (name → { start, end }). */
export function nextCampaign(block: unknown, now = Date.now()): { name: string; at: string } | null {
  let best: { name: string; at: string; t: number } | null = null;
  for (const [name, w] of Object.entries(obj(block) ?? {})) {
    if (name.startsWith("__")) continue;
    const start = str(obj(w)?.start);
    const t = start ? Date.parse(start) : NaN;
    if (Number.isNaN(t) || t <= now) continue;
    if (!best || t < best.t) best = { name, at: start!, t };
  }
  return best && { name: best.name, at: best.at };
}

const settle = async <T>(p: Promise<T>): Promise<T | null> => {
  try {
    return await p;
  } catch {
    return null;
  }
};

/** Studio's `ORGANIZATION_MEMBER_LIST` answer as user id → person. */
export function peopleOf(members: unknown): Map<string, Person> {
  const out = new Map<string, Person>();
  const list = obj(members)?.members;
  if (!Array.isArray(list)) return out;
  for (const m of list.map(obj)) {
    const u = obj(m?.user);
    const id = str(u?.id) ?? str(m?.userId);
    if (id) out.set(id, { name: str(u?.name), email: str(u?.email), image: str(u?.image) });
  }
  return out;
}

/** An author (a Studio user id, or an email in older records) as a person; null when it can't be named. */
export function personOf(author: string | null, people: Map<string, Person>): Person | null {
  if (!author) return null;
  const known = people.get(author);
  if (known && (known.name || known.email)) return known;
  if (author.includes("@")) return [...people.values()].find((p) => p.email === author) ?? { name: null, email: author, image: null };
  return null;
}

/** The state of one site. Never throws: a part that fails is null. `people` names the authors (user id → person). */
export async function siteStatus(site: string, reads: StatusReads, now = Date.now(), people: () => Promise<Map<string, Person>> = async () => new Map()): Promise<SiteStatus> {
  const [drafts, releases, monitor] = await Promise.all([
    settle(reads.tool("list_drafts", {})),
    settle(reads.tool("list_releases", {})),
    settle(reads.monitor("site/data", { view: "summary", range: "24h" })),
  ]);

  let published: SiteStatus["published"] = null;
  let publishedBy: string | null = null;
  if (releases && releases.status < 400) {
    const b = obj(releases.body);
    const live = str(b?.live);
    const rows = Array.isArray(b?.revisions) ? (b.revisions as unknown[]).map(obj) : [];
    const row = rows.find((r) => r && live && r.id === live) ?? rows.find((r) => r?.status === "current") ?? null;
    const meta = obj(row?.meta);
    if (row) {
      published = { at: str(row.date) ?? str(meta?.publishedAt), by: null };
      publishedBy = str(row.author) ?? str(meta?.author);
    }
  }

  let health: SiteStatus["health"] = null;
  if (monitor && monitor.status < 400) {
    const cur = obj(obj(monitor.body)?.current);
    const requests = num(cur?.requests) ?? 0;
    const errorRate = num(cur?.errorRate);
    if (cur && requests > 0 && errorRate !== null) {
      const p95Ms = num(cur.p95Ms);
      health = { level: healthLevel(errorRate, p95Ms), availability: 1 - errorRate, p95Ms, requests };
    }
  }

  let draft: SiteStatus["draft"] = null;
  let next: SiteStatus["next"] = null;
  let newestDraft: string | null = null;
  const authors: string[] = [];
  const rows = drafts && drafts.status < 400 ? obj(drafts.body)?.drafts : null;
  if (Array.isArray(rows)) {
    const list = rows
      .map(obj)
      .filter((r): r is Record<string, unknown> => !!r && !!str(r.name))
      .sort((a, b) => (Date.parse(str(b.createdAt) ?? "") || 0) - (Date.parse(str(a.createdAt) ?? "") || 0))
      .slice(0, DRAFTS_READ);
    newestDraft = str(list[0]?.createdAt);
    const answers = await Promise.all(
      list.map((d, i) =>
        settle(
          reads.tool("content_rpc", {
            draft: d.name,
            // The newest draft also reads the campaigns block (the draft's copy, else the live one).
            calls: i === 0 ? [{ method: "changes.list" }, { method: "cms.blocks", params: { names: ["campaigns"] } }] : [{ method: "changes.list" }],
          }),
        ),
      ),
    );
    let changes = 0;
    let read = false;
    const by = new Set<string>();
    answers.forEach((a, i) => {
      if (!a || a.status >= 400) return;
      const results = obj(a.body)?.results;
      if (!Array.isArray(results)) return;
      const c = obj(obj(obj(results[0])?.result)?.changes);
      if (c) {
        read = true;
        const n = Object.keys(c).length;
        changes += n;
        const who = str(list[i]!.createdBy);
        if (n && who) by.add(who);
      }
      if (i === 0) next = nextCampaign(obj(obj(obj(results[1])?.result)?.blocks)?.campaigns, now);
    });
    if (read) draft = { changes, by: [] };
    authors.push(...by);
  }

  // Name the authors (one member list per request, shared by every site).
  if (publishedBy || authors.length) {
    const map = (await settle(people())) ?? new Map<string, Person>();
    if (published) published.by = personOf(publishedBy, map);
    if (draft) draft.by = authors.map((a) => personOf(a, map)).filter((p): p is Person => !!p);
  }

  return { site, draft, published, health, next, activityAt: later(published?.at ?? null, newestDraft) };
}

/** Run `fn` over `items`, at most `cap` at a time, keeping the order. */
export async function mapCapped<T, R>(items: readonly T[], cap: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let i = 0;
  const worker = async () => {
    while (i < items.length) {
      const k = i++;
      out[k] = await fn(items[k]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(cap, items.length) }, worker));
  return out;
}
