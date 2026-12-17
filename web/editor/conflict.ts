// Two versions of one block: where they differ, for the conflict dialog to show. Nothing is merged: a block that
// someone else changed is a question about the whole block (Gimenes, 2026-12-16: "same block (same json file) ->
// conflicts"). `followItem` keeps the open section in sight when the form starts again from another version.
import { canonicalBlockJson } from "@decocms/shared/decofile";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
/** One value of a block as text: equal texts are equal values. `undefined` is "not there". */
const text = (v: unknown) => (v === undefined ? "" : canonicalBlockJson(v));
export const sameValue = (a: unknown, b: unknown) => a === b || text(a) === text(b);

/** A step to a value: a key, or a list item (its position in this person's version, and the item, for its name). */
export type Step = string | { index: number; item: unknown };

/** A value that is not the same in the two versions (information only). */
export interface Difference {
  path: Step[];
  mine: unknown;
  theirs: unknown;
}

/**
 * Where `mine` and `theirs` differ, at most `limit` places: objects of one type key by key, lists of one length item by
 * item; anything else is one difference. Information for the person; no value is taken from either side.
 */
export function differences(mine: unknown, theirs: unknown, limit = 20): Difference[] {
  const out: Difference[] = [];
  const walk = (path: Step[], m: unknown, t: unknown) => {
    if (out.length >= limit || sameValue(m, t)) return;
    if (isObj(m) && isObj(t) && m.__resolveType === t.__resolveType) {
      for (const k of new Set([...Object.keys(m), ...Object.keys(t)])) walk([...path, k], m[k], t[k]);
      return;
    }
    if (Array.isArray(m) && Array.isArray(t) && m.length === t.length) {
      m.forEach((v, i) => walk([...path, { index: i, item: v }], v, t[i]));
      return;
    }
    out.push({ path, mine: m, theirs: t });
  };
  walk([], mine, theirs);
  return out;
}


/** Two versions of one item: the same type, and an equal id or at least half of the other fields. */
function sameItem(a: unknown, b: unknown): boolean {
  if (!isObj(a) || !isObj(b) || a.__resolveType !== b.__resolveType) return false;
  for (const id of ["id", "key", "slug"]) if (typeof a[id] === "string" && a[id]) return a[id] === b[id];
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => k !== "__resolveType");
  return keys.length > 0 && keys.filter((k) => sameValue(a[k], b[k])).length * 2 >= keys.length;
}

/**
 * Where each item of `from` is in `to` (-1: not there). First the items that did not change, then the ones that moved,
 * then the edited ones between them. `weak`: matched only because it is at the same place; it can be another item.
 */
export function matchItems(from: unknown[], to: unknown[]): { at: number[]; weak: Set<number> } {
  const [a, b] = [from.map(text), to.map(text)];
  const at = new Array<number>(from.length).fill(-1);
  const weak = new Set<number>();
  const used = new Set<number>();
  const pair = (i: number, j: number) => {
    at[i] = j;
    used.add(j);
  };
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) pair(start, start++);
  let [ea, eb] = [a.length, b.length];
  while (ea > start && eb > start && a[ea - 1] === b[eb - 1]) pair(--ea, --eb);
  for (const [i, j] of common(start, ea, start, eb, (i, j) => a[i] === b[j])) pair(i, j);
  // Moved: the same item once on each side.
  for (let i = start; i < ea; i++) {
    if (at[i]! >= 0) continue;
    const found = b.flatMap((v, j) => (v === a[i] && !used.has(j) ? [j] : []));
    if (found.length === 1 && a.filter((v, k) => v === a[i] && at[k]! < 0).length === 1) pair(i, found[0]!);
  }
  // Edited: between two matched neighbors.
  const gaps = (run: (a0: number, a1: number, b0: number, b1: number) => void) => {
    let [a0, b0] = [0, 0];
    for (let i = 0; i <= from.length; i++) {
      const j = i === from.length ? to.length : at[i]!;
      if (j < 0) continue;
      if (j < b0) return; // items moved: the places between them say nothing
      if (i > a0 && j > b0) run(a0, i, b0, j);
      [a0, b0] = [i + 1, j + 1];
    }
  };
  gaps((a0, a1, b0, b1) => {
    for (const [i, j] of common(a0, a1, b0, b1, (i, j) => sameItem(from[i], to[j]))) pair(i, j);
  });
  gaps((a0, a1, b0, b1) => {
    if (a1 - a0 !== b1 - b0) return;
    for (let k = 0; k < a1 - a0; k++) {
      const [x, y] = [from[a0 + k], to[b0 + k]];
      if (isObj(x) && isObj(y) && x.__resolveType === y.__resolveType) {
        pair(a0 + k, b0 + k);
        weak.add(a0 + k);
      }
    }
  });
  return { at, weak };
}

/** The longest common subsequence of two ranges, as pairs of positions. */
function common(a0: number, a1: number, b0: number, b1: number, same: (i: number, j: number) => boolean): Array<[number, number]> {
  const [n, m] = [a1 - a0, b1 - b0];
  if (n <= 0 || m <= 0) return [];
  const len = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) len[i]![j] = same(a0 + i, b0 + j) ? len[i + 1]![j + 1]! + 1 : Math.max(len[i + 1]![j]!, len[i]![j + 1]!);
  const out: Array<[number, number]> = [];
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (same(a0 + i, b0 + j) && len[i]![j] === len[i + 1]![j + 1]! + 1) out.push([a0 + i++, b0 + j++]);
    else if (len[i + 1]![j]! >= len[i]![j + 1]!) i++;
    else j++;
  }
  return out;
}

/** Where the item at `index` of a list is after the list changed; null when it is gone. */
export function followItem(before: unknown, after: unknown, index: number): number | null {
  if (!Array.isArray(before) || !Array.isArray(after) || index >= before.length) return index;
  const to = matchItems(before, after).at[index]!;
  return to < 0 ? null : to;
}
