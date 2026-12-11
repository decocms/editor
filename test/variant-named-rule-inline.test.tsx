// A variant's campaign or A/B test edited in place (web/editor/named-rules.tsx and the vendored rule editor): a
// campaign rule that names nothing yet asks which campaign (never the raw `name` text), and a named campaign's dates
// or test's share are edited right under the rule, saved into the `campaigns` / `experiments` block.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { namedRuleRowState, unnamedRuleKind, type NamedRulePickerKind } from "../web/studio/components/sections-editor/named-rule-picker";
import { VariantRuleEditor } from "../web/studio/components/sections-editor/variant-rule-editor";
import { namedRuleEntryValue, saveNamedRuleEntry } from "../web/editor/named-rules";

type Obj = Record<string, unknown>;
const campaigns = { __resolveType: "calendar", natal: { start: "2027-12-20T09:00:00-03:00", end: "2027-12-26T23:59:00-03:00" } };
const experiments = { __resolveType: "split-traffic", hero: 30 };
const kinds: NamedRulePickerKind[] = [
  { kind: "experiments", state: "saved", entries: [{ name: "hero", summary: "30%" }] },
  { kind: "campaigns", state: "saved", entries: [{ name: "natal", summary: "Dec 20 → Dec 26" }] },
];

describe("unnamedRuleKind", () => {
  test("a campaign or experiment rule without a name", () => {
    expect(unnamedRuleKind({ __resolveType: "campaign" })).toBe("campaigns");
    expect(unnamedRuleKind({ __resolveType: "campaign", name: "  " })).toBe("campaigns");
    expect(unnamedRuleKind({ __resolveType: "experiment" })).toBe("experiments");
  });
  test("not a named rule, or one with a name", () => {
    expect(unnamedRuleKind({ __resolveType: "campaign", name: "natal" })).toBeNull();
    expect(unnamedRuleKind({ __resolveType: "always" })).toBeNull();
    expect(unnamedRuleKind(null)).toBeNull();
  });
});

describe("namedRuleRowState", () => {
  test("a nameless campaign rule is an unnamed row, not the raw form", () => {
    expect(namedRuleRowState({ __resolveType: "campaign" }, kinds)).toMatchObject({ kind: "campaigns", unnamed: true, missing: false });
    expect(namedRuleRowState({ __resolveType: "campaign", name: "" }, kinds)).toMatchObject({ kind: "campaigns", unnamed: true });
  });
  test("a named campaign keeps its row", () => {
    expect(namedRuleRowState({ __resolveType: "campaign", name: "natal" }, kinds)).toMatchObject({ name: "natal", missing: false });
    expect(namedRuleRowState({ __resolveType: "campaign", name: "natal" }, kinds)?.unnamed).toBeUndefined();
  });
  test("no row when the site doesn't offer the kind", () => {
    expect(namedRuleRowState({ __resolveType: "campaign" }, [kinds[0]!])).toBeNull();
  });
});

describe("saveNamedRuleEntry", () => {
  const saves = () => {
    const out: [string, Obj][] = [];
    return { out, save: (k: string, b: Obj) => void out.push([k, b]) };
  };
  test("a campaign's dates go into the calendar block, other campaigns kept", () => {
    const s = saves();
    const decofile = { campaigns: { ...campaigns, verao: { start: "2028-01-01T00:00:00-03:00" } } };
    expect(saveNamedRuleEntry(decofile, "campaigns", "natal", { start: "2027-12-21T10:00:00-03:00", end: "2027-12-27T10:00:00-03:00" }, s.save)).toBe(true);
    expect(s.out).toEqual([
      ["campaigns", { __resolveType: "calendar", natal: { start: "2027-12-21T10:00:00-03:00", end: "2027-12-27T10:00:00-03:00" }, verao: { start: "2028-01-01T00:00:00-03:00" } }],
    ]);
  });
  test("a cleared bound is left out", () => {
    const s = saves();
    saveNamedRuleEntry({ campaigns }, "campaigns", "natal", { start: "2027-12-21T10:00:00-03:00", end: "" }, s.save);
    expect(s.out[0]![1].natal).toEqual({ start: "2027-12-21T10:00:00-03:00" });
  });
  test("a test's share, clamped to 0..100", () => {
    const s = saves();
    saveNamedRuleEntry({ experiments }, "experiments", "hero", 140, s.save);
    expect(s.out).toEqual([["experiments", { __resolveType: "split-traffic", hero: 100 }]]);
  });
  test("a block of another type is never written over", () => {
    const s = saves();
    expect(saveNamedRuleEntry({ campaigns: { __resolveType: "other" } }, "campaigns", "natal", {}, s.save)).toBe(false);
    expect(s.out).toEqual([]);
  });
  test("reads the saved value", () => {
    expect(namedRuleEntryValue({ campaigns }, "campaigns", "natal")).toEqual(campaigns.natal);
    expect(namedRuleEntryValue({ experiments }, "experiments", "hero")).toBe(30);
    expect(namedRuleEntryValue({}, "campaigns", "natal")).toBeUndefined();
  });
});

describe("rule editor", () => {
  const base = {
    currentLabel: "Campaign",
    matchers: [],
    globals: [],
    onSelect: () => {},
    onSelectGlobal: () => {},
    schema: { type: "object", properties: { name: { type: "string", title: "Campaign", description: "A campaign in the saved block campaigns" } } } as never,
    onChange: () => {},
    formKey: "v0",
    formWrapperClassName: "",
  };
  const entry = { value: (k: string, n: string) => namedRuleEntryValue({ campaigns, experiments }, k as never, n), save: () => {} };
  const named = { kinds, selected: null, onPick: () => {}, entry };

  test("a nameless campaign asks which campaign instead of the raw name field", () => {
    const rule = { __resolveType: "campaign" };
    const html = renderToStaticMarkup(
      <VariantRuleEditor {...base} currentRt="campaign" formValue={{}} rule={rule} named={named} namedRow={namedRuleRowState(rule, kinds)} />,
    );
    expect(html).toContain("named-rule-chooser");
    expect(html).toContain("natal");
    expect(html).not.toContain("A campaign in the saved block campaigns");
  });

  test("a named campaign shows its start and end inline", () => {
    const rule = { __resolveType: "campaign", name: "natal" };
    const html = renderToStaticMarkup(
      <VariantRuleEditor {...base} currentRt="campaign" formValue={rule} rule={rule} named={{ ...named, selected: { kind: "campaigns", name: "natal" } }} namedRow={namedRuleRowState(rule, kinds)} />,
    );
    expect(html).toContain("named-rule-window");
    expect(html.match(/data-slot="date-time-picker"/g)?.length).toBe(2);
    expect(html).not.toContain(`type="datetime-local"`);
    expect(html).not.toContain("A campaign in the saved block campaigns");
  });

  test("a named A/B test shows its share slider inline", () => {
    const rule = { __resolveType: "experiment", name: "hero" };
    const html = renderToStaticMarkup(
      <VariantRuleEditor {...base} currentRt="experiment" formValue={rule} rule={rule} named={{ ...named, selected: { kind: "experiments", name: "hero" } }} namedRow={namedRuleRowState(rule, kinds)} />,
    );
    expect(html).toContain("named-rule-share");
  });
});
