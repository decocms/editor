import { describe, expect, test } from "bun:test";
import { pillView, type PillInput } from "../web/editor/draft-pill";

const base: PillInput = { status: "ready", label: "Draft 2", count: 0, saving: false };

describe("split Publish button (V4)", () => {
  test("loading and creating: a spinner/placeholder, 'Draft', neutral, cannot publish", () => {
    expect(pillView({ ...base, status: "loading", label: null })).toMatchObject({ slot: "loading", text: "Review changes", lime: false, chip: null, tipTitle: "Loading draft…", canPublish: false });
    expect(pillView({ ...base, status: "creating", label: null })).toMatchObject({ slot: "creating", tipTitle: "Creating draft…" });
  });

  test("no changes: neutral, shows the draft's name and opens the drafts menu", () => {
    expect(pillView(base)).toMatchObject({ slot: "none", text: "Draft 2", lime: false, chip: null, canPublish: false, showsDraft: true, tipDetail: "No changes vs. production · autosaved" });
    expect(pillView({ ...base, saving: true })).toMatchObject({ slot: "saving", text: "Draft 2", showsDraft: true });
    expect(pillView({ ...base, status: "loading", label: null }).showsDraft).toBe(false);
  });

  test("changes: lime with the count", () => {
    expect(pillView({ ...base, count: 3 })).toMatchObject({ text: "Review 3 changes", lime: true, chip: 3, canPublish: true, showsDraft: false });
    expect(pillView({ ...base, count: 1 }).tipDetail).toBe("1 unpublished change · saved");
    expect(pillView({ ...base, count: 1 }).text).toBe("Review 1 change");
  });

  test("saving: spinner, keeps lime and count, publish waits (errors go to a toast)", () => {
    expect(pillView({ ...base, count: 3, saving: true })).toMatchObject({ slot: "saving", lime: true, chip: 3, text: "Review 3 changes", canPublish: false, tipDetail: "Saving…" });
  });
});
