// What a phone shows while the editor loads: the static frame of web/index.html and web/mcp.html, then the app's own
// skeletons. Each must have the parts of the page that replaces it, or the page jumps.
import { afterEach, describe, expect, test } from "bun:test";
import { act, type ReactNode } from "react";
import type { Root } from "react-dom/client";
import { createRoot, useDom } from "./dom";
import { SECTIONS, SectionSkeleton, sectionOf, type Section } from "../web/editor";
import { FocusFrameSkeleton, FocusProvider } from "../web/editor/focus";
import { FOCUS_MAX_WIDTH, focusSlots } from "../web/editor/focus-slots";
import { LOADING_SELECTOR, OrgSites, SiteSwitcher } from "../web/selector";
import { STUDIO_ORIGINS_META } from "../web/host-transport";

useDom();
let root: Root | null = null;
const mount = async (ui: ReactNode) => {
  const el = document.body.appendChild(document.createElement("div"));
  root = createRoot(el);
  await act(async () => root!.render(ui));
  return el;
};
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const index = await Bun.file(new URL("../web/index.html", import.meta.url)).text();
const mcp = await Bun.file(new URL("../web/mcp.html", import.meta.url)).text();
const ids = SECTIONS.map((s) => s.id);
const script = (html: string, mark: string) => [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]!).find((s) => s.includes(mark))!;

describe("the static frame of the standalone app", () => {
  const frameOf = (pathname: string) => {
    const doc = { documentElement: { dataset: {} as Record<string, string> } };
    new Function("location", "document", script(index, "dataset.frame"))({ pathname }, doc);
    return doc.documentElement.dataset.frame;
  };

  test("knows the route as the app does", () => {
    expect(frameOf("/")).toBe("home");
    expect(frameOf("/acme")).toBe("org");
    for (const s of [undefined, "preview", "nope", ...ids]) expect(frameOf(`/acme/store/${s ?? ""}`)).toBe(sectionOf(s));
  });

  test("shows the section and the draft where the top bar has them, and four items in the tab bar", () => {
    const at = index.indexOf("max-[640px]:in-data-[frame=editor]:flex");
    const [section, draft] = [...index.slice(at - 20).matchAll(/<div class="hidden (max-\[640px\]:in-data-\[frame=editor\]:flex max[^"]*)"/g)].map((m) => m[1]!) as [string, string];
    const has = (cls: string, s: string) => cls.includes(`in-data-[frame=${s}]:flex`);
    for (const s of ids) {
      const slots = focusSlots(s, { hasAction: false, canPublish: false });
      expect([s, has(section, s)]).toEqual([s, true]);
      expect([s, has(draft, s)]).toEqual([s, slots.draft]);
    }
    for (const html of [index, mcp]) expect(html.split("h-[49px]").length - 1).toBe(4);
  });

  test("uses the width of focus mode", () => {
    for (const html of [index, mcp]) expect(html).toContain(`min-[${FOCUS_MAX_WIDTH + 1}px]:hidden`);
  });
});

test("the preview loads in the shape of the desktop preview, which fills the panel, not of a phone", async () => {
  const el = await mount(
    <FocusProvider on>
      <SectionSkeleton section="editor" />
    </FocusProvider>,
  );
  for (const html of [index, mcp, el.innerHTML]) expect(html).not.toContain("aspect-[");
});

test("the static frame of the MCP app has the org and site bar only outside Studio", () => {
  const selector = (parent: string) => {
    const doc = { referrer: "", documentElement: { dataset: {} as Record<string, string> }, querySelector: (q: string) => (q.includes(STUDIO_ORIGINS_META) ? { content: "https://studio.example https://stg.example" } : null) };
    new Function("location", "document", "URL", script(mcp, "dataset.selector"))({ ancestorOrigins: [parent] }, doc, URL);
    return "selector" in doc.documentElement.dataset;
  };
  expect(selector("https://studio.example")).toBe(false);
  expect(selector("https://chat.example")).toBe(true);
});

describe("section skeletons", () => {
  const skeleton = (section: Section, phone: boolean) =>
    mount(
      <FocusProvider on={phone}>
        <FocusFrameSkeleton sections={SECTIONS} section={section}>
          <SectionSkeleton section={section} />
        </FocusFrameSkeleton>
      </FocusProvider>,
    );

  test("on a phone each has the tab bar, with the name of the section's action", async () => {
    const names: Partial<Record<Section, string>> = { content: "New", calendar: "Campaign", blog: "New post", settings: "Save" };
    for (const s of ids) {
      const el = await skeleton(s, true);
      const tabs = [...el.querySelectorAll("nav[aria-hidden] button")].map((b) => b.textContent);
      expect([s, tabs.length]).toEqual([s, 4]);
      if (names[s]) expect(tabs[1]).toBe(names[s]!);
      expect(tabs.slice(2)).toEqual(["Publish", "Desktop"]);
      await act(async () => root!.unmount());
    }
  });

  test("the blog and the campaigns have their search on a phone; wider, they stay as they were", async () => {
    for (const s of ["blog", "calendar"] as const) {
      expect((await skeleton(s, true)).querySelectorAll("input").length).toBe(1);
      await act(async () => root!.unmount());
      expect((await skeleton(s, false)).querySelectorAll("input").length).toBe(0);
      await act(async () => root!.unmount());
    }
  });
});

describe("one top bar", () => {
  const frame = (topbar?: HTMLElement) =>
    mount(
      <FocusProvider on>
        <FocusFrameSkeleton sections={SECTIONS} section="content" topbar={topbar}>
          <p />
        </FocusFrameSkeleton>
      </FocusProvider>,
    );

  test("the section goes beside the switcher when the page has one, and there is no second bar", async () => {
    const bar = document.createElement("div");
    const el = await frame(bar);
    expect(bar.querySelector("button")!.getAttribute("aria-label")).toBe("Section: Content. Change section");
    expect(el.querySelector("header")).toBeNull();
  });

  test("with no switcher (deco Studio) the section and the draft have a bar", async () => {
    const el = await frame();
    expect(el.querySelectorAll("header").length).toBe(1);
    expect(el.querySelector("header button")!.textContent).toBe("Content");
  });
});

describe("the selector while the orgs load", () => {
  test("the button shows bars, not slugs", async () => {
    const el = await mount(<SiteSwitcher api={LOADING_SELECTOR} org="acme" site="store" open={false} onOpenChange={() => {}} />);
    expect(el.textContent).toBe("");
    expect(el.querySelectorAll("[data-slot=skeleton]").length).toBe(3);
  });

  test("on a phone an org's page has its search before the sites arrive", async () => {
    const real = globalThis.matchMedia;
    for (const phone of [true, false]) {
      globalThis.matchMedia = (() => ({ matches: phone, addEventListener() {}, removeEventListener() {} })) as unknown as typeof matchMedia;
      const el = await mount(<OrgSites api={LOADING_SELECTOR} org="acme" compact />);
      expect(el.querySelectorAll("input").length).toBe(phone ? 1 : 0);
      await act(async () => root!.unmount());
    }
    globalThis.matchMedia = real;
  });
});
