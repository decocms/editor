import { describe, expect, test } from "bun:test";
import { safeNext } from "../src/auth";
import { opensSiteData, siteDataSearch } from "../web/editor/settings-link";

describe("where login goes back to", () => {
  test("a path, and a path with a content link's query", () => {
    expect(safeNext("/acme/shop/content")).toBe("/acme/shop/content");
    expect(safeNext("/acme/shop/content?block=pages-Home-1&section=0&field=slides.2.cta.label")).toBe("/acme/shop/content?block=pages-Home-1&section=0&field=slides.2.cta.label");
    const place = "/acme/shop/editor?block=pages-Home-1&section=2-hero-banner.1abc&variant=1&path=%2Fshoes%2Fp&view=mobile&draft=bia-bbbbbbbb";
    expect(safeNext(place)).toBe(place);
    expect(safeNext("/acme/shop/content?block=Footer%20principal")).toBe("/acme/shop/content?block=Footer%20principal");
  });
  test("Site data in Settings, from its query or a #", () => {
    const path = `/acme/shop/settings${siteDataSearch(true)}`;
    expect(path).toBe("/acme/shop/settings?view=site-data");
    expect(safeNext(path)).toBe(path);
    expect([{ search: "?view=site-data", hash: "" }, { search: "", hash: "#site-data" }, { search: "?view=x", hash: "#preview-server" }].map(opensSiteData)).toEqual([true, true, false]);
    expect([siteDataSearch(true, "?a=1"), siteDataSearch(false, "?a=1&view=site-data"), siteDataSearch(false, "?view=site-data")]).toEqual(["?a=1&view=site-data", "?a=1", ""]);
  });
  test("a query with characters that a browser does not escape, and the #", () => {
    for (const at of ["/acme/shop/content?block=pages-a*b", "/acme/shop/content?path=/busca/*", "/acme/shop/monitoring?levels=error,warn&at=12:30", "/acme/shop/settings#preview-server", "/acme/shop/content?block=a#b", "/acme/shop/content?block=Jos%C3%A9+(1)!~", "/@acme/shop", "/acme/shop%2Fx/editor", "/authorize?client_id=a:b:c&redirect_uri=https%3A%2F%2Fchat.example.com%2Fcb&scope=a+b"])
      expect(safeNext(at)).toBe(at);
    // It separates the parts of the login's cookie.
    expect(safeNext("/acme/shop/content?block=a|b")).toBe("/acme/shop/content?block=a%7Cb");
  });
  test("an address that is too long for the cookie comes back as its path", () => {
    expect(safeNext(`/acme/shop/content?block=${"a".repeat(3000)}`)).toHaveLength(3025);
    for (const v of ["a".repeat(5000), "%C3%A9".repeat(600)]) expect(safeNext(`/acme/shop/content?block=${v}`)).toBe("/acme/shop/content");
    expect(safeNext(`/${"a".repeat(5000)}`)).toBe("/");
  });
  test("whatever it answers stays on this site", () => {
    const bad = ["//evil.example", "///evil.example", "/\\evil.example", "\\\\evil.example", "/\t/evil.example", "/\n/evil.example", " //evil.example", "/.//evil.example", "/a/..//evil.example", "/%2e//evil.example", "/a/%2E%2e//evil.example", "https://evil.example", "https:evil.example", "javascript:alert(1)", "data:text/html,x", "@evil.example", "evil.example", "?a=b", "#a", "", "/é"];
    for (const v of bad) expect(safeNext(v)).toBe("/");
    // An escape in a path stays an escape, and `@` or a scheme inside a path or a query is only text.
    for (const v of ["/%2F%2Fevil.example", "/%5Cevil.example", "/%09/evil.example", "/@evil.example", "/x?next=//evil.example", "/x?a=javascript:alert(1)", "/x#//evil.example"]) {
      expect(safeNext(v)).toBe(v);
      expect(new URL(safeNext(v), "https://editor.test").origin).toBe("https://editor.test");
    }
  });
  test("never another site", () => {
    for (const bad of ["//evil.com", "https://evil.com", "/x?a=<script>", "/x?a=b c", "/x\\@evil.com", undefined]) expect(safeNext(bad)).toBe("/");
  });
});
