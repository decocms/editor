// Drafts' display names and colors, the way deco Studio does them (use-releases.ts: nextDraftName, nextReleaseColor).
// A draft's own name (its R2 key, e.g. `tavano-bta0bjsm`) never changes; its display name and color are the `label` and
// `color` of its row in the drafts list (`PATCH drafts/:name` changes them). A draft without a label gets "Draft N" by
// creation order.
import { tr } from "@/i18n/use-t.ts";
import { foldText } from "./campaign-calendar";
import type { DraftRow } from "./cms";

/** A draft's display name and color (`branch` is the draft's name). */
export interface DraftLabel {
  branch: string;
  name: string;
  color: string;
}

/** The labels the drafts rows carry. */
export const labelsOfRows = (rows: readonly DraftRow[]): DraftLabel[] =>
  rows.flatMap((r) => (r.label ? [{ branch: r.name, name: r.label, color: r.color ?? "" }] : []));

/** Studio's draft palette; green is left for Production (the live site). */
export const DRAFT_COLORS = ["orange", "violet", "blue", "pink", "amber", "teal"] as const;

const DOT: Record<string, string> = {
  orange: "bg-orange-500",
  violet: "bg-violet-500",
  blue: "bg-blue-500",
  pink: "bg-pink-500",
  amber: "bg-amber-500",
  teal: "bg-teal-500",
};

/** The dot class of a stored color; an unknown color falls back to a hash of the draft's name. */
export function dotClass(color: string | undefined, name: string): string {
  if (color && DOT[color]) return DOT[color]!;
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return DOT[DRAFT_COLORS[h % DRAFT_COLORS.length]!]!;
}

/** Round-robin the palette by the number of drafts, so new drafts look distinct (Studio's nextReleaseColor). */
export function nextDraftColor(count: number): string {
  return DRAFT_COLORS[count % DRAFT_COLORS.length]!;
}

/** The number in "Draft N", or null for any other name. */
function draftNumber(name: string): number | null {
  const m = /^Draft (\d+)$/.exec(name);
  return m ? Number(m[1]) : null;
}

/** One above the highest "Draft N" among the names, starting at "Draft 1". Renamed drafts don't count. */
export function nextDraftName(names: Iterable<string>): string {
  let max = 0;
  for (const n of names) max = Math.max(max, draftNumber(n) ?? 0);
  return `Draft ${max + 1}`;
}

export interface DraftDisplay {
  /** The display name ("Draft 3", "Black Friday"). */
  label: string;
  /** The dot class. */
  dot: string;
  /** The label is stored (false: the "Draft N" fallback). */
  stored: boolean;
}

/**
 * Every draft's display name and color: its stored label, else "Draft N" by creation order (the oldest unlabeled
 * draft takes the lowest number that no stored "Draft N" uses, the next one the following free number, and so on).
 * `local`: the local backend, whose one draft is the working tree of the checkout.
 */
export function displayDrafts(drafts: readonly DraftRow[], labels: readonly DraftLabel[], local = false): Map<string, DraftDisplay> {
  if (local) return new Map(drafts.map((d) => [d.name, { label: tr("local.workingTree"), dot: dotClass(undefined, d.name), stored: false }]));
  const byBranch = new Map(labels.map((l) => [l.branch, l]));
  const taken = new Set<number>();
  for (const d of drafts) {
    const l = byBranch.get(d.name);
    const n = l ? draftNumber(l.name) : null;
    if (n !== null) taken.add(n);
  }
  const out = new Map<string, DraftDisplay>();
  let n = 0;
  for (const d of [...drafts].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.name.localeCompare(b.name))) {
    const l = byBranch.get(d.name);
    if (l) {
      out.set(d.name, { label: l.name, dot: dotClass(l.color, d.name), stored: true });
      continue;
    }
    do n++;
    while (taken.has(n));
    out.set(d.name, { label: `Draft ${n}`, dot: dotClass(undefined, d.name), stored: false });
  }
  return out;
}

/** Does a search find the draft that these texts name (its display name, its own name, who made it)? Case and accents don't count. */
export function draftMatches(q: string, ...texts: (string | null | undefined)[]): boolean {
  return foldText(texts.filter(Boolean).join(" ")).includes(foldText(q.trim()));
}

/** Who made a draft, from its name (`tavano-bta0bjsm` → "tavano"); "You" for the person's own. */
export function draftAuthor(name: string, mine: boolean): string {
  if (mine) return tr("draftNames.you");
  const m = /^(.+)-([a-z0-9]{8})$/.exec(name);
  return m ? m[1]! : name;
}
