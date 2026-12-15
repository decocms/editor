// The site's avatar carries its org's logo small in the corner, as deco.chat draws an agent with its owner.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SiteAvatar } from "../web/ui/components/site-avatar";

describe("SiteAvatar", () => {
  test("the site with its org as a badge, ringed by the surface", () => {
    const html = renderToStaticMarkup(<SiteAvatar title="Loja Dass" org={{ name: "Grupo Dass" }} size="base" surface="popover" />);
    expect(html).toContain('data-slot="site-avatar"');
    expect(html).toContain('data-slot="site-avatar-org"');
    expect(html).toContain("ring-popover");
    expect(html).toContain("-right-1.5 -bottom-1.5 size-5");
    expect(html).toContain("title=\"Grupo Dass\"");
  });
  test("no org: the site alone", () => {
    const html = renderToStaticMarkup(<SiteAvatar title="Loja" size="sm" />);
    expect(html).not.toContain("site-avatar-org");
  });
});
