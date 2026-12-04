import { describe, expect, test } from "bun:test";
import { applyDraftLabel, parseDraftLabelOp } from "../src/studio";
import { displayDrafts, draftAuthor, nextDraftColor, nextDraftName } from "../web/editor/draft-names";

const row = (name: string, createdAt: string) => ({ name, slug: name, createdBy: "u", via: "studio", createdAt });

describe("draft names", () => {
  test("a new draft is one above the highest Draft N; renamed drafts don't count", () => {
    expect(nextDraftName([])).toBe("Draft 1");
    expect(nextDraftName(["Draft 2", "Black Friday", "Draft 7", "Draft x"])).toBe("Draft 8");
    expect(nextDraftColor(0)).toBe("orange");
    expect(nextDraftColor(7)).toBe("violet");
  });

  test("stored labels win; drafts without one get Draft N by creation order, skipping stored numbers", () => {
    const drafts = [row("ana-cccccccc", "2026-03-01"), row("ana-aaaaaaaa", "2026-01-01"), row("rui-bbbbbbbb", "2026-02-01"), row("ana-dddddddd", "2026-04-01")];
    const out = displayDrafts(drafts, [{ branch: "rui-bbbbbbbb", name: "Draft 2", color: "teal" }, { branch: "ana-dddddddd", name: "Promo", color: "pink" }]);
    expect(out.get("ana-aaaaaaaa")).toMatchObject({ label: "Draft 1", stored: false });
    expect(out.get("rui-bbbbbbbb")).toEqual({ label: "Draft 2", dot: "bg-teal-500", stored: true });
    expect(out.get("ana-cccccccc")).toMatchObject({ label: "Draft 3", stored: false });
    expect(out.get("ana-dddddddd")).toEqual({ label: "Promo", dot: "bg-pink-500", stored: true });
  });

  test("the author is You for the person's own drafts, else the name's owner", () => {
    expect(draftAuthor("ana-aaaaaaaa", true)).toBe("You");
    expect(draftAuthor("rui-bbbbbbbb", false)).toBe("rui");
    expect(draftAuthor("release-2026", false)).toBe("release-2026");
  });

  test("label changes: rename keeps the entry's other fields, a new entry is added, remove drops it", () => {
    const releases = [{ branch: "a-11111111", name: "Draft 1", color: "orange", runtime: "cms" }];
    expect(applyDraftLabel(releases, { branch: "a-11111111", name: "Hero" }, null)).toEqual([{ branch: "a-11111111", name: "Hero", color: "orange", runtime: "cms" }]);
    expect(applyDraftLabel(releases, { branch: "b-22222222", name: "Draft 2", color: "violet" }, "u1", "T")).toEqual([
      releases[0],
      { branch: "b-22222222", name: "Draft 2", color: "violet", createdAt: "T", createdBy: "u1" },
    ]);
    expect(applyDraftLabel(releases, { branch: "a-11111111", remove: true }, null)).toEqual([]);
    expect(applyDraftLabel(null, { branch: "a-11111111", remove: true }, null)).toEqual([]);
  });

  test("label change bodies are checked", () => {
    expect(parseDraftLabelOp({ branch: "a-11111111", name: "  Hero " })).toEqual({ branch: "a-11111111", name: "Hero" });
    expect(parseDraftLabelOp({ branch: "a-11111111", remove: true })).toEqual({ branch: "a-11111111", remove: true });
    expect(parseDraftLabelOp({ branch: "a-11111111" })).toBeNull();
    expect(parseDraftLabelOp({ branch: "a-11111111", name: " " })).toBeNull();
    expect(parseDraftLabelOp({ branch: "a-11111111", color: "green" })).toBeNull();
    expect(parseDraftLabelOp({ branch: "../x", name: "x" })).toBeNull();
    expect(parseDraftLabelOp({ branch: "a-11111111", name: "x", extra: 1 })).toBeNull();
  });
});
