// Two people changed the same block: what each one changed since the version both started from, merged where only one
// answer is possible, and the values that a person must choose between. Pure code; store.tsx saves the result.
//
// Studio's `planFormConflict` (decocms/studio, form-conflict.ts) did the same for one section. Here the whole page is one
// block, so lists are compared by item, not by position: after a section is added or moved, position 2 is another section.
import { canonicalBlockJson } from "@decocms/shared/decofile";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
/** One value of a block as text: equal texts are equal values. `undefined` is "not there". */
const text = (v: unknown) => (v === undefined ? "" : canonicalBlockJson(v));
export const sameValue = (a: unknown, b: unknown) => a === b || text(a) === text(b);

/** A step to a value: a key, or a list item (its position in this person's version, and the item, for its name). */
export type Step = string | { index: number; item: unknown };
export type Choice = "mine" | "theirs" | "both";
export type Choices = Record<string, Choice>;

/** A value that both changed to different things. */
export interface Clash {
  id: string;
  path: Step[];
  mine: unknown;
  theirs: unknown;
  /** The values are items of the list at `path` (only the ones in question), not the value itself. */
  items: boolean;
  /** Both added items at the same place: keeping both is possible. */
  canKeepBoth: boolean;
}

export interface Merge {
  clashes: Clash[];
  /** Where the other person's change was taken, without a question. */
  taken: Step[][];
  /** The block with the choices made. Without one: both items where possible, else this person's version. */
  resolve(choices?: Choices): unknown;
}

/** The place of a clash in the merged tree. */
class Hole {
  constructor(readonly clash: Clash) {}
}

export const defaultChoice = (c: Clash): Choice => (c.canKeepBoth ? "both" : "mine");

const pathId = (path: Step[]) => path.map((s) => (typeof s === "string" ? s : s.index)).join("/");

/**
 * Merges `mine` and `theirs`, both made from `base`. `base` undefined means that it is not known: then each difference is
 * a clash. `undefined` for a side means that it deleted the block.
 */
export function mergeBlock(base: unknown, mine: unknown, theirs: unknown): Merge {
  const clashes: Clash[] = [];
  const taken: Step[][] = [];
  const clash = (path: Step[], m: unknown, t: unknown, items = false, canKeepBoth = false) => {
    const c: Clash = { id: `${clashes.length}:${pathId(path)}`, path, mine: m, theirs: t, items, canKeepBoth };
    clashes.push(c);
    return new Hole(c);
  };
  const take = (path: Step[], t: unknown) => {
    taken.push(path);
    return t;
  };

  /** `blind`: `b` is not surely the version of the same thing, so a difference is never taken without a question. */
  const merge = (path: Step[], b: unknown, m: unknown, t: unknown, blind: boolean): unknown => {
    if (sameValue(m, t)) return m;
    if (!blind) {
      if (sameValue(b, t)) return m;
      if (sameValue(b, m)) return take(path, t);
    }
    if (isObj(m) && isObj(t) && m.__resolveType === t.__resolveType && (blind || (isObj(b) && b.__resolveType === m.__resolveType))) {
      const from = isObj(b) ? b : {};
      const out: Obj = {};
      for (const k of new Set([...Object.keys(m), ...Object.keys(t)])) {
        const v = merge([...path, k], from[k], m[k], t[k], blind);
        if (v !== undefined) out[k] = v;
      }
      return out;
    }
    if (!blind && Array.isArray(b) && Array.isArray(m) && Array.isArray(t)) return mergeList(path, b, m, t);
    // No start known: lists of one length are asked item by item (every difference is still a question).
    if (blind && Array.isArray(m) && Array.isArray(t) && m.length === t.length) return m.map((v, i) => merge([...path, { index: i, item: v }], undefined, v, t[i], true));
    return clash(path, m, t);
  };

  const mergeList = (path: Step[], b: unknown[], m: unknown[], t: unknown[]): unknown => {
    const toM = matchItems(b, m);
    const toT = matchItems(b, t);
    const item = (i: number) => {
      const [mi, ti] = [toM.at[i]!, toT.at[i]!];
      return merge([...path, { index: mi, item: m[mi] }], b[i], m[mi], t[ti], toM.weak.has(i) || toT.weak.has(i));
    };
    // One side moved items and the other only edited them in place: the moved order, with the edits.
    if (!inOrder(toM.at) || !inOrder(toT.at)) {
      const inPlace = (at: number[], side: unknown[]) => side.length === b.length && at.every((to, i) => to === i);
      const [moved, movedAt, keep] = inPlace(toM.at, m) ? [t, toT.at, m] : inPlace(toT.at, t) ? [m, toM.at, t] : [null, [], []];
      // A moved item that the other person edited and the mover removed, or a move on both sides: no single answer.
      if (!moved || movedAt.some((to, i) => to < 0 && !sameValue(keep[i], b[i]))) return clash(path, m, t);
      if (moved === t) taken.push(path);
      return moved.map((v, j) => {
        const i = movedAt.indexOf(j);
        return i < 0 ? v : item(i);
      });
    }
    const out: unknown[] = [];
    let [bi, mi, ti] = [0, 0, 0];
    // The items between two that all three have: added, removed, or edited by one and removed by the other.
    const between = (be: number, me: number, te: number) => {
      const [bs, ms, ts] = [b.slice(bi, be), m.slice(mi, me), t.slice(ti, te)];
      if (sameValue(ms, ts) || sameValue(bs, ts)) out.push(...ms);
      else if (sameValue(bs, ms)) {
        out.push(...ts);
        for (const v of ts) taken.push([...path, { index: mi, item: v }]);
        if (!ts.length) taken.push(path);
      } else out.push(clash(path, ms, ts, true, bs.length === 0));
    };
    for (let i = 0; i < b.length; i++) {
      const [me, te] = [toM.at[i]!, toT.at[i]!];
      if (me < 0 || te < 0) continue;
      between(i, me, te);
      out.push(item(i));
      [bi, mi, ti] = [i + 1, me + 1, te + 1];
    }
    between(b.length, m.length, t.length);
    return out;
  };

  // The whole block: deleted by one side, or with no known start, is compared as it is.
  const tree = mine === undefined || theirs === undefined ? (sameValue(mine, theirs) ? mine : clash([], mine, theirs)) : merge([], base, mine, theirs, base === undefined);

  const fill = (v: unknown, choices: Choices): unknown => {
    if (v instanceof Hole) {
      const c = v.clash;
      const pick = choices[c.id] ?? defaultChoice(c);
      return pick === "theirs" ? c.theirs : c.mine;
    }
    if (Array.isArray(v))
      return v.flatMap((x) => {
        if (!(x instanceof Hole) || !x.clash.items) return [fill(x, choices)];
        const c = x.clash;
        const pick = choices[c.id] ?? defaultChoice(c);
        const [ms, ts] = [c.mine as unknown[], c.theirs as unknown[]];
        return pick === "both" ? [...ts, ...ms] : pick === "theirs" ? ts : ms;
      });
    if (isObj(v)) {
      const out: Obj = {};
      for (const [k, x] of Object.entries(v)) {
        const w = fill(x, choices);
        if (w !== undefined) out[k] = w;
      }
      return out;
    }
    return v;
  };
  return { clashes, taken, resolve: (choices = {}) => (clashes.length ? fill(tree, choices) : tree) };
}

const inOrder = (at: number[]) => at.filter((i) => i >= 0).every((v, i, a) => i === 0 || v > a[i - 1]!);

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
