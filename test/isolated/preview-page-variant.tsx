// H-PL4: a page with page variants opens with its preview already showing the variant the panel edits, and loads once.
// Before, the preview's first address had no `__variant` (the page's body was still being read), and the address that
// came with the body loaded the page a second time. Now a page version this browser already read with page variants
// forces its variant from the first address (CmsClient.hasPageVariants); a page without them is never held back.
import "../dom";
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { act } from "react";
import { CmsClient, PAGE_VARIANT_HINTS, PAGE_VARIANT_NAME_HINTS } from "../../web/editor/cms";
import { ContentView } from "../../web/editor/content";
import { setEditorFlowSink, type EditorFlowProps } from "../../web/editor/perf";
import { EditorProvider } from "../../web/editor/store";
import { createRoot, FakeCms, longMeta, tick } from "../editor-harness";

setDefaultTimeout(30_000);

const POINTER = "drafts.example/sites/shop/drafts/ana-draft001/index.json@tok1";
const PREVIEW = `https://preview.example/?__draft=${encodeURIComponent(POINTER)}`;
const section = (n: number) => ({ __resolveType: "site/sections/Long.tsx", field1: `S${n}` });
const withVariants = {
  __resolveType: "page",
  name: "Home",
  path: "/",
  sections: {
    __resolveType: "multivariate",
    variants: [
      { rule: { __resolveType: "always" }, value: [section(1)] },
      { rule: { __resolveType: "always" }, value: [section(2)] },
    ],
  },
};
const plain = { __resolveType: "page", name: "Home", path: "/", sections: [section(1)] };

/** The draft's preview frames' addresses, in the order they were set, without repeats. */
function frameAddresses(): string[] {
  const seen: string[] = [];
  const take = () => {
    for (const f of document.querySelectorAll("iframe")) if (f.src && seen.at(-1) !== f.src && !seen.includes(f.src)) seen.push(f.src);
  };
  const mo = new MutationObserver(take);
  mo.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["src"] });
  return Object.assign(seen, { take, stop: () => mo.disconnect() });
}
const variantsIn = (src: string) => (new URL(src).searchParams.get("__draft")?.match(/__variant=/g) ?? []).length;

let cleanup: (() => Promise<void>) | null = null;
afterEach(async () => {
  await cleanup?.();
  cleanup = null;
  setEditorFlowSink(null);
});

/** Until `seen` has `n` addresses (a loaded machine runs the reads' tasks later), at most 50 ticks. */
async function untilSeen(seen: string[] & { take(): void }, n: number) {
  for (let i = 0; i < 50 && seen.length < n; i++) {
    await tick();
    seen.take();
  }
}

/** The Editor (pages + preview) over `cms`, with the page's body read held until `release` is called. */
async function open(cms: FakeCms) {
  let release!: () => void;
  cms.gate = new Promise<void>((r) => (release = r));
  cms.previewUrl = PREVIEW;
  const seen = frameAddresses() as string[] & { take(): void; stop(): void };
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <EditorProvider org="acme" site="shop" client={cms.client()} person="ana@example.com" userId="ana" previewFromSettings>
        <ContentView mode="editor" />
      </EditorProvider>,
    ),
  );
  for (let i = 0; i < 5; i++) await tick();
  seen.take();
  cleanup = async () => {
    seen.stop();
    await act(async () => root.unmount());
    host.remove();
  };
  return {
    seen,
    release: async () => {
      release();
      for (let i = 0; i < 8; i++) await tick();
      seen.take();
    },
  };
}

describe("the preview of a page with page variants (H-PL4)", () => {
  test("a version read before with page variants: the first address forces the variant, and the body changes nothing", async () => {
    const cms = new FakeCms({ "pages-home": withVariants }, longMeta(1));
    cms.pageVariantHints.add(cms.versions["pages-home"]!);
    const p = await open(cms);
    // The body is still being read: the frame is already asked for, with the page variant.
    expect(cms.reads.flat()).toContain("pages-home");
    expect(p.seen).toHaveLength(1);
    expect(variantsIn(p.seen[0]!)).toBe(1);
    expect(new URL(p.seen[0]!).searchParams.get("__draft")).toBe("drafts.example/sites/shop/drafts/ana-draft001/index.json?__variant=pages-home%40sections%3D0@tok1");
    await p.release();
    // The body arrived: the same address, so no second document.
    expect(p.seen).toHaveLength(1);
  });

  test("a version never read here: the first address has no variant, and the body's address loads again (as before)", async () => {
    const cms = new FakeCms({ "pages-home": withVariants }, longMeta(1));
    const p = await open(cms);
    expect(p.seen).toHaveLength(1);
    expect(variantsIn(p.seen[0]!)).toBe(0);
    await p.release();
    await untilSeen(p.seen as never, 2);
    expect(p.seen).toHaveLength(2);
    expect(variantsIn(p.seen[1]!)).toBe(1);
  });

  test("a page without variants is not held back: its frame is asked for before its body arrives, and once", async () => {
    const cms = new FakeCms({ "pages-home": plain }, longMeta(1));
    const p = await open(cms);
    expect(p.seen).toHaveLength(1);
    expect(variantsIn(p.seen[0]!)).toBe(0);
    await p.release();
    expect(p.seen).toHaveLength(1);
  });

  test("a version never read here of a page whose last body read here had page variants: forced from the first address, loads once (H-PV1)", async () => {
    const cms = new FakeCms({ "pages-home": withVariants }, longMeta(1));
    cms.pageVariantNameHints.add("pages-home");
    const p = await open(cms);
    expect(p.seen).toHaveLength(1);
    expect(variantsIn(p.seen[0]!)).toBe(1);
    await p.release();
    expect(p.seen).toHaveLength(1);
  });

  test("the guess is wrong (the page no longer has page variants): the body's address loads after, as with no guess", async () => {
    const cms = new FakeCms({ "pages-home": plain }, longMeta(1));
    cms.pageVariantNameHints.add("pages-home");
    const p = await open(cms);
    expect(variantsIn(p.seen[0]!)).toBe(1);
    await p.release();
    await untilSeen(p.seen as never, 2);
    expect(p.seen).toHaveLength(2);
    expect(variantsIn(p.seen[1]!)).toBe(0);
  });

  test("a name hint for another page forces nothing", async () => {
    const cms = new FakeCms({ "pages-home": withVariants }, longMeta(1));
    cms.pageVariantNameHints.add("pages-other");
    const p = await open(cms);
    expect(variantsIn(p.seen[0]!)).toBe(0);
  });

  test("a hint for another version of the page (it changed since) forces nothing", async () => {
    const cms = new FakeCms({ "pages-home": plain }, longMeta(1));
    cms.pageVariantHints.add("an-older-version");
    const p = await open(cms);
    expect(variantsIn(p.seen[0]!)).toBe(0);
    await p.release();
    expect(p.seen).toHaveLength(1);
  });
});

describe("CmsClient.hasPageVariants", () => {
  const answer = (blocks: Record<string, unknown>, versions: Record<string, string>) =>
    new CmsClient(async (_tool, args) => ({ status: 200, body: { results: (args.calls as unknown[]).map(() => ({ result: { blocks, versions } })) } }), "acme/shop");

  test("remembers the versions of page bodies read with page variants, in this browser", async () => {
    localStorage.clear();
    const c = answer({ "pages-home": withVariants, "pages-plain": plain, Header: { __resolveType: "site/sections/Long.tsx" } }, { "pages-home": "vh", "pages-plain": "vp", Header: "vx" });
    expect(c.hasPageVariants("vh")).toBe(false);
    await c.blocks("ana-draft001", ["pages-home", "pages-plain", "Header"]);
    expect(c.hasPageVariants("vh")).toBe(true);
    expect(c.hasPageVariants("vp")).toBe(false);
    expect(c.hasPageVariants("vx")).toBe(false);
    expect(c.hasPageVariants(null)).toBe(false);
    // The next visit (a new client of the same site) knows it before reading the body.
    expect(answer({}, {}).hasPageVariants("vh")).toBe(true);
    // Another site does not.
    expect(new CmsClient(async () => ({ status: 200, body: {} }), "acme/other").hasPageVariants("vh")).toBe(false);
  });

  test("by name: a version never read here of a page whose last body read here had page variants (H-PV1)", async () => {
    localStorage.clear();
    const c = answer({ "pages-home": withVariants, "pages-plain": plain }, { "pages-home": "vh", "pages-plain": "vp" });
    await c.blocks("ana-draft001", ["pages-home", "pages-plain"]);
    // A later version of the page (a save, a publish): guessed from its name, also in the next visit.
    expect(c.hasPageVariants("vh2", "pages-home")).toBe(true);
    expect(answer({}, {}).hasPageVariants("vh2", "pages-home")).toBe(true);
    expect(c.hasPageVariants("vp2", "pages-plain")).toBe(false);
    // No version (a page not in the index, deleted): nothing to guess.
    expect(c.hasPageVariants(null, "pages-home")).toBe(false);
    // Without a name: only the versions read, as before.
    expect(c.hasPageVariants("vh2")).toBe(false);
    // The page's body is read again without page variants: its name is dropped.
    await answer({ "pages-home": plain }, { "pages-home": "vh3" }).blocks("ana-draft001", ["pages-home"]);
    expect(answer({}, {}).hasPageVariants("vh4", "pages-home")).toBe(false);
    // The version read with them still counts.
    expect(answer({}, {}).hasPageVariants("vh", "pages-home")).toBe(true);
  });

  test("keeps the newest PAGE_VARIANT_NAME_HINTS names", async () => {
    localStorage.clear();
    const blocks = Object.fromEntries(Array.from({ length: PAGE_VARIANT_NAME_HINTS + 1 }, (_, i) => [`pages-${i}`, withVariants]));
    const versions = Object.fromEntries(Object.keys(blocks).map((k) => [k, `v-${k}`]));
    await answer(blocks, versions).blocks("ana-draft001", Object.keys(blocks));
    const c = answer({}, {});
    expect(c.hasPageVariants("new", "pages-0")).toBe(false);
    expect(c.hasPageVariants("new", "pages-1")).toBe(true);
    expect(c.hasPageVariants("new", `pages-${PAGE_VARIANT_NAME_HINTS}`)).toBe(true);
  });

  test("keeps the newest PAGE_VARIANT_HINTS versions", async () => {
    localStorage.clear();
    for (let i = 0; i <= PAGE_VARIANT_HINTS; i++) await answer({ "pages-home": withVariants }, { "pages-home": `v${i}` }).blocks("ana-draft001", ["pages-home"]);
    const c = answer({}, {});
    expect(c.hasPageVariants("v0")).toBe(false);
    expect(c.hasPageVariants("v1")).toBe(true);
    expect(c.hasPageVariants(`v${PAGE_VARIANT_HINTS}`)).toBe(true);
  });
});

// H-PV1: `final_ms - ready_ms` read as the second step's cost, but on a first load `final_ms` is the load itself (the
// frame's wait for images and tags after deco:ready). `final_step` says which loads had a second step at all.
describe("preview_load's final_step", () => {
  /** The frame at `src` says deco:ready, then loads. */
  const loadFrame = (src: string) =>
    act(async () => {
      const f = [...document.querySelectorAll("iframe")].find((x) => x.src === src)!;
      // The test DOM loads no page in a frame: a stand-in window says deco:ready.
      const win = {} as Window;
      Object.defineProperty(f, "contentWindow", { value: win, configurable: true });
      window.dispatchEvent(new MessageEvent("message", { data: { type: "deco:ready" }, source: win as never }));
      f.dispatchEvent(new Event("load"));
    });
  async function measured(blocks: Record<string, unknown>) {
    const sent: EditorFlowProps[] = [];
    setEditorFlowSink((e) => sent.push(e));
    const p = await open(new FakeCms(blocks, longMeta(1)));
    return { p, loads: () => sent.filter((e) => e.flow === "preview_load") };
  }

  test("a page without variants: the first load is the page asked for, final_ms is its duration", async () => {
    const { p, loads } = await measured({ "pages-home": plain });
    await loadFrame(p.seen[0]!);
    await p.release();
    expect(loads()).toHaveLength(1);
    expect(loads()[0]).toMatchObject({ outcome: "ok", final_step: "first_load" });
    expect(loads()[0]!.final_ms).toBe(loads()[0]!.duration_ms);
  });

  test("a page variant never read here: the variant's frame load is a second step, after the first load", async () => {
    const { p, loads } = await measured({ "pages-home": withVariants });
    await loadFrame(p.seen[0]!);
    expect(loads()).toHaveLength(0);
    await p.release();
    await untilSeen(p.seen as never, 2);
    expect(p.seen).toHaveLength(2);
    await new Promise((r) => setTimeout(r, 5));
    await loadFrame(p.seen[1]!);
    expect(loads()).toHaveLength(1);
    expect(loads()[0]).toMatchObject({ outcome: "ok", final_step: "reload" });
    expect(loads()[0]!.final_ms as number).toBeGreaterThan(loads()[0]!.duration_ms as number);
  });
});
