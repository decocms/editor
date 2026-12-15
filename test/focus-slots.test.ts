import { describe, expect, test } from "bun:test";
import { focusSlots, shortDraftName } from "../web/editor/focus-slots";

describe("focus tab bar slots", () => {
  test("Preview: every item applies when the draft has changes", () => {
    expect(focusSlots("editor", { hasAction: true, canPublish: true })).toEqual({ draft: true, page: true, device: true, action: true, review: true });
  });
  test("Review is dimmed with nothing to publish", () => {
    expect(focusSlots("editor", { hasAction: true, canPublish: false }).review).toBe(false);
  });
  test("a section without a draft dims draft, page, device and review", () => {
    expect(focusSlots("monitoring", { hasAction: false, canPublish: true })).toEqual({ draft: false, page: false, device: false, action: false, review: false });
    expect(focusSlots("assets", { hasAction: true, canPublish: false })).toMatchObject({ draft: false, action: true });
  });
  test("draft sections other than Preview have no page or device", () => {
    expect(focusSlots("blog", { hasAction: true, canPublish: true })).toEqual({ draft: true, page: false, device: false, action: true, review: true });
  });
});

describe("short draft name", () => {
  test("first word, cut to fit", () => {
    expect(shortDraftName("Vitrine tênis de corrida")).toBe("Vitrine");
    expect(shortDraftName("Draft 2")).toBe("Draft 2");
    expect(shortDraftName("Supercalifragilistic")).toBe("Supercal…");
  });
});
