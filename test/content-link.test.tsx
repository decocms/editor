// "Copy link" (web/editor/content-link.tsx): the address of what is open, with the same draft; also from a host's frame.
import { createRoot, useDom } from "./dom";
import { describe, expect, test } from "bun:test";
import { act, type ReactNode } from "react";
import { EDITOR_ORIGIN_META } from "../web/studio-modules-origin";
import { LinkPlaceProvider, LinkScopeProvider, LinkSiteProvider, SavedBlockScope, useContentLink, useLinkScope, type ContentLink, type LinkPlace } from "../web/editor/content-link";

useDom();

const linkIn = async (link: ContentLink | null, wrap: (c: ReactNode) => ReactNode, site: { org: string; site: string } | null = { org: "acme", site: "shop" }) => {
  let url: string | null = "";
  const Copy = () => {
    const of = useContentLink();
    const scope = useLinkScope();
    url = of ? of(link ?? scope!) : null;
    return null;
  };
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<LinkSiteProvider value={site}>{wrap(<Copy />)}</LinkSiteProvider>));
  await act(async () => root.unmount());
  return url;
};
const preview: LinkPlace = { tab: "editor", open: () => ({ block: "pages-Home-1", variant: 1, mobile: true, path: "/x", draft: "ana-aaaaaaaa" }), section: (i) => ({ index: i, type: "hero", mark: "1" }) };
const inside = (view: LinkPlace) => (c: ReactNode) => <LinkPlaceProvider value={view}>{c}</LinkPlaceProvider>;

describe("content links", () => {
  test("a field of a section, with the open page's variant, address, device and draft", async () => {
    expect(await linkIn({ block: "pages-Home-1", section: 2, field: "slides.0.label" }, inside(preview))).toBe(
      "http://localhost/acme/shop/editor?block=pages-Home-1&section=2-hero.1&field=slides.0.label&variant=1&path=%2Fx&view=mobile&draft=ana-aaaaaaaa",
    );
  });
  test("another block than the open page: only the draft is the same", async () => {
    expect(await linkIn({ block: "Header", field: "nav" }, inside({ ...preview, tab: "content" }))).toBe("http://localhost/acme/shop/content?block=Header&field=nav&draft=ana-aaaaaaaa");
  });
  test("a saved block's form: in Preview its link names the page and the section, in Content the block", async () => {
    const form = (view: LinkPlace) => (c: ReactNode) => inside(view)(<LinkScopeProvider block="pages-Home-1" section={0}><SavedBlockScope name="Header">{c}</SavedBlockScope></LinkScopeProvider>);
    expect(await linkIn(null, form(preview))).toContain("/editor?block=pages-Home-1&section=0-hero.1&");
    expect(await linkIn(null, form({ ...preview, tab: "content" }))).toContain("/content?block=Header&");
  });
  test("no site: no link", async () => {
    expect(await linkIn({ block: "Header" }, (c) => c, null)).toBeNull();
  });
  test("in a host's frame, a link goes to the editor's address, with the same query", async () => {
    const meta = document.head.appendChild(document.createElement("meta"));
    meta.name = EDITOR_ORIGIN_META;
    meta.content = "https://editor.example.com";
    const link = { block: "pages-Home-1", section: 2 };
    const there = await linkIn(link, inside(preview));
    meta.remove();
    expect(there).toBe((await linkIn(link, inside(preview)))!.replace("http://localhost", "https://editor.example.com"));
    expect(there).toStartWith("https://editor.example.com/acme/shop/editor?");
  });
});
