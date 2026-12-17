import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AddVariantPill, SeoPill } from "../web/editor/variant-pill";

describe("the page header's pills", () => {
  test("SEO shows the effective title in its tooltip", () => {
    const html = renderToStaticMarkup(<SeoPill title="deco for capybaras" onOpen={() => {}} />);
    expect(html).toContain("SEO");
    expect(html).toContain('title="SEO: deco for capybaras"');
  });
  test("SEO with no title names the action", () => {
    expect(renderToStaticMarkup(<SeoPill onOpen={() => {}} />)).toContain('title="Edit SEO"');
  });
  test("+ variant is outline, as SEO is", () => {
    const add = renderToStaticMarkup(<AddVariantPill onAdd={() => {}} />);
    const seo = renderToStaticMarkup(<SeoPill onOpen={() => {}} />);
    expect(add).not.toContain("border-dashed");
    const cls = (h: string) => h.match(/class="([^"]+)"/)![1];
    expect(cls(add)).toBe(cls(seo));
  });
});
