// After this tab's own publish, the draft is read again and its preview address gets a new `__draft` pointer (live
// moved). Live over the emptied draft is what the frame already shows, so the preview does not ask the page for an HTML
// swap (one that, on a site whose draft render is cold after a publish, hung until the bar's 15 s timeout and a reload).
// A save's pointer, and a later pointer change, still swap as before.
import "../dom";
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { act } from "react";
import type { CmsClient } from "../../web/editor/cms";
import { DraftPreview } from "../../web/editor/content";
import { EditorProvider, useEditor, type EditorState } from "../../web/editor/store";
import { studioModuleUrl } from "../../web/studio/studio-modules/messages";
import { createRoot, FakeCms, longMeta, tick } from "../editor-harness";

setDefaultTimeout(30_000);

const SITE = "https://preview.example";
const at = (token: string) => `${SITE}/?__draft=${encodeURIComponent(`drafts.example/sites/shop/drafts/ana-draft001/index.json@${token}`)}`;
const section = (title: string) => ({ __resolveType: "site/sections/Long.tsx", field1: title });
const page = (title: string) => ({ __resolveType: "page", name: "Home", path: "/", sections: [section(title)] });

let cleanup: (() => Promise<void>) | null = null;
afterEach(async () => {
  await cleanup?.();
  cleanup = null;
});

/** The preview of the home page over a draft whose pointer moves on a publish, a save, or someone else's change. */
async function open() {
  const cms = new FakeCms({ "pages-home": page("Hello") }, longMeta(1));
  cms.previewUrl = at("tok1");
  let pointer = at("tok1");
  const base = cms.client();
  const draft = () => ({ name: "ana-draft001", slug: "ana-draft001", createdBy: "ana", via: "web", createdAt: "2026-01-01T00:00:00Z", previewUrl: pointer });
  const published: string[] = [];
  const client = Object.assign(Object.create(null), base, {
    listDrafts: async () => [draft()],
    getDraft: async () => (await new Promise((r) => setTimeout(r, 1)), draft()),
    publish: async () => {
      await new Promise((r) => setTimeout(r, 1));
      published.push("ana-draft001");
      pointer = at(`pub${published.length}`);
      return { result: "published", revision: `rel${published.length}` };
    },
    // A save answers with the draft and its new pointer (`cms.draft`).
    save: async (...args: unknown[]) => {
      const r = await (base as unknown as { save(...a: unknown[]): Promise<Record<string, unknown>> }).save(...args);
      pointer = at(`save${cms.saves.length}`);
      return { ...r, draft: draft() };
    },
  }) as CmsClient;
  const ref: { ed: EditorState | null } = { ed: null };
  const Grab = () => ((ref.ed = useEditor()), null);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <EditorProvider org="acme" site="shop" client={client} person="ana@example.com" userId="ana" previewFromSettings>
        <Grab />
        <DraftPreview path="/" page="pages-home" />
      </EditorProvider>,
    ),
  );
  for (let i = 0; i < 20 && !document.querySelector("iframe"); i++) await tick();
  const ed = () => ref.ed!;
  await act(() => ed().load(["pages-home"]));
  await tick();
  // The page's document: it says deco:ready, loads HTML swap, and records what the editor asks of it.
  const asked: Array<{ type: string; url?: string; id?: number }> = [];
  const frames = () => [...document.querySelectorAll("iframe")];
  const frame = frames()[0]!;
  const win = { postMessage: (m: { type: string; url?: string; id?: number }) => void asked.push(m) } as unknown as Window;
  Object.defineProperty(frame, "contentWindow", { value: win, configurable: true });
  const say = (data: unknown) => act(async () => void window.dispatchEvent(new MessageEvent("message", { data, origin: SITE, source: win as never })));
  await act(async () => void frame.dispatchEvent(new Event("load")));
  await say({ type: "deco:ready" });
  await say({ type: "deco:loaded", url: studioModuleUrl(location.origin, "html-swap", process.env.EDITOR_BUILD ?? "") });
  // The first load's bar ends after its grace.
  for (let i = 0; i < 40 && document.querySelector('[role="progressbar"]'); i++) await tick(50);
  cleanup = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  const swaps = () => asked.filter((m) => m.type === "html-swap:refresh");
  return {
    cms,
    ed,
    frames,
    swaps,
    say,
    busy: () => !!document.querySelector('[role="progressbar"]'),
    /** Someone else changed the draft: the pointer moves, and this tab reads it (as the watch channel makes it). */
    otherChange: async (token: string) => {
      pointer = at(token);
      await act(() => ed().updatePage());
      for (let i = 0; i < 5; i++) await tick();
    },
  };
}

describe("the preview after this tab's own publish", () => {
  test("the publish's new pointer: no HTML swap, no reload, the bar idle; a later change of someone else swaps", async () => {
    const p = await open();
    expect(p.frames().map((f) => f.src)).toEqual([at("tok1")]);
    expect(p.swaps()).toEqual([]);
    expect(p.busy()).toBe(false);
    await act(async () => void (await p.ed().publish("")));
    for (let i = 0; i < 5; i++) await tick();
    // The store read the draft again: the address moved to the publish's pointer.
    expect(p.ed().previewOf("/")).toBe(at("pub1"));
    // Nothing asked of the page, and the frame is the same document (no reload, no frame loading behind it).
    expect(p.swaps()).toEqual([]);
    expect(p.frames().map((f) => f.src)).toEqual([at("tok1")]);
    expect(p.busy()).toBe(false);
    // Another person's change, still inside the publish's window: a pointer that is not the publish's, so it swaps.
    await p.otherChange("ana2");
    expect(p.swaps()).toHaveLength(1);
    expect(p.swaps()[0]!.url).toBe(at("ana2"));
    expect(p.busy()).toBe(true);
    await p.say({ type: "html-swap:end", id: p.swaps()[0]!.id });
    await tick(50);
    expect(p.frames()).toHaveLength(1);
  });

  test("a save right after the publish still swaps its pointer in", async () => {
    const p = await open();
    await act(async () => void (await p.ed().publish("")));
    for (let i = 0; i < 5; i++) await tick();
    expect(p.swaps()).toEqual([]);
    await act(async () => p.ed().edit("pages-home", page("After")));
    for (let i = 0; i < 100 && p.ed().unsaved; i++) await tick();
    for (let i = 0; i < 5; i++) await tick();
    expect(p.cms.saves).toHaveLength(1);
    expect(p.swaps()).toHaveLength(1);
    expect(p.swaps()[0]!.url).toBe(at("save1"));
  });

  test("without a publish of this tab, a new pointer swaps as before", async () => {
    const p = await open();
    await p.otherChange("ana2");
    expect(p.swaps().map((s) => s.url)).toEqual([at("ana2")]);
  });
});
