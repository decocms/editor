// The phone's pill with the real editor in it, over a fake CMS (web/editor/focus.tsx, web/editor/phone-review.tsx).
import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot, useDom } from "./dom";
import { buttonNamed, click, FakeCms, longMeta, tick } from "./editor-harness";
import { SECTIONS } from "../web/editor";
import { CmsError, type CmsClient } from "../web/editor/cms";
import { ContentView } from "../web/editor/content";
import { FocusFrame, FocusProvider, useFocus } from "../web/editor/focus";
import { EditorProvider } from "../web/editor/store";

useDom();
let root: Root | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  localStorage.clear();
});

const section = (field1: string) => ({ __resolveType: "site/sections/Long.tsx", field1 });
const home = () => ({ __resolveType: "page", name: "Home", path: "/", sections: [section("one"), section("two")] });
const about = () => ({ __resolveType: "page", name: "About us", path: "/about", sections: [] });
type Page = { sections: Array<{ field1: string }> };

interface Shown {
  section?: string;
  onSection?(s: string): void;
  sites?: (close: () => void) => string;
  account?: string;
  canWrite?: boolean;
  publish?: () => Promise<unknown>;
}
/** The editor as a phone shows it. */
async function phone({ section: at = "editor", onSection = () => {}, sites, account, canWrite = true, publish }: Shown = {}) {
  const cms = new FakeCms({ "pages-Home": home(), "pages-About": about() }, longMeta(1));
  const base = cms.client() as unknown as Record<string, unknown>;
  const changes = () => (cms.saves.length ? { "pages-Home": { kind: "set", version: cms.versions["pages-Home"], baseVersion: "v0" } } : {});
  const client = {
    ...base,
    changes: async () => ({ changes: changes() }),
    indexAndChanges: async (...a: unknown[]) => [((await (base.indexAndChanges as (...x: unknown[]) => Promise<unknown[]>)(...a)) as unknown[])[0], { changes: changes() }],
    save: async (...a: unknown[]) => ({ ...(await (base.save as (...x: unknown[]) => Promise<object>)(...a)), changes: changes() }),
    changesGet: async () => ({ entries: {} }),
    releases: async () => ({ live: null, revisions: [], nextCursor: null }),
    settled: async () => {},
    publish: publish ?? (async () => ({ result: "published", revision: "r9" })),
  } as unknown as CmsClient;
  let focus!: ReturnType<typeof useFocus>;
  const Grab = () => ((focus = useFocus()), null);
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  const render = (now: string) =>
    act(async () =>
      root!.render(
        <EditorProvider org="acme" site="shop" client={client} person="ana@example.com" canWrite={canWrite}>
          <FocusProvider on>
            <Grab />
            <FocusFrame sections={SECTIONS} section={now} onSection={onSection} site={{ title: "Acme store", org: "Acme" }} sites={sites} account={account}>
              {now === "editor" ? <ContentView mode="editor" /> : <p>screen</p>}
            </FocusFrame>
          </FocusProvider>
        </EditorProvider>,
      ),
    );
  await render(at);
  for (let i = 0; i < 6; i++) await tick();
  return { cms, focus: () => focus, render };
}
const pill = () => document.querySelector("[data-pill]")!;
const open = () => pill().getAttribute("data-pill");
const front = () => pill().querySelector<HTMLElement>("[data-front]");
const bar = () => pill().querySelector<HTMLElement>('[role=group][aria-label="Editor"]')!;
const barButtons = () => [...bar().querySelectorAll("button")].map((b) => b.textContent);
const key = (k: string) => act(async () => void document.body.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })));

describe("the bar", () => {
  test("says the page and its state, with the menu, the pages and Edit", async () => {
    await phone();
    expect(open()).toBe("bar");
    expect(barButtons()).toEqual(["Menu", "HomeEverything is published", "Edit"]);
    expect(buttonNamed("Page: Home. Change page. Everything is published")).not.toBeNull();
  });
  test("on another screen it says the screen, and its button goes back to the page", async () => {
    const went: string[] = [];
    await phone({ section: "releases", onSection: (s) => went.push(s) });
    expect(barButtons()).toEqual(["Menu", "Page"]);
    expect(bar().textContent).toContain("Releases");
    await click(buttonNamed("Page"));
    expect(went).toEqual(["editor"]);
  });
  test("Edit turns the page's taps on, and Done turns them off", async () => {
    const p = await phone();
    expect(p.focus().nav.editing).toBe(false);
    await click(buttonNamed("Edit"));
    expect(p.focus().nav.editing).toBe(true);
    expect(bar().textContent).toContain("Tap a section");
    await click([...bar().querySelectorAll("button")].at(-1)!);
    expect(p.focus().nav.editing).toBe(false);
  });
});

describe("panels", () => {
  test("a panel takes the focus, is named, and Escape gives the focus back to its button", async () => {
    await phone();
    await click(buttonNamed("Menu"));
    expect(open()).toBe("menu");
    expect(front()!.getAttribute("role")).toBe("dialog");
    expect(front()!.getAttribute("aria-label")).toBe("Menu");
    expect(front()!.contains(document.activeElement)).toBe(true);
    expect(bar().hasAttribute("inert")).toBe(true);
    await key("Escape");
    expect(open()).toBe("bar");
    expect(document.activeElement).toBe(buttonNamed("Menu"));
  });
  test("the menu has the switcher and the account only when the page gives them", async () => {
    await phone();
    await click(buttonNamed("Menu"));
    expect(buttonNamed("Switch site")).toBeNull();
    expect(buttonNamed("Account")).toBeNull();
    await act(async () => root!.unmount());
    document.body.innerHTML = "";
    await phone({ sites: () => "the list", account: "the person" });
    await click(buttonNamed("Menu"));
    await click(buttonNamed("Switch site"));
    expect(front()!.textContent).toContain("the list");
    await click([...front()!.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === "Back to Menu")!);
    expect(open()).toBe("menu");
    await click(buttonNamed("Account"));
    expect(front()!.textContent).toContain("the person");
  });
  test("every screen of the editor is in the menu or in More", async () => {
    await phone();
    await click(buttonNamed("Menu"));
    const nav = [...front()!.querySelectorAll("nav button")].map((b) => b.textContent!);
    expect(nav).toEqual(["Page", "Content", "Releases", "Monitor", "More"]);
    await click(buttonNamed("More"));
    const more = [...front()!.querySelectorAll("[aria-label=More] button, button")].map((b) => b.textContent!);
    for (const s of SECTIONS) expect([s.id, ["editor", "content", "releases", "monitoring"].includes(s.id) || more.includes(s.label)]).toEqual([s.id, true]);
  });
  test("the preview starts in desktop; the menu changes it, and the bar says so", async () => {
    const p = await phone();
    expect(p.focus().viewport).toBe("desktop");
    await click(buttonNamed("Menu"));
    await click(buttonNamed("See on mobile"));
    expect([p.focus().viewport, open()]).toEqual(["mobile", "bar"]);
    expect(bar().textContent).toContain("Mobile · ");
    await click(buttonNamed("Menu"));
    expect(buttonNamed("See on desktop")).not.toBeNull();
  });
  test("a page is picked from the list, and it is still open after another screen", async () => {
    const p = await phone();
    await click(bar().querySelector('[data-rest="middle"]'));
    await click([...front()!.querySelectorAll("button")].find((b) => b.textContent!.includes("/about"))!);
    await tick();
    expect(open()).toBe("bar");
    expect(bar().textContent).toContain("About");
    await p.render("releases");
    await p.render("editor");
    await tick();
    expect(bar().textContent).toContain("About");
  });
});

describe("sections", () => {
  const rows = () => [...document.querySelectorAll("[data-section-row]")];
  const options = (i: number) => click(rows()[i]!.querySelector("button[aria-expanded]"));
  const saved = (cms: FakeCms) => (cms.blocks["pages-Home"] as unknown as Page).sections.map((s) => s.field1);
  const settle = async () => {
    for (let i = 0; i < 8; i++) await tick(60);
  };
  const start = async () => {
    const p = await phone();
    await click(buttonNamed("Edit"));
    await click(buttonNamed("Sections"));
    return p;
  };

  test("Down moves a section, its options stay open on it, and Undo puts it back", async () => {
    const { cms } = await start();
    await options(0);
    expect(rows()[0]!.querySelector<HTMLButtonElement>("[data-move=up]")!.disabled).toBe(true);
    await click(rows()[0]!.querySelector("[data-move=down]"));
    expect(rows()[1]!.contains(document.activeElement)).toBe(true);
    await settle();
    expect(saved(cms)).toEqual(["two", "one"]);
    await click(buttonNamed("Undo"));
    await settle();
    expect(saved(cms)).toEqual(["one", "two"]);
    expect(buttonNamed("Undo")).toBeNull();
  });
  test("a removed section comes back with Undo, also from the bar", async () => {
    const { cms, focus } = await start();
    await options(1);
    await click(buttonNamed("Remove"));
    await settle();
    expect(saved(cms)).toEqual(["one"]);
    await act(async () => focus().send({ type: "close" }));
    expect(bar().textContent).toContain("removed");
    await click(buttonNamed("Undo"));
    await settle();
    expect(saved(cms)).toEqual(["one", "two"]);
  });
  test("Undo goes away when the page changes again", async () => {
    const { cms, focus } = await start();
    await options(0);
    await click(buttonNamed("Remove"));
    expect(focus().notice).not.toBeNull();
    await options(0);
    await click(buttonNamed("Duplicate"));
    await tick();
    expect(focus().notice).toBeNull();
    await settle();
    expect(saved(cms)).toEqual(["two", "two"]);
  });
  test("a section opens in its form; back is the list, and Done leaves the page in editing", async () => {
    const { focus } = await start();
    await click(rows()[0]!.querySelector("button"));
    await tick();
    expect(front()!.querySelector("input")!.value).toBe("one");
    await click(buttonNamed("Back to Sections"));
    expect(rows().length).toBe(2);
    await click([...front()!.querySelectorAll("button")].find((b) => b.textContent === "Done")!);
    expect([open(), focus().nav.editing]).toEqual(["bar", true]);
  });
});

describe("publish", () => {
  const change = async () => {
    await click(buttonNamed("Edit"));
    await click(buttonNamed("Sections"));
    await click(document.querySelector("[data-section-row] button[aria-expanded]"));
    await click(document.querySelector("[data-move=down]"));
    for (let i = 0; i < 8; i++) await tick(60);
  };
  const review = () => click(buttonNamed("Publish 1 change"));
  const toReview = async (p: Awaited<ReturnType<typeof phone>>) => {
    await change();
    await act(async () => p.focus().send({ type: "done" }));
    await act(async () => p.focus().open("menu"));
    expect(front()!.textContent).toContain("Review and publish");
    await act(async () => p.focus().open("review"));
    await tick();
    expect(document.querySelectorAll("[data-change-id]").length).toBe(1);
  };

  test("the bar shows the publish while it runs, with nothing to tap, then its result", async () => {
    let done!: (v: unknown) => void;
    const p = await phone({ publish: () => new Promise((r) => (done = r)) });
    await toReview(p);
    await review();
    expect(open()).toBe("bar");
    expect(bar().textContent).toContain("Publishing…");
    expect(barButtons()).toEqual([]);
    await act(async () => p.focus().open("menu"));
    expect(open()).toBe("bar");
    await act(async () => done({ result: "published", revision: "r9" }));
    await tick(50);
    expect(open()).toBe("result");
    expect(front()!.textContent).toContain("Published");
  });
  test("a failure shows the message of the product, keeps the draft, and tries again", async () => {
    let asked = 0;
    const p = await phone({
      publish: async () => {
        if (++asked === 1) throw new CmsError("The release could not be written.", 503);
        return { result: "published", revision: "r9" };
      },
    });
    await toReview(p);
    await review();
    await tick(50);
    const text = front()!.textContent!;
    expect(text).toContain("The release could not be written.");
    expect(text).toContain("Your changes are still in the draft.");
    expect(text).not.toContain("Studio");
    await click(buttonNamed("Try again"));
    await tick(50);
    expect(asked).toBe(2);
    expect(front()!.textContent).toContain("Published");
  });
  test("a publish that may be live says so, and sends to Releases instead of another try", async () => {
    const went: string[] = [];
    const p = await phone({
      onSection: (id) => went.push(id),
      publish: async () => {
        throw new CmsError("It may be live. Check Releases.", 504, "publish_unknown");
      },
    });
    await toReview(p);
    await review();
    await tick(50);
    expect(front()!.textContent).toContain("It may be live. Check Releases.");
    expect(front()!.textContent).toContain("It may be published");
    expect(front()!.textContent).not.toContain("Couldn't publish");
    expect(front()!.textContent).not.toContain("still in the draft");
    expect(buttonNamed("Try again")).toBeFalsy();
    await click([...front()!.querySelectorAll("button")].find((b) => b.textContent === "Releases")!);
    expect(went).toEqual(["releases"]);
  });
});

test("with view access only there is no Publish and no new page", async () => {
  await phone({ canWrite: false });
  await click(buttonNamed("Menu"));
  expect(front()!.textContent).toContain("View only");
  expect(front()!.textContent).not.toContain("Review and publish");
  await key("Escape");
  await click(bar().querySelector('[data-rest="middle"]'));
  expect(buttonNamed("New page")).toBeNull();
});
