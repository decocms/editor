// Content links in this editor's address (web/editor/content-link.tsx): built, read back, taken once.
import { createRoot, useDom } from "./dom";
import { describe, expect, test } from "bun:test";
import { act } from "react";
import { EDITOR_ORIGIN_META } from "../web/studio-modules-origin";
import { LinkSiteProvider, useContentLink, contentLinkUrl, parseContentLink, resetContentLink, takeContentLink } from "../web/editor/content-link";

useDom();

describe("content links", () => {
  test("a section field, a block and a block field read back as they were built", () => {
    for (const link of [{ block: "pages-Home-1", section: 2, field: "slides.2.cta.label" }, { block: "Footer principal" }, { block: "Header", field: "nav.0.href" }]) {
      const url = contentLinkUrl("https://editor.decocms.com", "acme", "shop", link);
      expect(url.startsWith("https://editor.decocms.com/acme/shop/content?block=")).toBe(true);
      expect(parseContentLink(new URL(url).search)).toEqual(link);
    }
  });

  test("no block: no link; a section that is not a whole number is left out", () => {
    expect(parseContentLink("?field=a")).toBeNull();
    expect(parseContentLink("?block=x&section=-1&field=")).toEqual({ block: "x" });
    expect(parseContentLink("?block=x&section=1.5")).toEqual({ block: "x" });
  });

  test("taken once, and the address keeps the rest of its query", () => {
    history.replaceState(null, "", "/acme/shop/content?block=pages-Home-1&section=0&field=title&x=1#h");
    resetContentLink();
    expect(takeContentLink()).toEqual({ block: "pages-Home-1", section: 0, field: "title" });
    expect(location.pathname + location.search + location.hash).toBe("/acme/shop/content?x=1#h");
    history.replaceState(null, "", "/acme/shop/content?block=b");
    expect(takeContentLink()).toBeNull();
  });

  test("in a host's frame, a link goes to the editor's address, not to the frame's", async () => {
    const meta = document.head.appendChild(document.createElement("meta"));
    meta.name = EDITOR_ORIGIN_META;
    meta.content = "https://editor.example.com";
    let url = "";
    const Copy = () => ((url = useContentLink()!({ block: "Header" })), null);
    const root = createRoot(document.createElement("div"));
    await act(async () => root.render(<LinkSiteProvider value={{ org: "acme", site: "shop" }}><Copy /></LinkSiteProvider>));
    expect(url).toBe("https://editor.example.com/acme/shop/content?block=Header");
    await act(async () => root.unmount());
    meta.remove();
  });
});
