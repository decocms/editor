// The variant rule picker's tests and campaigns in the Editor (web/editor/named-rules.tsx): which blocks it waits
// for, picking an existing name (nothing saved) and creating a new one (its block saved in the draft).
import { describe, expect, test } from "bun:test";
import { applyNamedRulePick, ensureNamedRuleBlock, namedRuleBlocks } from "../web/editor/named-rules";

type Obj = Record<string, unknown>;
const saves = () => {
  const out: [string, Obj][] = [];
  return { out, save: (k: string, b: Obj) => void out.push([k, b]) };
};
const experiments = { __resolveType: "split-traffic", "black-friday": 50 };
const campaigns = { __resolveType: "calendar", natal: { start: "2026-12-01T00:00:00.000Z" } };

describe("namedRuleBlocks", () => {
  test("waits for an indexed block that is not loaded yet", () => {
    const r = namedRuleBlocks((k) => k === "experiments", () => undefined);
    expect(r.ready).toBe(false);
    expect(r.missing).toEqual(["experiments"]);
  });
  test("ready when loaded, or when the site has no such block", () => {
    const r = namedRuleBlocks((k) => k === "experiments", (k) => (k === "experiments" ? experiments : undefined));
    expect(r.ready).toBe(true);
    expect(r.decofile).toEqual({ experiments });
  });
});

describe("applyNamedRulePick", () => {
  test("an existing campaign: the rule names it, nothing is saved", () => {
    const s = saves();
    expect(applyNamedRulePick({ campaigns }, { kind: "campaigns", name: "natal" }, s.save)).toEqual({ __resolveType: "campaign", name: "natal" });
    expect(s.out).toEqual([]);
  });
  test("a new campaign is added to the campaigns block", () => {
    const s = saves();
    const rule = applyNamedRulePick({ campaigns }, { kind: "campaigns", name: "verao", create: { window: { start: "2027-01-01T00:00:00.000Z" } } }, s.save);
    expect(rule).toEqual({ __resolveType: "campaign", name: "verao" });
    expect(s.out).toHaveLength(1);
    expect(s.out[0]![0]).toBe("campaigns");
    expect(s.out[0]![1]).toMatchObject({ __resolveType: "calendar", natal: campaigns.natal, verao: { start: "2027-01-01T00:00:00.000Z" } });
  });
  test("an existing test: the rule names it, nothing is saved", () => {
    const s = saves();
    expect(applyNamedRulePick({ experiments }, { kind: "experiments", name: "black-friday" }, s.save)).toEqual({ __resolveType: "experiment", name: "black-friday" });
    expect(s.out).toEqual([]);
  });
  test("a new test creates the experiments block when the site has none", () => {
    const s = saves();
    applyNamedRulePick({}, { kind: "experiments", name: "hero", create: { share: 30 } }, s.save);
    expect(s.out).toEqual([["experiments", { __resolveType: "split-traffic", hero: 30 }]]);
  });
  test("a block of another type is not written over", () => {
    const s = saves();
    expect(applyNamedRulePick({ experiments: { __resolveType: "other" } }, { kind: "experiments", name: "x", create: { share: 10 } }, s.save)).toBeNull();
    expect(s.out).toEqual([]);
  });
});

describe("ensureNamedRuleBlock", () => {
  test("saves an empty block only when there is none", () => {
    const s = saves();
    expect(ensureNamedRuleBlock({}, "campaigns", s.save)).toBe(true);
    expect(ensureNamedRuleBlock({ campaigns }, "campaigns", s.save)).toBe(true);
    expect(s.out).toEqual([["campaigns", { __resolveType: "calendar" }]]);
    expect(ensureNamedRuleBlock({ campaigns: { __resolveType: "x" } }, "campaigns", s.save)).toBe(false);
  });
});
