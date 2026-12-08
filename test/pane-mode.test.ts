import { describe, expect, test } from "bun:test";
import { applyPaneMode, paneModeOf } from "../web/editor/pane-mode";

describe("pane mode", () => {
  test("derives the tri-state", () => {
    expect(paneModeOf(false, true)).toBe("none");
    expect(paneModeOf(true, false)).toBe("form");
    expect(paneModeOf(true, true)).toBe("json");
  });
  test("applies a picked mode", () => {
    expect(applyPaneMode("none", true)).toEqual({ dock: false, json: true });
    expect(applyPaneMode("form", true)).toEqual({ dock: true, json: false });
    expect(applyPaneMode("json", false)).toEqual({ dock: true, json: true });
  });
});
