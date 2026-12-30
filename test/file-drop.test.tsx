// The outline of a file drop (web/editor/ui/file-drop.tsx), in the Assets screen and in the picker of a field: over all of
// the content and outside what scrolls. That nothing covers or cuts it is seen in a browser.
import { afterEach, describe, expect, test } from "bun:test";
import { notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot, useDom } from "./dom";
import { FakeCms, longMeta, tick } from "./editor-harness";
import { AssetPicker, AssetsProvider, useAssetUpload, type AssetsApi } from "../web/editor/assets";
import { AssetsGallery } from "../web/editor/assets-gallery";
import { EditorProvider } from "../web/editor/store";

useDom();
let root: Root | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const file = new File(["x"], "new.png", { type: "image/png" });
const Picker = () => <AssetPicker open value="" onOpenChange={() => {}} onPick={() => {}} only="image" upload={useAssetUpload(true)} />;
async function show(view: "screen" | "picker", items = ["boot.png", "coat.png"]) {
  const uploads: string[] = [];
  const api: AssetsApi = {
    list: async () => ({ storage: { id: "s", name: "shop", publicUrlBase: null }, items: items.map((key) => ({ key, size: 1, lastModified: null, publicUrl: `https://assets.example.com/${key}` })), next: "more" }),
    // It does not end: the picker of one file closes when it does.
    upload: (f) => (uploads.push(f.name), new Promise(() => {})),
    remove: async () => {},
  };
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root!.render(
      <EditorProvider org="acme" site="shop" client={new FakeCms({}, longMeta(1)).client()} person="ana@example.com" canWrite>
        <QueryClientProvider client={new QueryClient()}>
          <AssetsProvider api={api}>{view === "screen" ? <AssetsGallery api={api} canUpload /> : <Picker />}</AssetsProvider>
        </QueryClientProvider>
      </EditorProvider>,
    ),
  );
  for (let i = 0; i < 6; i++) await tick();
  return uploads;
}
// A mutation tells React at once, not in a later timer that `act` would miss.
notifyManager.setScheduler(queueMicrotask);
const outline = () => document.querySelector("[data-drop-outline]");
const send = async (type: string, at: Element, { to = null, types = ["Files"] }: { to?: Element | null; types?: string[] } = {}) => {
  const e = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(e, "dataTransfer", { value: { files: types.includes("Files") ? [file] : [], types } });
  Object.defineProperty(e, "relatedTarget", { value: to });
  await act(async () => void at.dispatchEvent(e));
  return e;
};

describe.each(["screen", "picker"] as const)("files over the %s", (view) => {
  const tile = () => document.querySelector("[data-phase] img")!.closest("button")!;
  test("the outline is outside the list that scrolls and after all of the content, and the pointer goes through it", async () => {
    await show(view);
    await send("dragover", tile());
    expect(outline()!.closest("[data-phase]")).toBeNull();
    expect(outline()!.parentElement!.lastElementChild).toBe(outline());
    expect(outline()!.parentElement!.contains(tile())).toBe(true);
    expect(outline()!.className).toContain("pointer-events-none");
  });
  test("it stays while the pointer goes from one file to another, also in a browser that names no target, and goes when it leaves", async () => {
    await show(view);
    const place = tile();
    await send("dragover", place);
    await send("dragleave", place, { to: place.parentElement });
    await tick(130);
    expect(outline()).not.toBeNull();
    await send("dragleave", place);
    await send("dragover", place);
    await tick(130);
    expect(outline()).not.toBeNull();
    await send("dragleave", place);
    await tick(130);
    expect(outline()).toBeNull();
  });
  test("a drop on a file of the list, or on the outline's place, sends it once", async () => {
    const uploads = await show(view);
    await send("dragover", tile());
    expect((await send("drop", tile())).defaultPrevented).toBe(true);
    expect([uploads, outline()]).toEqual([["new.png"], null]);
  });
  test("a dragged text is not a file", async () => {
    await show(view);
    expect((await send("dragover", tile(), { types: ["text/plain"] })).defaultPrevented).toBe(false);
    expect(outline()).toBeNull();
  });
  test("an empty library takes a drop too", async () => {
    const uploads = await show(view, []);
    const body = document.querySelector("[data-phase]")!;
    await send("dragover", body);
    expect(outline()).not.toBeNull();
    await send("drop", body);
    expect(uploads).toEqual(["new.png"]);
  });
});
test("the title and the buttons of the picker take a drop; while a file is sent, another is stopped and not sent", async () => {
  const uploads = await show("picker");
  const title = document.querySelector("[role=dialog] h2")!;
  await send("dragover", title);
  expect(outline()!.parentElement).toBe(document.querySelector("[role=dialog]"));
  await send("drop", title);
  await tick();
  await send("dragover", title);
  expect(outline()).toBeNull();
  expect((await send("drop", title)).defaultPrevented).toBe(true);
  expect(uploads).toEqual(["new.png"]);
});
