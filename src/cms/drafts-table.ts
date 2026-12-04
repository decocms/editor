// The site's drafts index, in the SQLite of its Durable Object (`CmsSite`, one per site): Studio's `drafts` table for
// the sites this editor owns (Gimenes, 2026-12-04: no Postgres write). The bucket is public, so the list of draft slugs
// cannot live there; KV cannot make a name unique under a race. Each row also has the draft's display name and color
// (`label`, `color`), which Studio kept in the project's `metadata.releases`. `meta.owner_org` is the organization that
// wrote first: a site that another organization claims later does not get these drafts (src/cms/site-object.ts).
import type { CmsDraftRow, CmsVia, DraftStoragePort } from "./studio/shared";

/** The part of `SqlStorage` this file uses (tests pass `bun:sqlite` through the same shape). Every statement is read to the end (`toArray`). */
export interface Sql {
  exec<T extends Record<string, SqlStorageValue>>(query: string, ...bindings: unknown[]): { toArray(): T[] };
}

/** A draft row with its display name and color (null when nobody named it). */
export interface DraftIndexRow extends CmsDraftRow {
  label: string | null;
  color: string | null;
}

/** Studio's draft colors (the palette of its version switcher). */
export const LABEL_COLORS = ["orange", "violet", "blue", "pink", "amber", "teal"] as const;

/** A label change (`PATCH drafts/:name`), or null when the body is wrong. Unknown keys are refused. */
export function parseLabelPatch(body: unknown): { label?: string; color?: string } | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const out: { label?: string; color?: string } = {};
  for (const [k, v] of Object.entries(body)) {
    if (k === "label" && typeof v === "string" && v.trim() && v.trim().length <= 80) out.label = v.trim();
    else if (k === "color" && typeof v === "string" && (LABEL_COLORS as readonly string[]).includes(v)) out.color = v;
    else return null;
  }
  return out.label !== undefined || out.color !== undefined ? out : null;
}

const VIAS: ReadonlySet<string> = new Set<CmsVia>(["studio", "cli", "token", "studio-agent"]);

type Row = { name: string; slug: string; created_by: string; via: string; created_at: string; label: string | null; color: string | null };

export interface DraftsTable extends DraftStoragePort {
  list(site: string): Promise<DraftIndexRow[]>;
  /** Set a draft's label and/or color; null when there is no such draft. */
  setLabel(site: string, name: string, patch: { label?: string; color?: string }): DraftIndexRow | null;
  /**
   * The organization that owns this site's drafts: the first one to ask is recorded. False when another one is.
   */
  claimOwner(org: string): boolean;
}

export function migrate(sql: Sql) {
  sql.exec(
    `CREATE TABLE IF NOT EXISTS drafts (name TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, created_by TEXT NOT NULL, via TEXT NOT NULL, created_at TEXT NOT NULL, label TEXT, color TEXT)`,
  ).toArray();
  sql.exec(`CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`).toArray();
}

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
  });
  const get = (site: string, name: string) => {
    const [r] = sql.exec<Row>(`SELECT * FROM drafts WHERE name = ?`, name).toArray();
    return r ? toRow(site, r) : null;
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
      return sql.exec<{ name: string }>(`DELETE FROM drafts WHERE name = ? RETURNING name`, name).toArray().length > 0;
    },
    setLabel(site, name, patch) {
      const [r] = sql
        .exec<Row>(
          `UPDATE drafts SET label = COALESCE(?, label), color = COALESCE(?, color) WHERE name = ? RETURNING *`,
          patch.label ?? null,
          patch.color ?? null,
          name,
        )
        .toArray();
      return r ? toRow(site, r) : null;
    },
    claimOwner(org) {
      sql.exec(`INSERT INTO meta (key, value) VALUES ('owner_org', ?) ON CONFLICT(key) DO NOTHING`, org).toArray();
      const [r] = sql.exec<{ value: string }>(`SELECT value FROM meta WHERE key = 'owner_org'`).toArray();
      return r?.value === org;
    },
  };
}
