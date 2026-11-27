import { describe, expect, test } from "bun:test";
import { cmsRouteAllowed } from "../src/studio";
import { blockLabel, pagesOf, type ContentIndex } from "../web/editor/cms";

describe("cms proxy allowlist", () => {
  test("editing routes pass", () => {
    for (const [m, p] of [
      ["GET", "drafts"],
      ["POST", "drafts"],
      ["GET", "drafts/Draft-1"],
      ["DELETE", "drafts/Draft-1"],
      ["POST", "drafts/Draft-1/rpc"],
      ["POST", "drafts/feat%2Fx/publish"],
      ["GET", "releases"],
      ["POST", "releases/abc/rollback"],
    ] as const)
      expect(cmsRouteAllowed(m, p)).toBe(true);
  });
  test("schema pushes, site tokens and odd paths are refused", () => {
    for (const [m, p] of [
      ["PUT", "schema"],
      ["GET", "site-tokens"],
      ["POST", "site-tokens"],
      ["GET", "drafts/a/b/rpc"],
      ["POST", "drafts/../schema"],
      ["DELETE", "releases"],
    ] as const)
      expect(cmsRouteAllowed(m, p)).toBe(false);
  });
});

describe("content helpers", () => {
  const index: ContentIndex = {
    revision: "r",
    resolvedRef: null,
    entries: {
      Header: { version: "1", meta: { type: "site-header" } },
      "pages-home": { version: "2", meta: { type: "page", path: "/" } },
      "pages-about-1a2b3c": { version: "3", meta: { type: "page", path: "/about" } },
      "pages-gone": { version: "4", meta: { type: "page", path: "/gone" } },
    },
    draft: { "pages-gone": { operation: "delete", version: "tombstone", editor: null } },
  };
  test("pages are the page types, home first, deleted ones left out", () => {
    const meta = { manifest: { blocks: { pages: { page: {} } } } } as never;
    expect(pagesOf(index, meta).map((p) => p.path)).toEqual(["/", "/about"]);
  });
  test("block labels", () => {
    expect(blockLabel("pages-Category%20Page-69217")).toBe("Category Page");
    expect(blockLabel("pages-home", { name: "Home Page" })).toBe("Home Page");
    expect(blockLabel("Header")).toBe("Header");
  });
});
