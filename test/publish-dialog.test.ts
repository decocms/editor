import { describe, expect, test } from "bun:test";
import { autoNote, blockComparePath, changeDigest, compareUrls, diffParts, lineDiff, previewFromSettings, publishChanges } from "../web/editor/publish-dialog";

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
  test("a block compares on a page that uses it, not on / (a root redirect drops __draft)", () => {
    const entries = {
      posts: { version: "1", meta: { type: "loader" } },
      featured: { version: "1", meta: { type: "section", refs: ["posts"] } },
      "pages-blog": { version: "1", meta: { type: "page", path: "/blog", refs: ["featured"] } },
      "pages-new": { version: "1", meta: { type: "page", path: "/a-new", refs: ["posts"] } },
      "pages-item": { version: "1", meta: { type: "page", path: "/p/:slug", refs: ["posts"] } },
      popup: { version: "1", meta: { type: "section" } },
    };
    const idx = { ...index, entries } as never;
    const added = { "pages-new": { kind: "set", version: "1", baseVersion: null } } as const;
    expect(blockComparePath("posts", idx, added)).toBe("/blog");
    expect(blockComparePath("posts", idx, null)).toBe("/a-new");
    expect(blockComparePath("popup", idx, null)).toBe("/");
  });
  test("line diff", () => {
    expect(lineDiff(["a", "b"], ["a", "c"]).map((r) => r.op + r.line)).toEqual([" a", "-b", "+c"]);
  });
  test("line diff matches the common head and tail, so a small edit in a big block is not all removed and added", () => {
    const a = Array.from({ length: 5000 }, (_, k) => `line ${k}`);
    const b = a.with(3000, "changed");
    const rows = lineDiff(a, b);
    expect(rows.filter((r) => r.op !== " ").map((r) => r.op + r.line)).toEqual(["-line 3000", "+changed"]);
    expect(rows).toHaveLength(5001);
    expect(lineDiff([], ["a"]).map((r) => r.op + r.line)).toEqual(["+a"]);
    expect(lineDiff(["a"], []).map((r) => r.op + r.line)).toEqual(["-a"]);
    expect(lineDiff(["a", "a"], ["a"]).map((r) => r.op + r.line)).toEqual([" a", "-a"]);
  });
  test("diff parts keep 3 lines around each change and collapse the rest", () => {
    const a = Array.from({ length: 100 }, (_, k) => `${k}`);
    const parts = diffParts(lineDiff(a, a.with(50, "x")));
    expect(parts.map((p) => `${p.kind}:${p.rows.length}`)).toEqual(["gap:47", "rows:8", "gap:46"]);
    expect(parts[1]!.rows.map((r) => r.op + r.line)).toEqual([" 47", " 48", " 49", "-50", "+x", " 51", " 52", " 53"]);
  });
  test("diff parts show a one-line gap and join it to the rows around it", () => {
    const a = Array.from({ length: 9 }, (_, k) => `${k}`);
    const parts = diffParts(lineDiff(a, a.with(0, "x").with(8, "y")));
    expect(parts.map((p) => `${p.kind}:${p.rows.length}`)).toEqual(["rows:11"]);
  });
  test("diff parts with no change are one gap, and an empty diff has no parts", () => {
    expect(diffParts(lineDiff(["a", "b", "c"], ["a", "b", "c"])).map((p) => p.kind)).toEqual(["gap"]);
    expect(diffParts(lineDiff([], []))).toEqual([]);
  });

  test("before/after only when the settings name a preview address", () => {
    expect(previewFromSettings(null)).toBe(false);
    expect(previewFromSettings({ previewServerUrl: null, productionUrl: null })).toBe(false);
    expect(previewFromSettings({ previewServerUrl: "  ", productionUrl: "" })).toBe(false);
    expect(previewFromSettings({ previewServerUrl: "https://preview.example.com", productionUrl: null })).toBe(true);
    expect(previewFromSettings({ previewServerUrl: null, productionUrl: "https://www.example.com" })).toBe(true);
  });
});
