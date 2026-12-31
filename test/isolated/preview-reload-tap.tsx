// While a frame loads behind the page on screen (here: the site's router did not end its refresh after a save), the page
// on screen is still the one in the person's hand: a tap in it opens its section, it gets the outlines, and the hidden
// frame is under it, where a swipe can't scroll it instead.
import "../dom";
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { act } from "react";
import type { CmsClient } from "../../web/editor/cms";
import { DraftPreview } from "../../web/editor/content";
import { EditorProvider, useEditor, type EditorState } from "../../web/editor/store";
import { studioModuleUrl } from "../../web/studio/studio-modules/messages";
import { createRoot, FakeCms, longMeta, tick } from "../editor-harness";

setDefaultTimeout(30_000);

const SITE = "https://preview.example";
const at = (token: string) => `${SITE}/?__draft=${encodeURIComponent(`drafts.example/sites/shop/drafts/ana-draft001/index.json@${token}`)}`;
const section = (field1: string) => ({ __resolveType: "site/sections/Long.tsx", field1 });
const home = (title: string) => ({ __resolveType: "page", name: "Home", path: "/", sections: [section(title), section("two")] });
const wire = { labels: ["", ""], kinds: ["normal" as const, "normal" as const], keys: [["site/sections/Long.tsx"], ["site/sections/Long.tsx"]] };

let cleanup: (() => Promise<void>) | null = null;
afterEach(async () => {
  await cleanup?.();
  cleanup = null;
});

type Sent = { type: string; id?: number; selected?: number | null; keys?: unknown; flash?: boolean };
/** The page in `frame`: what the editor sends it, and what it says. */
function pageIn(frame: HTMLIFrameElement) {
  const got: Sent[] = [];
  const win = { postMessage: (m: Sent) => void got.push(m) } as unknown as Window;
  Object.defineProperty(frame, "contentWindow", { value: win, configurable: true });
  const say = (data: unknown, origin = SITE) => act(async () => void window.dispatchEvent(new MessageEvent("message", { data, origin, source: win as never })));
  const starts = async () => {
    await say({ type: "deco:ready" });
    for (const name of ["wireframe", "html-swap"] as const) await say({ type: "deco:loaded", url: studioModuleUrl(location.origin, name, process.env.EDITOR_BUILD ?? "") });
  };
  return { got, say, starts, loads: () => act(async () => void frame.dispatchEvent(new Event("load"))) };
}
const LONG = "site/sections/Long.tsx";
const select = (sectionIndex: number, manifestKey = LONG) => ({ type: "wireframe:select", sectionIndex, manifestKey, clickSeq: 1 });
const link = (sectionIndex: number, manifestKey = LONG) => ({ type: "wireframe:link", href: `${SITE}/sale`, sectionIndex, manifestKey });
const types = (p: { got: Sent[] }) => p.got.map((m) => m.type);

interface Shown {
  focus?: number | null;
  page?: string;
  path?: string;
  sections?: typeof wire;
  arrived?: { section: number };
}
/** The editor with the home page on screen, its modules loaded. */
async function open() {
  const cms = new FakeCms({ "pages-home": home("one") }, longMeta(1));
  let pointer = (cms.previewUrl = at("tok1"));
  const base = cms.client();
  const draft = () => ({ name: "ana-draft001", slug: "ana-draft001", createdBy: "ana", via: "web", createdAt: "2026-01-01T00:00:00Z", previewUrl: pointer });
  const client = Object.assign(Object.create(null), base, { listDrafts: async () => [draft()], getDraft: async () => draft() }) as CmsClient;
  const ref: { ed: EditorState | null } = { ed: null };
  const Grab = () => ((ref.ed = useEditor()), null);
  const picks: number[] = [];
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const show = ({ focus = null, page = "pages-home", path = "/", sections = wire, arrived }: Shown = {}) =>
    act(async () =>
      root.render(
        <EditorProvider org="acme" site="shop" client={client} person="ana@example.com" userId="ana" previewFromSettings>
          <Grab />
          <DraftPreview path={path} page={page} viewport="mobile" sections={sections} editing focus={focus} arrived={arrived as never} phone={{ names: ["Hero", "Shelf"], foot: 90 }} onPick={(i) => picks.push(i)} />
        </EditorProvider>,
      ),
    );
  cleanup = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  await show();
  for (let i = 0; i < 20 && !document.querySelector("iframe"); i++) await tick();
  const frames = () => [...document.querySelectorAll("iframe")];
  const first = pageIn(frames()[0]!);
  await first.starts();
  await first.loads();
  await first.say(select(0));
  expect(picks.splice(0)).toEqual([0]);
  /** The draft moves, and the page's router does not end its refresh: a frame loads behind. */
  const reload = async () => {
    pointer = at("tok2");
    await act(() => ref.ed!.updatePage());
    for (let i = 0; i < 5; i++) await tick();
    const swap = first.got.find((m) => m.type === "html-swap:refresh")!;
    await first.say({ type: "html-swap:start", id: swap.id });
    await first.say({ type: "html-swap:error", id: swap.id, message: "late", reason: "router_refresh_timeout" });
    await tick();
    expect(frames()).toHaveLength(2);
  };
  return { first, frames, picks, show, reload };
}

test("a tap in the page on screen opens its section while another frame loads behind it", async () => {
  const { first, frames, picks, show, reload } = await open();
  await reload();
  const [shown, behind] = frames();
  expect(behind!.className).toContain("-z-10");
  expect(shown!.parentElement!.className).toContain("isolate");
  const second = pageIn(behind!);

  // Before the new document says anything, and after its modules loaded (its images still load).
  await first.say(select(1));
  expect(picks).toEqual([1]);
  await second.starts();
  await first.say(select(0));
  await first.say(link(1));
  expect(picks).toEqual([1, 0, 1]);
  // From another origin (the frame went elsewhere): not heard.
  await first.say(select(1), "https://other.example");
  expect(picks).toEqual([1, 0, 1]);

  // The outline of the picked section is drawn in both.
  first.got.length = second.got.length = 0;
  await show({ focus: 1 });
  for (const page of [first, second]) expect(page.got.filter((m) => m.type === "wireframe:outlines").at(-1)?.selected).toBe(1);

  // The new page takes its place: it is the one that is heard.
  await second.loads();
  expect(frames()).toEqual([behind!]);
  await first.say(select(0));
  await second.say(select(1));
  expect(picks).toEqual([1, 0, 1, 1]);
});

test("the page on screen gets the new sections before the new one is ready, and a pick of another section is dropped", async () => {
  const { first, picks, show, reload } = await open();
  await reload();
  first.got.length = 0;
  const now = { labels: [""], kinds: ["normal" as const], keys: [["site/sections/Other.tsx"]] };
  await show({ sections: now });
  expect(first.got.find((m) => m.type === "wireframe:sections")?.keys).toEqual(now.keys);
  await first.say(select(0));
  await first.say(link(0));
  await first.say(select(1));
  expect(picks).toEqual([]);
  await first.say(select(0, "site/sections/Other.tsx"));
  await first.say(link(0, "site/sections/Other.tsx"));
  expect(picks).toEqual([0, 0]);
});

test("only the newest page goes to the section of a link, and only it says that it landed", async () => {
  const { first, frames, show, reload } = await open();
  await reload();
  const second = pageIn(frames()[1]!);
  first.got.length = 0;
  const arrived = { section: 1 };
  await show({ focus: 1, arrived });
  await first.say({ type: "wireframe:landed", sectionIndex: 1 });
  await second.starts();
  expect(second.got.some((m) => m.type === "wireframe:scroll-to" && m.flash)).toBe(true);
  expect(first.got.some((m) => m.type === "wireframe:scroll-to" && m.flash)).toBe(false);
});

for (const [what, to] of [
  ["another page", { page: "pages-b", path: "/b" }],
  ["the same block at another address", { page: "pages-home", path: "/b" }],
] as const)
  test(`${what} opens: the page on screen stops its outlines and picks nothing; back to it, it does again`, async () => {
    const { first, frames, picks, show } = await open();
    await show(to);
    await tick();
    expect(frames()).toHaveLength(2);
    const second = pageIn(frames()[1]!);
    expect(types(first).filter((t) => /activate/.test(t)).at(-1)).toBe("wireframe:deactivate");
    first.got.length = 0;
    await first.say(select(1));
    await first.say(link(1));
    await second.starts();
    await first.say(select(1));
    expect(picks).toEqual([]);
    // Nothing of the new page goes to it.
    await show({ ...to, focus: 1 });
    expect(types(first)).toEqual([]);
    await second.say(select(0));
    expect(picks).toEqual([0]);

    await show({ sections: { ...wire } });
    await tick();
    expect(frames()).toHaveLength(1);
    expect(types(first)).toContain("wireframe:activate");
    await first.say(select(1));
    expect(picks).toEqual([0, 1]);
  });

test("another block at the same address: the reload of the page on screen picks nothing in it", async () => {
  const { first, picks, show, reload } = await open();
  await show({ page: "pages-b" });
  await reload();
  await first.say(select(1));
  expect(picks).toEqual([]);
});
