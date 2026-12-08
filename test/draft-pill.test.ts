import { describe, expect, test } from "bun:test";
import { pillView, type PillInput } from "../web/editor/draft-pill";

const base: PillInput = { status: "ready", label: "Draft 2", count: 0, saving: false };

describe("split Publish button (V4)", () => {
  test("loading and creating: a spinner/placeholder, 'Draft', neutral, cannot publish", () => {
    expect(pillView({ ...base, status: "loading", label: null })).toMatchObject({ slot: "loading", text: "Publish", lime: false, chip: null, tipTitle: "Loading draft…", canPublish: false });
    expect(pillView({ ...base, status: "creating", label: null })).toMatchObject({ slot: "creating", tipTitle: "Creating draft…" });
  });

  test("no changes: neutral Publish, disabled", () => {
    expect(pillView(base)).toMatchObject({ slot: "none", text: "Publish", lime: false, chip: null, canPublish: false, tipDetail: "No changes vs. production · autosaved" });
  });

  test("changes: lime with the count", () => {
    expect(pillView({ ...base, count: 3 })).toMatchObject({ text: "Publish · 3", lime: true, chip: 3, canPublish: true });
    expect(pillView({ ...base, count: 1 }).tipDetail).toBe("1 unpublished change · saved");
  });

  test("saving: spinner, keeps lime and count, publish waits (errors go to a toast)", () => {
    expect(pillView({ ...base, count: 3, saving: true })).toMatchObject({ slot: "saving", lime: true, chip: 3, text: "Publish · 3", canPublish: false, tipDetail: "Saving…" });
  });
});
