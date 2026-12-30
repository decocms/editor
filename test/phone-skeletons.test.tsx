// What a phone shows while the editor loads: the static frame of web/index.html and web/mcp.html, then the app's own
// skeletons. Each must have the parts of the page that replaces it, or the page jumps.
import { afterEach, describe, expect, test } from "bun:test";
import { act, type ReactNode } from "react";
import type { Root } from "react-dom/client";
import { createRoot, useDom } from "./dom";
import { SECTIONS, SectionSkeleton, sectionOf, type Section } from "../web/editor";
import { FocusFrameSkeleton, FocusProvider } from "../web/editor/focus";
import { FOCUS_MAX_WIDTH } from "../web/editor/focus-slots";
import { LOADING_SELECTOR, OrgSites, SiteSwitcher } from "../web/selector";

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

  test("a site has the pill and no top bar, in every section; the home and an org have the top bar", () => {
    const tag = (mark: string) => {
      const at = index.indexOf(mark);
      return index.slice(index.lastIndexOf("<div", at), index.indexOf(">", at));
    };
    const pill = tag("data-pill-frame");
    const bar = tag("bg-sidebar px-1");
    for (const s of ids) {
      expect([s, pill.includes(`in-data-[frame=${s}]:grid`), bar.includes(`max-[640px]:in-data-[frame=${s}]:hidden`)]).toEqual([s, true, true]);
    }
    for (const s of ["home", "org"]) expect([s, pill.includes(`frame=${s}]`), bar.includes(`frame=${s}]`)]).toEqual([s, false, false]);
    expect(mcp.split("data-pill-frame").length - 1).toBe(1);
  });

  test("every screen but the page has the large title from the first paint", () => {
    const at = index.indexOf("data-phone-head");
    const head = index.slice(index.lastIndexOf("<div", at), at);
    for (const s of ids) expect([s, head.includes(`in-data-[frame=${s}]:flex`)]).toEqual([s, s !== "editor"]);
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

describe("section skeletons", () => {
  /** The main action of each screen, in the bar from the first paint; the others go to the page. */
  const MAIN: Partial<Record<Section, string>> = { editor: "Edit", assets: "Upload", experiments: "New", calendar: "New", blog: "New", hosting: "Add" };
  const skeleton = (section: Section, phone: boolean) =>
    mount(
      <FocusProvider on={phone}>
        <FocusFrameSkeleton section={section}>
          <SectionSkeleton section={section} />
        </FocusFrameSkeleton>
      </FocusProvider>,
    );

  test("on a phone each has the pill, with nothing to tap yet; wider there is none", async () => {
    for (const s of ids) {
      const el = await skeleton(s, true);
      const buttons = [...el.querySelectorAll<HTMLButtonElement>("[data-pill] button")];
      expect([s, buttons.map((b) => b.textContent), buttons.every((b) => b.disabled)]).toEqual([s, ["Menu", MAIN[s] ?? "Page"], true]);
      await act(async () => root!.unmount());
      expect((await skeleton(s, false)).querySelector("[data-pill]")).toBeNull();
      await act(async () => root!.unmount());
    }
  });

  test("the blog has its search on a phone, and the calendar its month; wider, they stay as they were", async () => {
    for (const phone of [true, false]) {
      expect((await skeleton("blog", phone)).querySelectorAll("input").length).toBe(phone ? 1 : 0);
      await act(async () => root!.unmount());
      expect(!!(await skeleton("calendar", phone)).querySelector("section h2")).toBe(phone);
      await act(async () => root!.unmount());
    }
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
