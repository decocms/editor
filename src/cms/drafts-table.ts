// The site's drafts index, in the SQLite of its Durable Object (`CmsSite`, one per site): Studio's `drafts` table for
// the sites this editor owns (Gimenes, 2026-12-04: no Postgres write). The bucket is public, so the list of draft slugs
// cannot live there; KV cannot make a name unique under a race. Each row also has the draft's display name and color
// (`label`, `color`), which Studio kept in the project's `metadata.releases`. `meta.owner_org` is the organization (`id:<Studio
// id>`, or `slug:<slug>` from before) that wrote first: a site that another organization claims later does not get these drafts, nor reads them
// (src/cms/site-object.ts). `meta.settings` holds the site's settings, which this editor owns (imported once from the
// Studio project; Gimenes, 2026-12-05).
import { cleanSiteUrl } from "./settings";
import type { CmsDraftRow, CmsVia, DraftStoragePort } from "./studio/shared";

/** The part of `SqlStorage` this file uses (tests pass `bun:sqlite` through the same shape). Every statement is read to the end (`toArray`). */
export interface Sql {
  exec<T extends Record<string, SqlStorageValue>>(query: string, ...bindings: unknown[]): { toArray(): T[] };
}

/**
 * A draft row with its display name and color (null when nobody named it), its own preview address and schema flag.
 * `trustHost`: the host of `previewServerUrl` goes into latest.json's `previewHosts` (false: never; the site trusts it
 * in its own code, as a dev server that accepts drafts on any host does).
 */
export interface DraftIndexRow extends CmsDraftRow {
  label: string | null;
  color: string | null;
  previewServerUrl: string | null;
  ownSchema: boolean;
  trustHost: boolean;
}

/**
 * A draft change (`PATCH drafts/:name`): label, color, and the draft's preview address (null: back to the site's).
 * `trustHost` false keeps the address's host out of latest.json; a new address without it, or null, sets it back to true.
 */
export interface DraftPatch {
  label?: string;
  color?: string;
  previewServerUrl?: string | null;
  trustHost?: boolean;
}

/** Studio's draft colors (the palette of its version switcher). */
export const LABEL_COLORS = ["orange", "violet", "blue", "pink", "amber", "teal"] as const;

/**
 * A draft change (`PATCH drafts/:name`), or null when the body is wrong. Unknown keys are refused. `previewServerUrl`
 * is an http(s) address kept as its origin; null (or "") resets the draft to the site's preview address.
 */
export function parseLabelPatch(body: unknown): DraftPatch | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const out: DraftPatch = {};
  for (const [k, v] of Object.entries(body)) {
    if (k === "label" && typeof v === "string" && v.trim() && v.trim().length <= 80) out.label = v.trim();
    else if (k === "color" && typeof v === "string" && (LABEL_COLORS as readonly string[]).includes(v)) out.color = v;
    else if (k === "previewServerUrl") {
      const url = cleanSiteUrl(v);
      if (url === undefined) return null;
      out.previewServerUrl = url;
    } else if (k === "trustHost" && typeof v === "boolean") out.trustHost = v;
    else return null;
  }
  return Object.keys(out).length ? out : null;
}

const VIAS: ReadonlySet<string> = new Set<CmsVia>(["studio", "cli", "token", "studio-agent", "editor"]);

type Row = {
  name: string;
  slug: string;
  created_by: string;
  via: string;
  created_at: string;
  label: string | null;
  color: string | null;
  preview_url: string | null;
  own_schema: number | null;
  trust_host: number | null;
};

export interface DraftsTable extends DraftStoragePort {
  list(site: string): Promise<DraftIndexRow[]>;
  /** Set a draft's label, color and/or preview address; null when there is no such draft. */
  setLabel(site: string, name: string, patch: DraftPatch): DraftIndexRow | null;
  /**
   * The hosts of the drafts' own preview addresses (trusted for `__draft`, as the site's preview server is), except the
   * drafts whose `trustHost` is false.
   */
  draftPreviewHosts(): string[];
  /**
   * The hosts that a draft's address added to latest.json, now or before. One that no draft has any more is removed
   * from the list; a host that was in the list for another reason is never here.
   */
  addedDraftHosts(): string[];
  /** Record the drafts' hosts that `live` (the live `previewHosts`) does not have yet. Call it before the write. */
  noteDraftHosts(live: readonly string[]): void;
  /** Record that the draft has its own schema (`deco schema push --draft`); null when there is no such draft. */
  markOwnSchema(site: string, name: string): DraftIndexRow | null;
  /**
   * Is `owner` (the token's organization) the one that owns this site's drafts? See `checkOwner` below. `write` claims
   * an unowned site and upgrades an owner recorded by slug.
   */
  checkOwner(owner: { id: string; slug: string; projectId: string | null }, write: boolean): OwnerCheck;
  /** Is `site` the site this object serves? The first call records it; another name is refused. */
  checkSite(site: string): boolean;
  /**
   * Take in a draft that Studio's `drafts` table lists and this index does not (its files are already in the bucket,
   * under the same slug): the row as Studio has it, with its name and color. Null when the name or the slug is taken
   * here, or the slug was deleted here before (the index's own draft wins).
   */
  adopt(row: CmsDraftRow & Partial<Pick<DraftIndexRow, "label" | "color">>): DraftIndexRow | null;
  /** The slugs of drafts deleted here: a Studio draft with one of them is not listed again. */
  dismissed(): string[];
  /** Hosts that a past preview server or production address added to releases (no longer trusted once changed). */
  retiredHosts(): string[];
  saveRetiredHosts(hosts: string[]): void;
  /** The site's settings, or null before the first import. */
  settings(): SiteSettingsRecord | null;
  saveSettings(settings: SiteSettingsRecord): void;
}

/** The site's settings as this object keeps them. */
export interface SiteSettingsRecord {
  /** The site's address, where drafts preview (an http(s) origin). */
  previewServerUrl: string | null;
  /** The deco.cx production address (an http(s) origin); the preview falls back to it. */
  productionUrl: string | null;
  /** "Instant preview (experimental)". */
  fastPreviewInPlace: boolean;
  /** `studio`: imported once from the Studio project; `editor`: changed here since. */
  source: "studio" | "editor" | "default";
  updatedAt: string;
  updatedBy: string | null;
}

export type OwnerCheck = { ok: true; event?: "claimed" | "upgraded" | "typed" } | { ok: false };

/**
 * The owner as stored: `id:<Studio org id>` or `slug:<org slug>` (before the token carried the id, the editor recorded
 * the org's id, or its slug when the project was unknown). An untyped value is either.
 */
function parseOwner(raw: string): { kind: "id" | "slug" | "untyped"; value: string } {
  if (raw.startsWith("id:")) return { kind: "id", value: raw.slice(3) };
  if (raw.startsWith("slug:")) return { kind: "slug", value: raw.slice(5) };
  return { kind: "untyped", value: raw };
}

/** The hosts of the drafts' own preview addresses, without the drafts that keep their host out (`trust_host` 0). */
function draftPreviewHosts(sql: Sql): string[] {
  const rows = sql.exec<{ preview_url: string }>(`SELECT DISTINCT preview_url FROM drafts WHERE preview_url IS NOT NULL AND trust_host = 1`).toArray();
  return rows.flatMap((r) => {
    try {
      return [new URL(r.preview_url).host];
    } catch {
      return [];
    }
  });
}

export function migrate(sql: Sql) {
  sql.exec(
    `CREATE TABLE IF NOT EXISTS drafts (name TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, created_by TEXT NOT NULL, via TEXT NOT NULL, created_at TEXT NOT NULL, label TEXT, color TEXT)`,
  ).toArray();
  // Added later: the draft's own preview address and schema flag. SQLite has no ADD COLUMN IF NOT EXISTS.
  const cols = new Set(sql.exec<{ name: string }>(`PRAGMA table_info(drafts)`).toArray().map((c) => c.name));
  if (!cols.has("preview_url")) sql.exec(`ALTER TABLE drafts ADD COLUMN preview_url TEXT`).toArray();
  if (!cols.has("own_schema")) sql.exec(`ALTER TABLE drafts ADD COLUMN own_schema INTEGER NOT NULL DEFAULT 0`).toArray();
  // Added later: 0 keeps the host of the draft's address out of latest.json (a coding session's dev server).
  if (!cols.has("trust_host")) sql.exec(`ALTER TABLE drafts ADD COLUMN trust_host INTEGER NOT NULL DEFAULT 1`).toArray();
  sql.exec(`CREATE TABLE IF NOT EXISTS dismissed (slug TEXT PRIMARY KEY)`).toArray();
  sql.exec(`CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`).toArray();
  // Added later: the hosts that drafts added to latest.json. A publish may have added the ones of now already.
  sql.exec(`INSERT INTO meta (key, value) VALUES ('draft_hosts', ?) ON CONFLICT(key) DO NOTHING`, JSON.stringify(draftPreviewHosts(sql))).toArray();
}

/** The most hosts `addedDraftHosts` keeps (each deploy of a pull request is one); the oldest go first. */
const MAX_ADDED_HOSTS = 2000;

export function draftsTable(sql: Sql, now: () => Date = () => new Date()): DraftsTable {
  const toRow = (site: string, r: Row): DraftIndexRow => ({
    site,
    name: r.name,
    slug: r.slug,
    createdBy: r.created_by,
    via: (VIAS.has(r.via) ? r.via : "studio") as CmsVia,
    createdAt: r.created_at,
    label: r.label,
    color: r.color,
    previewServerUrl: r.preview_url ?? null,
    ownSchema: r.own_schema === 1,
    trustHost: r.trust_host !== 0,
  });
  const get = (site: string, name: string) => {
    const [r] = sql.exec<Row>(`SELECT * FROM drafts WHERE name = ?`, name).toArray();
    return r ? toRow(site, r) : null;
  };
  /** The string list of a `meta` key; empty when there is none (or it is unreadable). */
  const hostList = (key: string): string[] => {
    const [r] = sql.exec<{ value: string }>(`SELECT value FROM meta WHERE key = ?`, key).toArray();
    try {
      const v = r ? (JSON.parse(r.value) as unknown) : [];
      return Array.isArray(v) ? v.filter((h): h is string => typeof h === "string") : [];
    } catch {
      return [];
    }
  };
  return {
    async list(site) {
      return sql.exec<Row>(`SELECT * FROM drafts ORDER BY created_at DESC, name`).toArray().map((r) => toRow(site, r));
    },
    async get(site, name) {
      return get(site, name);
    },
    async insertIfAbsent(row) {
      if (!VIAS.has(row.via)) throw new Error(`invalid via: ${row.via}`);
      const [inserted] = sql
        .exec<Row>(
          `INSERT INTO drafts (name, slug, created_by, via, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(name) DO NOTHING RETURNING *`,
          row.name,
          row.slug,
          row.createdBy,
          row.via,
          now().toISOString(),
        )
        .toArray();
      if (inserted) return { row: toRow(row.site, inserted), created: true };
      const existing = get(row.site, row.name);
      if (!existing) throw new Error(`draft ${row.name}: neither inserted nor found`);
      return { row: existing, created: false };
    },
    async delete(_site, name) {
      const gone = sql.exec<{ slug: string }>(`DELETE FROM drafts WHERE name = ? RETURNING slug`, name).toArray();
      for (const r of gone) sql.exec(`INSERT INTO dismissed (slug) VALUES (?) ON CONFLICT DO NOTHING`, r.slug).toArray();
      return gone.length > 0;
    },
    adopt(row) {
      if (!VIAS.has(row.via)) return null;
      if (sql.exec(`SELECT slug FROM dismissed WHERE slug = ?`, row.slug).toArray().length) return null;
      const [r] = sql
        .exec<Row>(
          `INSERT INTO drafts (name, slug, created_by, via, created_at, label, color) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING *`,
          row.name,
          row.slug,
          row.createdBy,
          row.via,
          row.createdAt,
          row.label ?? null,
          row.color ?? null,
        )
        .toArray();
      return r ? toRow(row.site, r) : null;
    },
    dismissed() {
      return sql.exec<{ slug: string }>(`SELECT slug FROM dismissed`).toArray().map((r) => r.slug);
    },
    setLabel(site, name, patch) {
      // `previewServerUrl` null clears the draft's address: only a key that is present changes it. `trust_host`: an
      // address takes `trustHost` when it is sent; without it, the same address keeps the flag (sending it again must not
      // list an untrusted host) and a different one takes the default, 1; null sets it back to 1; `trustHost` alone
      // changes it only on a draft that has an address.
      const setPreview = patch.previewServerUrl !== undefined ? 1 : 0;
      const url = patch.previewServerUrl ?? null;
      const trust = patch.trustHost === false ? 0 : 1;
      const setTrust = patch.trustHost !== undefined ? 1 : 0;
      const [r] = sql
        .exec<Row>(
          `UPDATE drafts SET label = COALESCE(?, label), color = COALESCE(?, color),
             trust_host = CASE WHEN ? = 1 THEN (CASE WHEN ? IS NULL THEN 1 WHEN ? = 1 THEN ? WHEN preview_url = ? THEN trust_host ELSE 1 END)
               WHEN ? = 1 AND preview_url IS NOT NULL THEN ? ELSE trust_host END,
             preview_url = CASE WHEN ? = 1 THEN ? ELSE preview_url END
           WHERE name = ? RETURNING *`,
          patch.label ?? null,
          patch.color ?? null,
          setPreview,
          url,
          setTrust,
          trust,
          url,
          setTrust,
          trust,
          setPreview,
          url,
          name,
        )
        .toArray();
      return r ? toRow(site, r) : null;
    },
    draftPreviewHosts: () => draftPreviewHosts(sql),
    addedDraftHosts: () => hostList("draft_hosts"),
    noteDraftHosts(live) {
      const kept = hostList("draft_hosts");
      const added = draftPreviewHosts(sql).filter((h) => !kept.includes(h) && !live.includes(h));
      if (!added.length) return;
      sql.exec(`INSERT INTO meta (key, value) VALUES ('draft_hosts', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, JSON.stringify([...kept, ...added].slice(-MAX_ADDED_HOSTS))).toArray();
    },
    markOwnSchema(site, name) {
      const [r] = sql.exec<Row>(`UPDATE drafts SET own_schema = 1 WHERE name = ? RETURNING *`, name).toArray();
      return r ? toRow(site, r) : null;
    },
    checkOwner(owner, write) {
      if (!owner.id) return { ok: false };
      const meta = (key: string) => sql.exec<{ value: string }>(`SELECT value FROM meta WHERE key = ?`, key).toArray()[0]?.value ?? null;
      const set = (key: string, value: string) => sql.exec(`INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, key, value).toArray();
      const raw = meta("owner_org");
      if (raw === null) {
        if (!write) return { ok: true };
        sql.exec(`INSERT INTO meta (key, value) VALUES ('owner_org', ?) ON CONFLICT(key) DO NOTHING`, `id:${owner.id}`).toArray();
        if (owner.projectId) sql.exec(`INSERT INTO meta (key, value) VALUES ('owner_project', ?) ON CONFLICT(key) DO NOTHING`, owner.projectId).toArray();
        // A concurrent first write may have won: read it back.
        const now = parseOwner(meta("owner_org") ?? "");
        return now.kind === "id" && now.value === owner.id ? { ok: true, event: "claimed" } : { ok: false };
      }
      const stored = parseOwner(raw);
      if (stored.kind !== "slug" && stored.value === owner.id) {
        if (stored.kind === "untyped" && write) {
          set("owner_org", `id:${owner.id}`);
          return { ok: true, event: "typed" };
        }
        return { ok: true };
      }
      if (stored.kind === "id") return { ok: false };
      // An owner recorded by slug (typed, or an untyped value that is not this org's id). Studio slugs are lowercase; an
      // old value may not be. A slug can move to another org after a rename, so a slug owner matches only when the
      // token's org has that slug AND names this site's project (project ids are unique across orgs) when one was
      // recorded; the upgrade to the id happens only on a write, and is logged.
      if (stored.value.toLowerCase() !== owner.slug.toLowerCase()) return { ok: false };
      const project = meta("owner_project");
      if (project !== null && project !== owner.projectId) return { ok: false };
      if (!write) return { ok: true };
      if (!owner.projectId) return { ok: false };
      set("owner_org", `id:${owner.id}`);
      if (project === null) set("owner_project", owner.projectId);
      return { ok: true, event: "upgraded" };
    },
    checkSite(site) {
      sql.exec(`INSERT INTO meta (key, value) VALUES ('site', ?) ON CONFLICT(key) DO NOTHING`, site).toArray();
      const [r] = sql.exec<{ value: string }>(`SELECT value FROM meta WHERE key = 'site'`).toArray();
      return r?.value === site;
    },
    retiredHosts: () => hostList("retired_hosts"),
    saveRetiredHosts(hosts) {
      sql.exec(`INSERT INTO meta (key, value) VALUES ('retired_hosts', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, JSON.stringify([...new Set(hosts)].sort())).toArray();
    },
    settings() {
      const [r] = sql.exec<{ value: string }>(`SELECT value FROM meta WHERE key = 'settings'`).toArray();
      if (!r) return null;
      try {
        return JSON.parse(r.value) as SiteSettingsRecord;
      } catch {
        return null;
      }
    },
    saveSettings(settings) {
      sql.exec(`INSERT INTO meta (key, value) VALUES ('settings', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, JSON.stringify(settings)).toArray();
    },
  };
}
