import { describe, expect, test } from "bun:test";
import { autoNote, changeDigest, compareUrls, lineDiff, previewFromSettings, publishChanges } from "../web/editor/publish-dialog";

const index = {
  revision: "r",
  resolvedRef: null,
  draft: {},
  entries: { "pages-Home-1a2b3c": { version: "1", meta: { type: "page", path: "/" } }, footer: { version: "1", meta: { type: "section" } } },
};

describe("publish dialog", () => {
  test("pages and blocks as Studio's cards, with an auto note", () => {
    const s = publishChanges(
      { "pages-Home-1a2b3c": { kind: "set", version: "2", baseVersion: "1" }, footer: { kind: "set", version: "2", baseVersion: "1" }, sale: { kind: "set", version: "1", baseVersion: null } },
      index as never,
      null,
    );
    expect(s.pages.map((p) => [p.label, p.pagePath, p.status])).toEqual([["Home", "/", "edited"]]);
    expect(s.blocks.map((b) => [b.name, b.status])).toEqual([["footer", "edited"], ["sale", "new"]]);
    expect(autoNote(s)).toBe("Updated Home and changed footer and sale");
  });
  test("digest counts sections and fields", () => {
    const page = { name: "p", label: "Home", kind: "page", status: "edited", pagePath: "/" } as const;
    const sides = { kind: "set", version: "2", baseVersion: "1", before: { sections: [{ a: 1 }, { b: 1 }], seo: 1 }, after: { sections: [{ a: 2 }, { b: 1 }], seo: 2 } } as const;
    expect(changeDigest(page, sides as never)).toEqual(["1 section changed", "Page settings changed"]);
  });
  test("before is the live page (__draft=off), after the draft", () => {
    const u = compareUrls((p) => `https://site.example${p}?__draft=ptr`, "/p", "mobile");
    expect(new URL(u.before!).searchParams.get("__draft")).toBe("off");
    expect(new URL(u.after!).searchParams.get("__draft")).toBe("ptr");
    expect(new URL(u.after!).searchParams.get("deviceHint")).toBe("mobile");
    expect(compareUrls(() => "x", "/p/:slug", "desktop").after).toBeNull();
  });
  test("line diff", () => {
    expect(lineDiff(["a", "b"], ["a", "c"]).map((r) => r.op + r.line)).toEqual([" a", "-b", "+c"]);
  });

  test("before/after only when the settings name a preview address", () => {
    expect(previewFromSettings(null)).toBe(false);
    expect(previewFromSettings({ previewServerUrl: null, productionUrl: null })).toBe(false);
    expect(previewFromSettings({ previewServerUrl: "  ", productionUrl: "" })).toBe(false);
    expect(previewFromSettings({ previewServerUrl: "https://preview.example.com", productionUrl: null })).toBe(true);
    expect(previewFromSettings({ previewServerUrl: null, productionUrl: "https://www.example.com" })).toBe(true);
  });
});
