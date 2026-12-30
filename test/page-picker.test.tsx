// The Editor's page picker: changed pages first, search by name or path, and the new page Studio's dialog creates.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PagePicker, emptyPageBody, groupPages, newPageKey, newPagePathError } from "../web/editor/page-picker";

const pages = [
  { name: "home", path: "/", label: "Home Page", changed: false },
  { name: "pdp", path: "/:slug/p", label: "pdp", changed: true },
  { name: "promo", path: "/40-off", label: "Black Friday", changed: false },
];

describe("groupPages", () => {
  test("puts changed pages first, keeping order", () => {
    const g = groupPages(pages, "");
    expect(g.changed.map((p) => p.name)).toEqual(["pdp"]);
    expect(g.rest.map((p) => p.name)).toEqual(["home", "promo"]);
  });
  test("filters by name or path, case-insensitively", () => {
    expect(groupPages(pages, "black").rest.map((p) => p.name)).toEqual(["promo"]);
    expect(groupPages(pages, "40-OFF").rest.map((p) => p.name)).toEqual(["promo"]);
    expect(groupPages(pages, "slug").changed.map((p) => p.name)).toEqual(["pdp"]);
    expect(groupPages([{ name: "promo", path: "/promocao", label: "Promoção", changed: false }], "PROMOCAO").rest).toHaveLength(1);
    expect(groupPages(pages, "nothing")).toEqual({ changed: [], rest: [] });
  });
});

describe("newPagePathError", () => {
  test("Studio's messages", () => {
    expect(newPagePathError("  ", pages)).toBe("Path is required.");
    expect(newPagePathError("about", pages)).toBe("Path must start with / and must not contain .. or //.");
    expect(newPagePathError("//x", pages)).toBe("Path must start with / and must not contain .. or //.");
    expect(newPagePathError("/40-off/", pages)).toBe('A page with path "/40-off/" already exists.');
    expect(newPagePathError("/new", pages)).toBeNull();
  });
});

describe("new page", () => {
  test("key as Studio names it", () => {
    expect(newPageKey("My Page")).toMatch(/^pages-My%20Page-[0-9a-f-]{36}$/);
  });
  test("no schema published: Blocks' built-in page", () => {
    expect(emptyPageBody("A", "/a", null, "missing")).toEqual({ name: "A", path: "/a", sections: [], __resolveType: "page" });
  });
  test("schema not read yet: refuses rather than guess", () => {
    expect(() => emptyPageBody("A", "/a", null, "unknown")).toThrow("The site is still loading. Try again in a moment.");
  });
});

describe("PagePicker trigger", () => {
  test("shows the open page's name and path", () => {
    const html = renderToStaticMarkup(<PagePicker pages={pages} current="home" label="Home Page" path="/" onPick={() => {}} onAdd={() => {}} />);
    expect(html).toContain("Home Page");
    expect(html).toContain('aria-label="Page"');
  });
});
