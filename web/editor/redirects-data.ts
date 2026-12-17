// The rules of the site's redirects block (`Redirects`, type `redirects`) as rows of the Redirects screen: read, change,
// order, check and export. Pure; the screen is ./redirects.tsx. The block's format and the runtime's order are in
// @decocms/blocks v8 (contentIndex.ts `redirectsBlockOf`, matchRoute.ts): one routed block per site (the first of type
// `redirects` by name), rules tested before pages, a rule with a query (`/s?q=x`) before the path-only ones, and the
// first rule wins when two match.
import { getRedirectRulePayload, redirectStatus, REDIRECT_STATUS_CODES, REDIRECTS_BLOCK, REDIRECTS_RESOLVE_TYPE, type RedirectStatusCode } from "@/components/sandbox/content/redirect-data";
import type { ContentIndex } from "./cms";

export { REDIRECTS_BLOCK, REDIRECTS_RESOLVE_TYPE };

/** The CMS refuses a block bigger than this (`MAX_BLOCK_BYTES` of @decocms/blocks' protocol server, 1 MiB). */
export const MAX_BLOCK_BYTES = 1024 * 1024;

/** The status codes in the order the screen offers them: permanent first. */
export const STATUS_CHOICES: readonly RedirectStatusCode[] = [301, 308, 307, 302];

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

export interface Rule {
  from: string;
  to: string;
  status: RedirectStatusCode;
  /** Drop the visitor's query string instead of passing it on (`discardQueryParameters`). */
  discard: boolean;
  /** The stored rule, when it came from the block: written back as it is while the rule does not change. */
  raw?: Obj;
}

/** The name of the routed redirects block in the draft's index (first of type `redirects` by name), or null. */
export function redirectsBlockOf(index: Pick<ContentIndex, "entries" | "draft"> | null): string | null {
  if (!index) return null;
  const names = Object.keys(index.entries)
    .filter((n) => index.entries[n]?.meta?.type === REDIRECTS_RESOLVE_TYPE && index.draft[n]?.operation !== "delete")
    .sort();
  return names[0] ?? null;
}

function rawRules(block: unknown): Obj[] {
  const list = isObj(block) ? block.redirects : undefined;
  return Array.isArray(list) ? list.filter(isObj) : [];
}

const asStatus = (n: number): RedirectStatusCode => REDIRECT_STATUS_CODES.find((c) => c === n) ?? 307;

/** The rules of a redirects block, in order (either stored shape: flat, or v7's `{ redirect: {…} }`). */
export function readRules(block: unknown): Rule[] {
  return rawRules(block).map((raw, i) => {
    const p = getRedirectRulePayload(block, i);
    return { from: p.from, to: p.to, status: asStatus(redirectStatus(p)), discard: p.discardQueryParameters, raw };
  });
}

const sameRule = (a: Omit<Rule, "raw">, b: Omit<Rule, "raw">) => a.from === b.from && a.to === b.to && a.status === b.status && a.discard === b.discard;

/** A rule as stored: its stored form when unchanged, else the flat v8 form (other fields of the stored one kept). */
export function writeRule(rule: Rule): Obj {
  if (rule.raw) {
    const [read] = readRules({ redirects: [rule.raw] });
    if (read && sameRule(read, rule)) return rule.raw;
  }
  const { redirect: _nested, status: _s, discardQueryParameters: _d, permanent: _p, from: _f, to: _t, type: _type, ...kept } = rule.raw ?? {};
  const permanent = rule.status === 301 || rule.status === 308;
  return {
    ...kept,
    from: rule.from,
    to: rule.to,
    permanent,
    // 301 and 307 are what `permanent` alone means; the others need the code.
    ...(rule.status === 308 || rule.status === 302 ? { status: rule.status } : {}),
    ...(rule.discard ? { discardQueryParameters: true } : {}),
  };
}

/** The redirects block (its other fields kept) with these rules. */
export function writeBlock(block: unknown, rules: Rule[]): Obj {
  return { ...(isObj(block) ? block : {}), __resolveType: REDIRECTS_RESOLVE_TYPE, redirects: rules.map(writeRule) };
}

/** A new, empty redirects block. */
export const emptyBlock = (): Obj => ({ __resolveType: REDIRECTS_RESOLVE_TYPE, redirects: [] });

/** The block's size as the CMS counts it (its JSON, UTF-8). */
export const blockBytes = (block: unknown) => new TextEncoder().encode(JSON.stringify(block)).length;

// The changes of the screen: each returns a new list.
export const addRule = (rules: Rule[], rule: Rule = { from: "/", to: "/", status: 301, discard: false }): Rule[] => [rule, ...rules];
export const updateRule = (rules: Rule[], i: number, patch: Partial<Omit<Rule, "raw">>): Rule[] => rules.map((r, j) => (j === i ? { ...r, ...patch } : r));
export const removeRule = (rules: Rule[], i: number): Rule[] => rules.filter((_, j) => j !== i);
export const insertRule = (rules: Rule[], i: number, rule: Rule): Rule[] => {
  const at = Math.max(0, Math.min(i, rules.length));
  return [...rules.slice(0, at), rule, ...rules.slice(at)];
};
/** The rule at `i` one place up (-1) or down (1); the same list at an end. */
export function moveRule(rules: Rule[], i: number, dir: -1 | 1): Rule[] {
  const j = i + dir;
  if (i < 0 || i >= rules.length || j < 0 || j >= rules.length) return rules;
  const next = rules.slice();
  [next[i], next[j]] = [next[j]!, next[i]!];
  return next;
}

/** A source as the runtime compares it: no trailing slash on the path, the query kept. */
export function normPath(s: string): string {
  const [path = "", query] = s.split("#")[0]!.split("?", 2) as [string, string?];
  return (path.replace(/\/+$/, "") || "/") + (query ? `?${query}` : "");
}

/** A rule with a query in its source: matched only with exactly that query, before the path-only rules. */
export const isExactQuery = (from: string) => from.includes("?");

export type Warning =
  | { kind: "fromSlash" }
  | { kind: "emptyTo" }
  | { kind: "badTo" }
  | { kind: "root" }
  | { kind: "loop" }
  /** Another rule with the same source comes first and wins (`winner`, 0-based). */
  | { kind: "duplicate"; winner: number }
  /** The destination is the source of another rule: visitors are redirected twice. */
  | { kind: "chain"; to: string };

/** Errors make a rule do nothing or harm; the others are worth a look. */
export const isError = (w: Warning) => w.kind !== "duplicate" && w.kind !== "chain";

/** The problems of each rule, by position (a rule without one has no entry). */
export function ruleWarnings(rules: Rule[]): Map<number, Warning[]> {
  const out = new Map<number, Warning[]>();
  const add = (i: number, w: Warning) => out.set(i, [...(out.get(i) ?? []), w]);
  const first = new Map<string, number>();
  rules.forEach((r, i) => {
    const from = normPath(r.from.trim());
    const to = r.to.trim();
    if (!r.from.startsWith("/")) add(i, { kind: "fromSlash" });
    else if (from === "/") add(i, { kind: "root" });
    if (!to) add(i, { kind: "emptyTo" });
    else if (!to.startsWith("/") && !/^https?:\/\//i.test(to)) add(i, { kind: "badTo" });
    else if (to.startsWith("/") && normPath(to) === from) add(i, { kind: "loop" });
    if (from === "/") return;
    const winner = first.get(from);
    if (winner !== undefined) add(i, { kind: "duplicate", winner });
    else first.set(from, i);
  });
  rules.forEach((r, i) => {
    const to = r.to.trim();
    if (!to.startsWith("/")) return;
    const target = first.get(normPath(to));
    if (target !== undefined && target !== i && normPath(to) !== normPath(r.from)) add(i, { kind: "chain", to });
  });
  return out;
}

export type RowState = "added" | "changed";

/**
 * This draft's rules against live's: the state of each draft rule (by position) and live's rules the draft no longer
 * has. Rules pair by source, in order (a second rule with the same source pairs with live's second one).
 */
export function diffRules(live: Rule[], draft: Rule[]): { rows: Map<number, RowState>; deleted: Array<{ rule: Rule; index: number }>; changed: Array<{ rule: Rule; before: Rule }> } {
  const pool = new Map<string, number[]>();
  live.forEach((r, i) => pool.set(normPath(r.from), [...(pool.get(normPath(r.from)) ?? []), i]));
  const used = new Set<number>();
  const rows = new Map<number, RowState>();
  const changed: Array<{ rule: Rule; before: Rule }> = [];
  draft.forEach((r, i) => {
    const li = pool.get(normPath(r.from))?.shift();
    if (li === undefined) return void rows.set(i, "added");
    used.add(li);
    if (!sameRule(live[li]!, r)) {
      rows.set(i, "changed");
      changed.push({ rule: r, before: live[li]! });
    }
  });
  const deleted = live.flatMap((rule, index) => (used.has(index) ? [] : [{ rule, index }]));
  return { rows, deleted, changed };
}

/** How the publish dialog sums up a redirects block: counts of added, changed and deleted rules, and whether the order
 * alone changed. Null when either side is not a redirects block. */
export function redirectsDigest(before: unknown, after: unknown): { added: number; changed: number; deleted: number; reordered: boolean } | null {
  const isRedirects = (b: unknown) => isObj(b) && b.__resolveType === REDIRECTS_RESOLVE_TYPE;
  if (!isRedirects(before) && !isRedirects(after)) return null;
  const a = readRules(before);
  const b = readRules(after);
  const d = diffRules(a, b);
  const added = [...d.rows.values()].filter((s) => s === "added").length;
  const reordered = !added && !d.changed.length && !d.deleted.length && JSON.stringify(a.map((r) => normPath(r.from))) !== JSON.stringify(b.map((r) => normPath(r.from)));
  return { added, changed: d.changed.length, deleted: d.deleted.length, reordered };
}

const csvCell = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** The rules as CSV, in order: `from,to,status,discardQueryParameters`. */
export function rulesCsv(rules: Rule[]): string {
  return ["from,to,status,discardQueryParameters", ...rules.map((r) => [r.from, r.to, String(r.status), String(r.discard)].map(csvCell).join(","))].join("\n") + "\n";
}
