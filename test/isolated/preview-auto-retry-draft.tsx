// The automatic retry of a silent page as `DraftPreview` wires it (web/editor/content.tsx `autoRetry`), with the real
// grace and wait: the silent load's row, then one new `preview_load` row with `retried` whose reload counts as the
// preview's first load again (`final_step: first_load`).
import "../dom";
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { act } from "react";
import type { CmsClient } from "../../web/editor/cms";
import { DraftPreview, PREVIEW_AUTO_RETRY_MS } from "../../web/editor/content";
import { PREVIEW_READY_GRACE_MS, resetPreviewMounts, setEditorFlowSink, type EditorFlowProps } from "../../web/editor/perf";
import { EditorProvider } from "../../web/editor/store";
import { createRoot, FakeCms, longMeta, tick } from "../editor-harness";

setDefaultTimeout(30_000);

const SITE = "https://preview.example";
const at = (token: string) => `${SITE}/?__draft=${encodeURIComponent(`drafts.example/sites/shop/drafts/ana-draft001/index.json@${token}`)}`;
const section = (field1: string) => ({ __resolveType: "site/sections/Long.tsx", field1 });
const home = { __resolveType: "page", name: "Home", path: "/", sections: [section("one"), section("two")] };
const wire = { labels: ["", ""], kinds: ["normal" as const, "normal" as const], keys: [["site/sections/Long.tsx"], ["site/sections/Long.tsx"]] };
const wait = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));

let cleanup: (() => Promise<void>) | null = null;
afterEach(async () => {
  await cleanup?.();
  cleanup = null;
  setEditorFlowSink(null);
});

/** The page in `frame`: its load, and its deco:ready. */
function pageIn(frame: HTMLIFrameElement) {
  const win = { postMessage: () => {} } as unknown as Window;
  Object.defineProperty(frame, "contentWindow", { value: win, configurable: true });
  return {
    ready: () => act(async () => void window.dispatchEvent(new MessageEvent("message", { data: { type: "deco:ready" }, origin: SITE, source: win as never }))),
    loads: () => act(async () => void frame.dispatchEvent(new Event("load"))),
  };
}

test("DraftPreview: a silent page is loaded again once; the retried load is one row, retried, first_load", async () => {
  resetPreviewMounts();
  const sent: EditorFlowProps[] = [];
  setEditorFlowSink((d) => void (d.flow === "preview_load" && sent.push(d)));
  const cms = new FakeCms({ "pages-home": home }, longMeta(1));
  const pointer = (cms.previewUrl = at("tok1"));
  const base = cms.client();
  const draft = () => ({ name: "ana-draft001", slug: "ana-draft001", createdBy: "ana", via: "web", createdAt: "2026-01-01T00:00:00Z", previewUrl: pointer });
  const client = Object.assign(Object.create(null), base, { listDrafts: async () => [draft()], getDraft: async () => draft() }) as CmsClient;
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <EditorProvider org="acme" site="shop" client={client} person="ana@example.com" userId="ana" previewFromSettings>
        <DraftPreview path="/" page="pages-home" viewport="mobile" sections={wire} editing focus={null} phone={{ names: ["Hero", "Shelf"], foot: 90 }} />
      </EditorProvider>,
    ),
  );
  cleanup = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  for (let i = 0; i < 20 && !document.querySelector("iframe"); i++) await tick();
  const first = document.querySelector("iframe")!;
  // Loads, never says deco:ready.
  await pageIn(first).loads();
  await wait(PREVIEW_READY_GRACE_MS + 100);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ outcome: "error", error_kind: "no_channel" });
  expect(sent[0]!.retried).toBeUndefined();
  expect(document.querySelector("[data-testid=preview-no-channel]")).toBeNull();

  await wait(PREVIEW_AUTO_RETRY_MS + 100);
  for (let i = 0; i < 20 && document.querySelector("iframe") === first; i++) await tick();
  const second = document.querySelector("iframe")!;
  expect(second).not.toBe(first);
  const page = pageIn(second);
  await page.ready();
  await page.loads();
  for (let i = 0; i < 20 && sent.length < 2; i++) await wait(50);
  expect(sent).toHaveLength(2);
  expect(sent[1]).toMatchObject({ outcome: "ok", retried: true, final_step: "first_load" });
  // Connected: no message, and no second retry.
  await wait(PREVIEW_READY_GRACE_MS + 100);
  expect(document.querySelector("[data-testid=preview-no-channel]")).toBeNull();
  expect(document.querySelectorAll("iframe")).toHaveLength(1);
  expect(document.querySelector("iframe")).toBe(second);
  expect(sent).toHaveLength(2);
});
