import { describe, expect, test } from "bun:test";
import { safeNext } from "../src/auth";
import { opensSiteData, siteDataSearch } from "../web/editor/settings-link";

describe("where login goes back to", () => {
  test("a path, and a path with a content link's query", () => {
    expect(safeNext("/acme/shop/content")).toBe("/acme/shop/content");
    expect(safeNext("/acme/shop/content?block=pages-Home-1&section=0&field=slides.2.cta.label")).toBe("/acme/shop/content?block=pages-Home-1&section=0&field=slides.2.cta.label");
    expect(safeNext("/acme/shop/content?block=Footer%20principal")).toBe("/acme/shop/content?block=Footer%20principal");
  });
  test("Site data in Settings, from its query or its older #", () => {
    const path = `/acme/shop/settings${siteDataSearch(true)}`;
    expect(path).toBe("/acme/shop/settings?view=site-data");
    expect(safeNext(path)).toBe(path);
    expect([{ search: "?view=site-data", hash: "" }, { search: "", hash: "#site-data" }, { search: "?view=x", hash: "#preview-server" }].map(opensSiteData)).toEqual([true, true, false]);
    expect([siteDataSearch(true, "?a=1"), siteDataSearch(false, "?a=1&view=site-data"), siteDataSearch(false, "?view=site-data")]).toEqual(["?a=1&view=site-data", "?a=1", ""]);
  });
  test("never another site", () => {
    for (const bad of ["//evil.com", "https://evil.com", "/x?a=<script>", "/x?a=b c", "/x\\@evil.com", undefined]) expect(safeNext(bad)).toBe("/");
  });
});
