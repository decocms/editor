// The editor's regions carry a `data-fs-editor-*` attribute: Deco Analytics anchors a click to the outermost one
// (decocms/analytics shared/anchor.ts), so the editor's heatmap tells the sections list from the form, the preview bar,
// the pill or a dialog. No visual change: an empty attribute only.
import { useDom } from "./dom";
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { FakeCms, click, longMeta, mountContent } from "./editor-harness";

useDom();

/** decocms/analytics shared/anchor.ts (ANCHOR_VERSION 1): a component root is a `data-fs-*` name of `[a-z0-9-]` that
 *  is not a page wrapper. */
const WRAPPER = /^(home|page|layout|content|main|root|wrapper|container|region|grid)$/;
const isRoot = (attr: string) => /^data-fs-[a-z0-9-]+$/.test(attr) && !WRAPPER.test(attr.slice(8));

/** Each region, the file that draws it. */
const REGIONS: Record<string, string> = {
  "data-fs-editor-topbar": "web/selector.tsx",
  "data-fs-editor-nav": "web/standalone.tsx",
  "data-fs-editor-pill": "web/editor/pill.tsx",
  "data-fs-editor-preview-bar": "web/editor/content.tsx",
  "data-fs-editor-sections": "web/editor/content.tsx",
  "data-fs-editor-form": "web/editor/form-panel.tsx",
  "data-fs-editor-publish": "web/editor/publish-dialog.tsx",
  "data-fs-editor-page-picker": "web/editor/page-picker.tsx",
  "data-fs-editor-drafts": "web/editor/draft-bar.tsx",
  "data-fs-editor-assets": "web/editor/assets-gallery.tsx",
  "data-fs-editor-asset-picker": "web/editor/assets.tsx",
};
const root = new URL("..", import.meta.url).pathname;

describe("regions", () => {
  test("each name is a component root for the heatmap, and is in the file that draws it", () => {
    for (const [attr, file] of Object.entries(REGIONS)) {
      expect(isRoot(attr)).toBe(true);
      expect(readFileSync(`${root}${file}`, "utf8")).toContain(`${attr}=""`);
    }
  });

  let unmount: (() => Promise<void>) | null = null;
  afterEach(async () => {
    await unmount?.();
    unmount = null;
  });

  test("the Content view draws the preview bar, the sections list and, for an open section, the form", async () => {
    const page = { __resolveType: "page", name: "Home", path: "/", sections: [{ __resolveType: "site/sections/Long.tsx", field1: "a" }] };
    const m = await mountContent(new FakeCms({ "pages-home": page }, longMeta(1)));
    unmount = m.unmount;
    expect(document.querySelectorAll("[data-fs-editor-preview-bar]")).toHaveLength(1);
    const list = document.querySelector("[data-fs-editor-sections]");
    expect(list).not.toBeNull();
    expect(document.querySelector("[data-fs-editor-form]")).toBeNull();
    await click(list!.querySelector("[role=button][aria-roledescription=sortable]"));
    expect(document.querySelector("[data-fs-editor-form]")).not.toBeNull();
    expect(document.querySelector("[data-fs-editor-sections]")).toBeNull();
    // Regions do not nest, except the preview bar's own controls: the outermost would take every click.
    for (const el of document.querySelectorAll("[data-fs-editor-form],[data-fs-editor-sections]"))
      expect(el.parentElement?.closest("[data-fs-editor-preview-bar],[data-fs-editor-form],[data-fs-editor-sections]") ?? null).toBeNull();
  });
});
