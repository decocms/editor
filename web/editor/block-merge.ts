// A conflict, block by block (Gimenes, 2026-12-17, thread "Conflitos: resolver por bloco"). Detection does not change: a
// save or a publish that R2 refuses (If-Match) gives three versions of one file: the start (`base`), this person's
// (`mine`) and the other one (`theirs`). Here, each JSON object with `__resolveType` is a block, nested ones too, and
// each block is one choice between mine and theirs of its own content: its fields without the blocks inside it, which
// are choices of their own. A block that only one side changed comes chosen with that side; a block both sides changed
// is asked, with nothing chosen. No field is merged: a choice always takes the whole content of one side.
import { type Difference, type Step, differences, matchItems, sameValue } from "./conflict";

type Obj = Record<string, unknown>;
export type Side = "mine" | "theirs";

const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const isBlock = (v: unknown): v is Obj => isObj(v) && typeof v.__resolveType === "string";
const isBlockList = (v: unknown): v is Obj[] => Array.isArray(v) && v.length > 0 && v.every(isBlock);
/** A value whose place holds blocks of its own: a block, or a list of blocks. */
const holdsBlocks = (v: unknown) => isBlock(v) || isBlockList(v);

/** One choice of the merge. */
export interface BlockPart {
  /** Stable for the same three versions: the place of the block in the start (or the side that added it). */
  id: string;
  /** Where it is, in the version that has it (mine first): for the label ("Home › Hero"). */
  path: Step[];
  /** What changed: the block's own fields, the whole block (added, deleted, replaced), or the order of a list. */
  change: "edit" | "add" | "delete" | "replace" | "order";
  /** Who changed it since the start. "both": the person must choose. */
  by: Side | "both";
  /** Chosen without the person: only one side changed it. */
  preset?: Side;
  /**
   * A weak match: the item was paired with the start only by its place in the list, so it may be another item.
   * Always asked.
   */
  weak?: boolean;
  /** The two versions as the person compares them: the block (or the list, for "order"); undefined: not there. */
  mine: unknown;
  theirs: unknown;
  /** The block's `__resolveType`, in either version. */
  type?: string;
}

export interface BlockMerge {
  parts: BlockPart[];
  /** The parts that need the person: changed on both sides (or matched weakly). */
  asked: BlockPart[];
  /** The block with these choices; a part without a choice takes its preset, else mine. */
  compose(choices: Readonly<Record<string, Side>>): unknown;
}

const ABSENT = undefined;
/** A placeholder for the blocks inside a block, so its own content compares without them. */
const SLOT = "\u0000block";

/** The places in `block` (outside nested blocks) that hold blocks, as key paths. Not inside lists of plain values. */
function slotsOf(block: unknown): string[][] {
  const out: string[][] = [];
  const walk = (v: unknown, path: string[]) => {
    if (!isObj(v)) return;
    for (const [k, x] of Object.entries(v)) {
      if (path.length === 0 && k === "__resolveType") continue;
      if (holdsBlocks(x)) out.push([...path, k]);
      else if (isObj(x)) walk(x, [...path, k]);
    }
  };
  walk(block, []);
  return out;
}

const keyOf = (p: string[]) => JSON.stringify(p);
const getIn = (v: unknown, p: string[]): unknown => p.reduce<unknown>((o, k) => (isObj(o) ? o[k] : ABSENT), v);
function setIn(v: Obj, p: string[], x: unknown): Obj {
  const [k, ...rest] = p;
  const out = { ...v };
  if (rest.length === 0) {
    if (x === ABSENT) delete out[k!];
    else out[k!] = x;
  } else out[k!] = setIn(isObj(v[k!]) ? (v[k!] as Obj) : {}, rest, x);
  return out;
}
/** The block's own content: the places in `slots` that hold blocks become a placeholder. */
function own(block: unknown, slots: string[][]): unknown {
  if (!isObj(block)) return block;
  let out: Obj = block;
  for (const p of slots) if (holdsBlocks(getIn(block, p))) out = setIn(out, p, SLOT);
  return out;
}

/** Merges three versions of one file. `base` undefined: the start is not known (every difference is asked). */
export function mergeBlocks(base: unknown, mine: unknown, theirs: unknown): BlockMerge {
  const run = (choices: Readonly<Record<string, Side>> | null) => {
    const parts: BlockPart[] = [];
    const pick = (part: BlockPart): Side => {
      parts.push(part);
      return choices?.[part.id] ?? part.preset ?? "mine";
    };
    const value = merge("", [], base, mine, theirs, pick, base === ABSENT);
    return { parts, value };
  };
  const { parts } = run(null);
  return {
    parts,
    asked: parts.filter((p) => p.by === "both"),
    compose: (choices) => run(choices).value,
  };
}

type Pick = (part: BlockPart) => Side;

/**
 * One place of the file in the three versions. `noBase`: the start is not known, so a difference is changed on both
 * sides. Answers the merged value.
 */
function merge(id: string, path: Step[], b: unknown, m: unknown, t: unknown, pick: Pick, noBase: boolean): unknown {
  if (sameValue(m, t)) return m;
  // Two versions of one block (the start the same type, or not known) go deeper: each block inside is its own choice.
  // The file itself is a block even without `__resolveType` (a saved value of another kind).
  const node = (v: unknown): v is Obj => isBlock(v) || (id === "" && isObj(v));
  if (node(m) && node(t) && m.__resolveType === t.__resolveType && (noBase || (node(b) && b.__resolveType === m.__resolveType)))
    return mergeBlock(id, path, noBase ? ABSENT : (b as Obj), m, t, pick, noBase);
  // Two lists of blocks: item by item.
  if (isBlockList(m) && isBlockList(t) && (noBase || b === ABSENT || isBlockList(b) || (Array.isArray(b) && b.length === 0)))
    return mergeList(id, path, noBase ? ABSENT : (b as Obj[] | undefined), m, t, pick, noBase);
  // Anything else is one choice of the whole value: added, deleted, another type, or a list that is empty on one side.
  const cm = noBase || !sameValue(m, b);
  const ct = noBase || !sameValue(t, b);
  const by: BlockPart["by"] = cm && ct ? "both" : cm ? "mine" : "theirs";
  const change: BlockPart["change"] = m === ABSENT || t === ABSENT ? (b === ABSENT ? "add" : "delete") : b === ABSENT ? "add" : "replace";
  const type = typeOfAny(m, t, b);
  return pick({ id: id || "/", path, change, by, ...(by === "both" ? {} : { preset: by }), mine: m, theirs: t, ...(type ? { type } : {}) }) === "mine" ? m : t;
}

/**
 * An item as matching sees it: its own content, with each block inside it replaced by that block's type. A wrapper
 * (`Lazy` around a shelf) is the same item when only the blocks inside it changed.
 */
function matchForm(item: unknown): unknown {
  const slots = slotsOf(item);
  if (!isObj(item) || slots.length === 0) return item;
  let out: Obj = item;
  for (const p of slots) {
    const v = getIn(item, p);
    out = setIn(out, p, Array.isArray(v) ? v.map((x) => (isBlock(x) ? x.__resolveType : x)) : isBlock(v) ? { __resolveType: v.__resolveType } : v);
  }
  return out;
}

/** The own content of a block (without the blocks inside it) differs in all three versions. */
function ownChangedBoth(b: unknown, m: unknown, t: unknown): boolean {
  const seen = new Map<string, string[]>();
  for (const v of [b, m, t]) for (const p of slotsOf(v)) seen.set(keyOf(p), p);
  const [ob, om, ot] = [b, m, t].map((v) => own(v, [...seen.values()]));
  return !sameValue(om, ob) && !sameValue(ot, ob) && !sameValue(om, ot);
}

/**
 * A weak pair that is the only item between two strong pairs (or the ends of both lists): no other item could be it.
 */
function alone(match: { at: number[]; weak: Set<number> }, i: number, from: number, to: number): boolean {
  const j = match.at[i]!;
  const strong = (k: number) => match.at[k]! >= 0 && !match.weak.has(k);
  const before = i === 0 ? j === 0 : strong(i - 1) && match.at[i - 1] === j - 1;
  const after = i === from - 1 ? j === to - 1 : strong(i + 1) && match.at[i + 1] === j + 1;
  return before && after;
}

const typeOfAny = (...vs: unknown[]) => vs.map((v) => (isBlock(v) ? (v.__resolveType as string) : undefined)).find(Boolean);

/** Two versions of one block (the same type), both changed: its own content is one choice; its inner blocks go on. */
function mergeBlock(id: string, path: Step[], b: Obj | undefined, m: Obj, t: Obj, pick: Pick, noBase: boolean): Obj {
  const seen = new Map<string, string[]>();
  for (const v of [b, m, t]) for (const p of slotsOf(v)) seen.set(keyOf(p), p);
  const slots = [...seen.values()];
  const [ob, om, ot] = [own(b, slots), own(m, slots), own(t, slots)];
  let side: Side = "mine";
  if (!sameValue(om, ot)) {
    const cm = noBase || !sameValue(om, ob);
    const ct = noBase || !sameValue(ot, ob);
    const by: BlockPart["by"] = cm && ct ? "both" : cm ? "mine" : "theirs";
    side = pick({ id: id || "/", path, change: "edit", by, ...(by === "both" ? {} : { preset: by }), mine: m, theirs: t, ...(typeof m.__resolveType === "string" ? { type: m.__resolveType } : {}) });
  }
  let out: Obj = side === "mine" ? m : t;
  for (const p of slots) {
    // A place that the chosen own content does not have (the other side removed the field) stays out.
    if (getIn(own(out, slots), p) !== SLOT && !holdsBlocks(getIn(out, p))) continue;
    const merged = merge(`${id}/${p.join("/")}`, [...path, ...p], getIn(b, p), getIn(m, p), getIn(t, p), pick, noBase);
    out = setIn(out, p, merged);
  }
  return out;
}

/**
 * A list of blocks changed on both sides. Items are matched with the start (`matchItems`); without a start, mine with
 * theirs. Each item is merged on its own; an item that one side added or deleted is a choice; the order is a choice
 * only when both sides moved items.
 */
function mergeList(id: string, path: Step[], b: Obj[] | undefined, m: Obj[], t: Obj[], pick: Pick, noBase: boolean): Obj[] {
  type Item = { key: string; b?: number; m?: number; t?: number; weak: boolean };
  const items: Item[] = [];
  if (b) {
    const [bm, bt] = [matchItems(b.map(matchForm), m.map(matchForm)), matchItems(b.map(matchForm), t.map(matchForm))];
    b.forEach((_, i) => {
      const [mi, ti] = [bm.at[i]!, bt.at[i]!];
      const weak = (bm.weak.has(i) && !alone(bm, i, b.length, m.length)) || (bt.weak.has(i) && !alone(bt, i, b.length, t.length));
      items.push({ key: `b${i}`, b: i, ...(mi >= 0 ? { m: mi } : {}), ...(ti >= 0 ? { t: ti } : {}), weak });
    });
    const mUsed = new Set(bm.at.filter((j) => j >= 0));
    const tUsed = new Set(bt.at.filter((j) => j >= 0));
    // Added on both sides: the same item once.
    const tAdded = t.map((_, j) => j).filter((j) => !tUsed.has(j));
    const tTaken = new Set<number>();
    m.forEach((x, j) => {
      if (mUsed.has(j)) return;
      const same = tAdded.find((k) => !tTaken.has(k) && sameValue(t[k], x));
      if (same !== undefined) tTaken.add(same);
      items.push({ key: `m${j}`, m: j, ...(same !== undefined ? { t: same } : {}), weak: false });
    });
    for (const k of tAdded) if (!tTaken.has(k)) items.push({ key: `t${k}`, t: k, weak: false });
  } else {
    // No start: mine and theirs matched with each other; every difference is asked.
    noBase = true;
    const mt = matchItems(m.map(matchForm), t.map(matchForm));
    const used = new Set<number>();
    m.forEach((_, j) => {
      const k = mt.at[j]!;
      if (k >= 0) used.add(k);
      items.push({ key: `m${j}`, m: j, ...(k >= 0 ? { t: k } : {}), weak: mt.weak.has(j) });
    });
    t.forEach((_, k) => !used.has(k) && items.push({ key: `t${k}`, t: k, weak: false }));
  }

  // Each item: kept or not, and its merged value.
  const value = new Map<string, Obj>();
  for (const it of items) {
    const [bv, mv, tv] = [it.b !== undefined ? b![it.b] : ABSENT, it.m !== undefined ? m[it.m] : ABSENT, it.t !== undefined ? t[it.t] : ABSENT];
    const at: Step[] = [...path, { index: it.m ?? it.t ?? it.b ?? 0, item: mv ?? tv ?? bv }];
    const itemId = `${id}/${it.key}`;
    if (it.weak && mv !== ABSENT && tv !== ABSENT && ownChangedBoth(bv, mv, tv)) {
      // Paired only by its place, and changed on both sides: maybe two different items. The whole item is asked.
      const side = pick({ id: itemId, path: at, change: "replace", by: "both", weak: true, mine: mv, theirs: tv, type: typeOfAny(mv, tv) as string });
      value.set(it.key, (side === "mine" ? mv : tv) as Obj);
      continue;
    }
    if (mv !== ABSENT && tv !== ABSENT) {
      value.set(it.key, merge(itemId, at, bv, mv, tv, pick, noBase) as Obj);
      continue;
    }
    // On one side only: added there, or deleted on the other.
    const has: Side = mv !== ABSENT ? "mine" : "theirs";
    const present = (mv ?? tv) as Obj;
    let keep: boolean;
    if (bv === ABSENT) {
      // Added by one side: comes chosen (kept), unless the start is not known.
      const by = noBase ? "both" : has;
      keep = pick({ id: itemId, path: at, change: "add", by, ...(by === "both" ? {} : { preset: has }), mine: mv, theirs: tv, type: present.__resolveType as string }) === has;
    } else {
      // Deleted by the other side: chosen deleted when this side left it as it was, asked when it changed it.
      const changed = !sameValue(present, bv);
      const deleter: Side = has === "mine" ? "theirs" : "mine";
      const by = changed ? "both" : deleter;
      keep = pick({ id: itemId, path: at, change: "delete", by, ...(by === "both" ? {} : { preset: deleter }), mine: mv, theirs: tv, type: present.__resolveType as string }) === has;
    }
    if (keep) value.set(it.key, present);
  }

  // The order: of the side that moved items, a choice when both did.
  const orderOf = (side: "m" | "t") =>
    items
      .filter((it) => it.b !== undefined && it[side] !== undefined)
      .sort((x, y) => x[side]! - y[side]!)
      .map((it) => it.b!);
  const moved = (side: "m" | "t") => {
    if (!b) return false;
    const o = orderOf(side);
    const kept = [...o].sort((x, y) => x - y);
    return o.some((v, i) => v !== kept[i]);
  };
  let skeleton: "m" | "t" = "m";
  if (b) {
    const [mm, tm] = [moved("m"), moved("t")];
    if (mm && tm && !sameValue(orderOf("m"), orderOf("t"))) {
      skeleton = pick({ id: `${id || ""}#order`, path, change: "order", by: "both", mine: m, theirs: t }) === "mine" ? "m" : "t";
    } else if (mm !== tm) {
      const by: Side = mm ? "mine" : "theirs";
      skeleton = pick({ id: `${id || ""}#order`, path, change: "order", by, preset: by, mine: m, theirs: t }) === "mine" ? "m" : "t";
    }
  } else {
    // No start: the order is asked when the matched items are in another order.
    const o = items.filter((it) => it.m !== undefined && it.t !== undefined).sort((x, y) => x.m! - y.m!).map((it) => it.t!);
    if (o.some((v, i) => i > 0 && v < o[i - 1]!)) skeleton = pick({ id: `${id || ""}#order`, path, change: "order", by: "both", mine: m, theirs: t }) === "mine" ? "m" : "t";
  }

  // The skeleton side's items in its order; then each other kept item after the item before it on its own side.
  const other = skeleton === "m" ? "t" : "m";
  const out: string[] = items.filter((it) => it[skeleton] !== undefined).sort((x, y) => x[skeleton]! - y[skeleton]!).map((it) => it.key);
  const rest = items.filter((it) => it[skeleton] === undefined && value.has(it.key));
  for (const it of rest.sort((x, y) => (x[other] ?? x.b ?? 0) - (y[other] ?? y.b ?? 0))) {
    const side: "m" | "t" | "b" = it[other] !== undefined ? other : "b";
    const before = items
      .filter((x) => x[side] !== undefined && x[side]! < it[side]! && out.includes(x.key))
      .sort((x, y) => y[side]! - x[side]!)[0];
    out.splice(before ? out.indexOf(before.key) + 1 : 0, 0, it.key);
  }
  return out.filter((k) => value.has(k)).map((k) => value.get(k)!);
}

/**
 * Where the two versions of a part differ, for the person: for an edit, only the block's own fields (the blocks inside
 * it are parts of their own); for anything else, the whole value. Paths are from the part's block.
 */
export function partDifferences(part: BlockPart, limit = 20): Difference[] {
  if (part.change !== "edit") return differences(part.mine, part.theirs, limit);
  const seen = new Map<string, string[]>();
  for (const v of [part.mine, part.theirs]) for (const p of slotsOf(v)) seen.set(keyOf(p), p);
  const slots = [...seen.values()];
  const shown = (v: unknown) => (v === SLOT ? undefined : v);
  return differences(own(part.mine, slots), own(part.theirs, slots), limit).map((d) => ({ ...d, mine: shown(d.mine), theirs: shown(d.theirs) }));
}
