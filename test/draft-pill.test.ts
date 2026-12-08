import { describe, expect, test } from "bun:test";
import { pillView, type PillInput } from "../web/editor/draft-pill";

const base: PillInput = { status: "ready", label: "Draft 2", count: 0, saving: false, error: null };

describe("draft pill (C1)", () => {
  test("loading and creating show a placeholder slot, no menu header", () => {
    expect(pillView({ ...base, status: "loading", label: null })).toMatchObject({ slot: "loading", tipTitle: "Loading draft…", head: null });
    expect(pillView({ ...base, status: "creating", label: null })).toMatchObject({ slot: "creating", tipTitle: "Creating draft…" });
  });

  test("idle: the draft's dot; counts go in the tooltip", () => {
    expect(pillView(base)).toMatchObject({ slot: "dot", tipTitle: "Draft 2", tipDetail: "No changes vs. production · autosaved" });
    expect(pillView({ ...base, count: 1 }).tipDetail).toBe("1 unpublished change · saved");
    expect(pillView({ ...base, count: 12 }).head?.text).toBe("12 changes · autosaved");
  });

  test("saving, error and conflict change the slot and the menu header", () => {
    expect(pillView({ ...base, saving: true })).toMatchObject({ slot: "saving", tipDetail: "Saving…" });
    expect(pillView({ ...base, saving: true, error: { message: "network", conflict: false } })).toMatchObject({
      slot: "error",
      tipTitle: "Not saved",
      head: { text: "network", tone: "error", action: "retry" },
    });
    expect(pillView({ ...base, error: { message: "changed", conflict: true } })).toMatchObject({ slot: "conflict", head: { tone: "warn", action: "reload" } });
  });
});
