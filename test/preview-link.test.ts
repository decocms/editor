import { describe, expect, test } from "bun:test";
import { isTemplatePath, pageAt, sitePathOf } from "../web/editor/preview-link";

const SITES = ["https://preview.acme.com/?__draft=x", "https://www.acme.com", null];

describe("sitePathOf", () => {
  test("a link on the preview or on production is a path of the site", () => {
    expect(sitePathOf("https://preview.acme.com/vitaminas", SITES)).toBe("/vitaminas");
    expect(sitePathOf("https://www.acme.com/busca?q=a&page=2", SITES)).toBe("/busca?q=a&page=2");
  });
  test("the link's own draft pointer is dropped", () => {
    expect(sitePathOf("https://preview.acme.com/a?__draft=other&x=1", SITES)).toBe("/a?x=1");
  });
  test("another site, or not a URL, is null", () => {
    expect(sitePathOf("https://evil.com/a", SITES)).toBeNull();
    expect(sitePathOf("nope", SITES)).toBeNull();
  });
  test("a path never names another host", () => {
    const path = sitePathOf("https://preview.acme.com//evil.com/a", SITES)!;
    expect(new URL(path, "https://preview.acme.com").host).toBe("preview.acme.com");
  });
});

describe("pageAt", () => {
  const pages = ["/", "/*", "/:slug/p", "/vitaminas", "/busca", ""].map((path) => ({ name: path, path }));
  const at = (path: string) => pageAt(pages, path)?.name ?? null;
  test("exact, then parameter, then splat, as the runtime", () => {
    expect(at("/")).toBe("/");
    expect(at("/vitaminas/")).toBe("/vitaminas");
    expect(at("/busca?q=dipirona")).toBe("/busca");
    expect(at("/dipirona-500mg/p")).toBe("/:slug/p");
    expect(at("/a/b/c")).toBe("/*");
  });
  test("no page answers", () => expect(pageAt([{ path: "/a" }], "/b")).toBeNull());
});

test("isTemplatePath", () => {
  expect(["/:slug/p", "/busca/*", "/*"].every(isTemplatePath)).toBe(true);
  expect(["/", "/a-b", ""].some(isTemplatePath)).toBe(false);
});
