// Which blocks of this tab are older than what the server has now, from the news of the watch channel (./watch.ts). It only
// tells: the conditional save and the publish check still decide (store.tsx).
import type { Change as ChannelChange } from "../../src/cms/watch-messages";
import type { Change, ContentIndex } from "./cms";
import { matchItems, sameValue } from "./conflict";
import { pageMultivariate, pageSectionsAt } from "./variants";

/** Who changed a block, when (unix seconds) and how; null when not known (it changed while this tab heard nothing). */
export interface Author {
  by: string | null;
  at: number | null;
  how: "saved" | "published" | "restored" | null;
}

export interface StaleBlock extends Author {
  /**
   * `copy`: what this tab shows is not the draft's version (or the live one, when the draft has none) any more.
   * `live`: the draft has its own copy, and the live version that the copy started from was replaced.
   */
  kind: "copy" | "live";
  /** The version there is now; null: deleted. */
  version: string | null;
  /** When this tab read the block (ms). */
  openedAt: number | null;
  /** The person is this one: another tab of theirs, or an agent that works for them. */
  you: boolean;
}

/** A block's version as the draft shows it: the draft's copy, else live's; null when there is none or it is deleted. */
export function versionNow(index: Pick<ContentIndex, "entries" | "draft">, name: string): string | null {
  const d = index.draft[name];
  if (d) return d.operation === "delete" ? null : d.version;
  return index.entries[name]?.version ?? null;
}

/**
 * The stale blocks that this tab updates by itself, with no notice: the newer version is a save of this same person
 * (another tab of theirs, or a chat's change that another frame of the editor applied), in this draft, not a delete,
 * and this tab has no edit of the block (`waiting`: not saved, in flight, or a conflict). Every other change keeps the
 * notice: someone else's, a publish, a delete, or one under an edit of this tab (its save asks, conflict-dialog.tsx).
 */
export function ownUpdates(stale: Record<string, StaleBlock>, waiting: (name: string) => boolean): string[] {
  return Object.entries(stale).flatMap(([k, s]) => (s.you && s.kind === "copy" && s.how === "saved" && s.version !== null && !waiting(k) ? [k] : []));
}

/**
 * The person is in the open form of `name` now: this page has the focus and it is on a field of that form (a rich text's
 * link or color box too, which keeps its value until the focus leaves, so nothing is `pending` yet). Forms say their
 * block with `data-form-block` (form-panel.tsx).
 */
export function editingInForm(name: string, doc: Document | undefined = globalThis.document): boolean {
  if (!doc?.hasFocus?.()) return false;
  const form = doc.activeElement?.closest?.("[data-form-block]");
  return !!form && form.getAttribute("data-form-block") === name;
}

/**
 * The saved blocks that `name` uses, each once: in its sections, their variants and fields, and in the saved blocks those
 * use. A loaded body says it itself (with the edits of this tab); for the rest, the index does (`meta.refs`).
 */
export function usedBlocks(name: string, index: Pick<ContentIndex, "entries">, blocks: Record<string, { body: unknown }>): string[] {
  const found = new Set([name]);
  const add = (v: unknown) => {
    if (typeof v === "string" && Object.hasOwn(index.entries, v)) found.add(v);
  };
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!v || typeof v !== "object") return;
    for (const [k, x] of Object.entries(v)) {
      if (k === "__resolveType") add(x);
      else walk(x);
    }
  };
  // The set grows while it is read: a block is followed once, so a cycle ends.
  for (const k of found) {
    if (blocks[k]) walk(blocks[k].body);
    else index.entries[k]?.meta?.refs?.forEach(add);
  }
  found.delete(name);
  return [...found];
}

export const authorOfChange = (c: ChannelChange): Author => ({ by: c.by, at: c.at, how: c.t === "saved" ? "saved" : c.draft === null ? "restored" : "published" });

/** Live's version of a block moved since the draft's copy started from `start`, and is not the copy itself. */
export const liveMoved = (change: Change | undefined, start: string | null) => !!change && change.baseVersion !== start && change.baseVersion !== change.version;

export type SectionChange = { kind: "added" | "removed" | "moved" | "changed"; item: unknown; index: number };
export interface PageChanges {
  sections: SectionChange[];
  /** Something besides the sections changed (the name, the path, SEO, another page variant). */
  fields: boolean;
}

/** What changed from `from` to `to`, section by section, for the variant of the page that is on screen. */
export function pageChanges(from: unknown, to: unknown, variant = 0): PageChanges {
  const obj = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
  const { sections: a, ...restA } = obj(from);
  const { sections: b, ...restB } = obj(to);
  const [was, now] = [pageSectionsAt(a, variant) ?? [], pageSectionsAt(b, variant) ?? []];
  const { at } = matchItems(was, now);
  // Edited while others moved: the one section of its type that is left on each side.
  const typeOf = (v: unknown) => obj(v).__resolveType;
  was.forEach((item, i) => {
    if (at[i]! >= 0) return;
    const left = now.flatMap((v, j) => (!at.includes(j) && typeOf(v) === typeOf(item) ? [j] : []));
    if (left.length === 1 && was.filter((v, k) => at[k]! < 0 && typeOf(v) === typeOf(item)).length === 1) at[i] = left[0]!;
  });
  const came = new Set(now.keys());
  const out: SectionChange[] = [];
  // Moved: not in the longest run of sections that kept their order, so one section dragged up is one move.
  const kept = new Set(longestRun(at.filter((j) => j >= 0)));
  was.forEach((item, i) => {
    const j = at[i]!;
    if (j < 0) return void out.push({ kind: "removed", item, index: i });
    came.delete(j);
    if (!kept.has(j)) out.push({ kind: "moved", item: now[j], index: j });
    if (!sameValue(item, now[j])) out.push({ kind: "changed", item: now[j], index: j });
  });
  for (const j of came) out.push({ kind: "added", item: now[j], index: j });
  const order = { added: 0, removed: 1, moved: 2, changed: 3 };
  out.sort((x, y) => order[x.kind] - order[y.kind] || x.index - y.index);
  const inVariants = !!pageMultivariate(a) || !!pageMultivariate(b);
  return { sections: out, fields: !sameValue(restA, restB) || (inVariants && !out.length && !sameValue(a, b)) };
}

/** The longest increasing subsequence. */
function longestRun(list: number[]): number[] {
  const best: number[][] = [];
  for (const [i, v] of list.entries()) {
    let run: number[] = [];
    for (let k = 0; k < i; k++) if (list[k]! < v && best[k]!.length > run.length) run = best[k]!;
    best.push([...run, v]);
  }
  return best.reduce((a, b) => (b.length > a.length ? b : a), []);
}
