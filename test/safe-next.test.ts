import { describe, expect, test } from "bun:test";
import { safeNext } from "../src/auth";

describe("where login goes back to", () => {
  test("a path, and a path with a content link's query", () => {
    expect(safeNext("/acme/shop/content")).toBe("/acme/shop/content");
    expect(safeNext("/acme/shop/content?block=pages-Home-1&section=0&field=slides.2.cta.label")).toBe("/acme/shop/content?block=pages-Home-1&section=0&field=slides.2.cta.label");
    expect(safeNext("/acme/shop/content?block=Footer%20principal")).toBe("/acme/shop/content?block=Footer%20principal");
  });
  test("never another site", () => {
    for (const bad of ["//evil.com", "https://evil.com", "/x?a=<script>", "/x?a=b c", "/x\\@evil.com", undefined]) expect(safeNext(bad)).toBe("/");
  });
});
