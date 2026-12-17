// The rules of the redirects block as the Redirects screen reads, changes, checks and exports them.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { changeDigest } from "../web/editor/publish-dialog";
import {
  addRule,
  blockBytes,
  diffRules,
  insertRule,
  MAX_BLOCK_BYTES,
  moveRule,
  readRules,
  redirectsBlockOf,
  redirectsDigest,
  removeRule,
  ruleWarnings,
  rulesCsv,
  updateRule,
  writeBlock,
  type Rule,
} from "../web/editor/redirects-data";

const r = (from: string, to: string, status: Rule["status"] = 301, discard = false): Rule => ({ from, to, status, discard });
const strip = (rules: Rule[]) => rules.map(({ raw: _raw, ...rest }) => rest);

describe("reading and writing the block", () => {
  const block = {
    __resolveType: "redirects",
    note: "kept",
    redirects: [
      { from: "/a", to: "/b", permanent: true },
      { from: "/t", to: "/u", permanent: false },
      { from: "/s", to: "/x", permanent: true, status: 308, discardQueryParameters: true, extra: 1 },
      { redirect: { from: "/old", to: "/new", type: "permanent" } },
    ],
  };
  test("both stored shapes, with the status from `status` or `permanent`", () => {
    expect(strip(readRules(block))).toEqual([r("/a", "/b", 301), r("/t", "/u", 307), r("/s", "/x", 308, true), r("/old", "/new", 301)]);
    expect(readRules(undefined)).toEqual([]);
    expect(readRules({ __resolveType: "redirects" })).toEqual([]);
  });
  test("an unchanged rule is written as it was stored; a changed one in the flat form, its other fields kept", () => {
    const rules = readRules(block);
    expect(writeBlock(block, rules)).toEqual(block);
    const next = writeBlock(block, updateRule(updateRule(rules, 3, { to: "/newer" }), 2, { status: 302 }));
    expect(next.note).toBe("kept");
    const list = next.redirects as Record<string, unknown>[];
    expect(list[3]).toEqual({ from: "/old", to: "/newer", permanent: true });
    expect(list[2]).toEqual({ extra: 1, from: "/s", to: "/x", permanent: false, status: 302, discardQueryParameters: true });
    expect(strip(readRules(next))[2]).toEqual(r("/s", "/x", 302, true));
  });
});

describe("changes", () => {
  const rules = [r("/1", "/a"), r("/2", "/b"), r("/3", "/c")];
  test("add goes first, remove and insert by position, move swaps with a neighbour", () => {
    expect(addRule(rules)[0]).toEqual(r("/", "/"));
    expect(removeRule(rules, 1).map((x) => x.from)).toEqual(["/1", "/3"]);
    expect(insertRule(removeRule(rules, 1), 1, rules[1]!)).toEqual(rules);
    expect(insertRule(rules, 99, r("/9", "/z")).at(-1)!.from).toBe("/9");
    expect(moveRule(rules, 2, -1).map((x) => x.from)).toEqual(["/1", "/3", "/2"]);
    expect(moveRule(rules, 0, -1)).toBe(rules);
    expect(moveRule(rules, 2, 1)).toBe(rules);
  });
});

describe("warnings", () => {
  test("duplicate (the first wins), loop, chain and invalid rules", () => {
    const w = ruleWarnings([r("/home", "/"), r("/home/", "/colecao"), r("/a", "/a/"), r("/b", "/home"), r("x", "/y"), r("/c", ""), r("/d", "ftp://x"), r("/", "/z"), r("/s?q=1", "/s")]);
    expect(w.get(0)).toBeUndefined();
    expect(w.get(1)).toEqual([{ kind: "duplicate", winner: 0 }]);
    expect(w.get(2)).toEqual([{ kind: "loop" }]);
    expect(w.get(3)).toEqual([{ kind: "chain", to: "/home" }]);
    expect(w.get(4)).toEqual([{ kind: "fromSlash" }]);
    expect(w.get(5)).toEqual([{ kind: "emptyTo" }]);
    expect(w.get(6)).toEqual([{ kind: "badTo" }]);
    expect(w.get(7)).toEqual([{ kind: "root" }]);
    // A rule with a query is not the same source as its path.
    expect(w.get(8)).toBeUndefined();
    expect(ruleWarnings([r("/x", "https://other.com/x")]).size).toBe(0);
  });
});

describe("against live", () => {
  test("added, changed and deleted rules, paired by source in order", () => {
    const live = [r("/a", "/1"), r("/b", "/2"), r("/c", "/3")];
    const draft = [r("/new", "/n"), r("/a", "/1"), r("/b", "/22", 308)];
    const d = diffRules(live, draft);
    expect([...d.rows]).toEqual([
      [0, "added"],
      [2, "changed"],
    ]);
    expect(d.deleted).toEqual([{ rule: live[2]!, index: 2 }]);
    expect(redirectsDigest({ __resolveType: "redirects", redirects: [{ from: "/a", to: "/1", permanent: true }] }, writeBlock(null, draft))).toEqual({ added: 2, changed: 0, deleted: 0, reordered: false });
    expect(redirectsDigest({ __resolveType: "page" }, { __resolveType: "page" })).toBeNull();
  });
  test("Publish sums up the redirects block by rule", () => {
    const before = writeBlock(null, [r("/a", "/1"), r("/b", "/2")]);
    const after = writeBlock(null, [r("/b", "/22"), r("/n", "/x"), r("/m", "/y")]);
    const change = { name: "Redirects", label: "Redirects", kind: "block" as const, status: "edited" as const, pagePath: null };
    expect(changeDigest(change, { kind: "set", before, after, version: "v2", baseVersion: "v1" })).toEqual(["2 rules added · 1 rule changed · 1 rule deleted"]);
    const swapped = writeBlock(null, [r("/b", "/2"), r("/a", "/1")]);
    expect(changeDigest(change, { kind: "set", before, after: swapped, version: "v2", baseVersion: "v1" })).toEqual(["rules reordered"]);
  });
});

describe("the block", () => {
  test("the routed block is the first of type redirects by name, not one the draft deletes", () => {
    const entries = { Redirects: { version: "1", meta: { type: "redirects" } }, "A-redirects": { version: "1", meta: { type: "redirects" } }, Header: { version: "1", meta: { type: "x" } } };
    expect(redirectsBlockOf({ entries, draft: {} })).toBe("A-redirects");
    expect(redirectsBlockOf({ entries, draft: { "A-redirects": { operation: "delete", version: "t", editor: null } } })).toBe("Redirects");
    expect(redirectsBlockOf({ entries: {}, draft: {} })).toBeNull();
  });
  test("the size limit is the CMS's", () => {
    // Not exported by the package: read from its source.
    const src = readFileSync(require.resolve("@decocms/blocks/package.json").replace(/package\.json$/, "src/protocol/server/core.ts"), "utf8");
    expect(src).toMatch(/export const MAX_BLOCK_BYTES = 1 \* MiB;/);
    expect(MAX_BLOCK_BYTES).toBe(1024 * 1024);
    expect(blockBytes({ a: "é" })).toBe(new TextEncoder().encode('{"a":"é"}').length);
  });
  test("CSV export quotes what needs it", () => {
    expect(rulesCsv([r("/a", "/b"), r("/s?q=1,2", '/x"y', 307, true)])).toBe('from,to,status,discardQueryParameters\n/a,/b,301,false\n"/s?q=1,2","/x""y",307,true\n');
  });
});
