// The entries column of Content, kept cheap for sites with thousands of pages: rows are indexed once (lowercase
// search text, changed first), and only the first `limit` rows (or matches) are rendered.

export interface IndexedRow<T> {
  row: T;
  /** Lowercase text a search looks in. */
  hay: string;
}

/** Indexes rows for `pickRows`: changed ones first (stable otherwise), each with its lowercase search text. */
export function indexRows<T>(rows: readonly T[], hayOf: (row: T) => string, changed: (row: T) => boolean): IndexedRow<T>[] {
  const first: IndexedRow<T>[] = [];
  const rest: IndexedRow<T>[] = [];
  for (const row of rows) (changed(row) ? first : rest).push({ row, hay: hayOf(row).toLowerCase() });
  return first.concat(rest);
}

export interface Picked<T> {
  shown: T[];
  /** Every row the query finds (all rows with no query). */
  total: number;
}

/** The first `limit` rows the query finds, and how many it finds in all. */
export function pickRows<T>(index: readonly IndexedRow<T>[], query: string, limit: number): Picked<T> {
  const q = query.trim().toLowerCase();
  if (!q) return { shown: index.slice(0, limit).map((r) => r.row), total: index.length };
  const shown: T[] = [];
  let total = 0;
  for (const r of index) {
    if (!r.hay.includes(q)) continue;
    if (total++ < limit) shown.push(r.row);
  }
  return { shown, total };
}
