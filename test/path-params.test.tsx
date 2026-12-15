// A template page's params: read from an address, filled into the preview's address, and suggested from addresses seen.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { EditableAddress, filledPath, paramsOf, suggestionsOf, valuesOf } from "../web/editor/path-params";

describe("path params", () => {
  test("lists :params and the wildcard in order", () => {
    expect(paramsOf("/:slug/p")).toEqual(["slug"]);
    expect(paramsOf("/busca/*")).toEqual(["*"]);
    expect(paramsOf("/:cat/:slug")).toEqual(["cat", "slug"]);
    expect(paramsOf("/about")).toEqual([]);
  });
  test("reads values from an address of the template", () => {
    expect(valuesOf("/:slug/p", "/sabonete-x/p?skuId=1")).toEqual({ slug: "sabonete-x" });
    expect(valuesOf("/*", "/feminino/vestidos")).toEqual({ "*": "feminino/vestidos" });
    expect(valuesOf("/:slug/p", "/a/b/p")).toBeNull();
    expect(valuesOf("/:slug/p", "/caf%C3%A9/p")).toEqual({ slug: "café" });
  });
  test("fills the address only when every param has a value", () => {
    expect(filledPath("/:slug/p", { slug: "x" })).toBe("/x/p");
    expect(filledPath("/:slug/p", { slug: " " })).toBeNull();
    expect(filledPath("/*", { "*": "a/b" })).toBe("/a/b");
  });
  test("suggests seen values, most recent first, once", () => {
    expect(suggestionsOf("/:slug/p", "slug", ["/a/p", "/b/p", "/a/p", "/other"])).toEqual(["a", "b"]);
  });
  test("shows the address with each param as a segment to click", () => {
    const empty = renderToStaticMarkup(<EditableAddress template="/:slug/p" values={{}} seen={[]} onChange={() => {}} />);
    expect(empty).toContain(">:slug<");
    expect(empty).toContain(">/p<");
    expect(empty).toContain("border-dashed");
    const filled = renderToStaticMarkup(<EditableAddress template="/:slug/p" values={{ slug: "tenis" }} seen={[]} onChange={() => {}} />);
    expect(filled).toContain(">tenis<");
    expect(filled).not.toContain("border-dashed");
  });
});
