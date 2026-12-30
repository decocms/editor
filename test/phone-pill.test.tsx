// The phone's pill with the real editor in it, over a fake CMS (web/editor/focus.tsx, web/editor/phone-review.tsx).
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, useEffect } from "react";
import type { Root } from "react-dom/client";
import { createRoot, skip, useDom } from "./dom";
import { buttonNamed, click, FakeCms, longMeta, tick, type } from "./editor-harness";
import { AppFrame } from "../web/app-frame";
import { SECTIONS } from "../web/editor";
import { CmsError, type CmsClient } from "../web/editor/cms";
import { ContentView } from "../web/editor/content";
import { LinkSiteProvider } from "../web/editor/content-link";
import { ContentBrowser } from "../web/editor/content-browser";
import { FocusFrame, FocusProvider, useFocus } from "../web/editor/focus";
import { KEYBOARD_WAIT_MS } from "../web/editor/pill";
import { SETTLE_MS } from "../web/editor/ui/settled";
import { EditorProvider, useEditor } from "../web/editor/store";
import { toast } from "@decocms/ui/components/sonner.tsx";

// Monaco loads from the site; here it never comes.
mock.module("@monaco-editor/react", () => ({ default: () => null, loader: { config() {}, init: () => Object.assign(new Promise(() => {}), { cancel() {} }) } }));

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
  /** The blocks of the site; not given: Home with two sections, and About us. */
  blocks?: Record<string, Record<string, unknown>>;
}
/** The editor as a phone shows it. */
async function phone({ section: at = "editor", onSection = () => {}, sites, account, canWrite = true, publish, blocks }: Shown = {}) {
  const cms = new FakeCms(blocks ?? { "pages-Home": home(), "pages-About": about() }, longMeta(1));
  const base = cms.client() as unknown as Record<string, unknown>;
  const changes = () => (cms.saves.length ? { "pages-Home": { kind: "set", version: cms.versions["pages-Home"], baseVersion: "v0" } } : {});
  /** `save`: what a save answers with, while it is set. */
  const broken: { save: Error | null } = { save: null };
  const client = {
    ...base,
    changes: async () => ({ changes: changes() }),
    indexAndChanges: async (...a: unknown[]) => [((await (base.indexAndChanges as (...x: unknown[]) => Promise<unknown[]>)(...a)) as unknown[])[0], { changes: changes() }],
    save: async (...a: unknown[]) => {
      if (broken.save) throw broken.save;
      return { ...(await (base.save as (...x: unknown[]) => Promise<object>)(...a)), changes: changes() };
    },
    changesGet: async () => ({ entries: {} }),
    releases: async () => ({ live: null, revisions: [], nextCursor: null }),
    settled: async () => {},
    publish: publish ?? (async () => ({ result: "published", revision: "r9" })),
  } as unknown as CmsClient;
  let focus!: ReturnType<typeof useFocus>;
  let editor!: ReturnType<typeof useEditor>;
  const Grab = () => ((focus = useFocus()), (editor = useEditor()), null);
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  let shown = at;
  const render = (now: string, on = true) => (
    (shown = now),
    act(async () =>
      root!.render(
        <EditorProvider org="acme" site="shop" client={client} person="ana@example.com" userId="ana" canWrite={canWrite}>
          <LinkSiteProvider value={{ org: "acme", site: "shop" }}>
          <FocusProvider on={on}>
            <Grab />
            <FocusFrame sections={SECTIONS} section={now} onSection={onSection} site={{ title: "Acme store", org: "Acme" }} sites={sites} account={account}>
              {now === "editor" ? <ContentView mode="editor" /> : now === "content" ? <ContentBrowser /> : <p>screen</p>}
            </FocusFrame>
          </FocusProvider>
          </LinkSiteProvider>
        </EditorProvider>,
      ),
    )
  );
  await render(at);
  for (let i = 0; i < 6; i++) await tick();
  /** The phone turns, or the host's panel changes its width. */
  const turn = async (on: boolean) => {
    await render(shown, on);
    await tick(30);
  };
  return { cms, broken, edit: (...a: Parameters<typeof editor.edit>) => editor.edit(...a), refresh: () => editor.refresh(), focus: () => focus, render, turn };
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
    // "Done" is where "Edit" was: the second tap of a double tap.
    await click([...bar().querySelectorAll("button")].at(-1)!);
    expect(p.focus().nav.editing).toBe(true);
    await skip(SETTLE_MS + 20);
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
    await click(rows()[0]!.querySelector("button:not([data-sort-grip])"));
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

/** At 640px and less, and wider: a phone that turns, a host's panel that changes its width. */
describe("turned", () => {
  const field = (text: string) => [...document.querySelectorAll<HTMLInputElement>("input")].find((i) => i.value === text) ?? null;
  const saved = (cms: FakeCms) => (cms.blocks["pages-Home"] as unknown as Page).sections.map((s) => s.field1);
  const settle = async () => {
    for (let i = 0; i < 10; i++) await tick(60);
  };
  const form = async () => {
    const p = await phone();
    await click(buttonNamed("Edit"));
    await click(buttonNamed("Sections"));
    await click(document.querySelector("[data-section-row] button:not([data-sort-grip])"));
    await tick();
    return p;
  };

  test("the MCP app's frame keeps what is in it", async () => {
    let mounts = 0;
    const Inside = () => {
      useEffect(() => void mounts++, []);
      return <input />;
    };
    root = createRoot(document.body.appendChild(document.createElement("div")));
    const at = (on: boolean) => act(async () => root!.render(<AppFrame phone={on}><Inside /></AppFrame>));
    await at(true);
    const input = document.querySelector("input");
    await at(false);
    await at(true);
    expect([mounts, document.querySelector("input") === input]).toEqual([1, true]);
  });
  test("while typing: the same field, with its text, its caret and its next letters", async () => {
    const p = await form();
    const input = field("one")!;
    await type(input, "one more");
    input.setSelectionRange(3, 3);
    await p.turn(false);
    expect(field("one more")).toBe(input);
    expect([document.activeElement === input, input.selectionStart]).toEqual([true, 3]);
    await type(input, "one more word");
    await p.turn(true);
    expect(open()).toBe("edit");
    expect([field("one more word") === input, document.activeElement === input]).toEqual([true, true]);
    await type(input, "one more word!");
    await settle();
    expect(saved(p.cms)).toEqual(["one more word!", "two"]);
  });
  test("a form opened on the wide screen is open in the pill", async () => {
    const p = await form();
    await p.turn(false);
    await settle();
    await p.turn(true);
    await settle();
    expect(open()).toBe("edit");
    expect(front()!.contains(field("one"))).toBe(true);
  });
  test("while it saves: both edits are saved, in order", async () => {
    const p = await form();
    await type(field("one"), "first");
    await tick(420);
    await p.turn(false);
    await type(field("first"), "second");
    await p.turn(true);
    await settle();
    expect(saved(p.cms)).toEqual(["second", "two"]);
    expect(field("second")).not.toBeNull();
  });
  test("with the menu open: it is there again on the way back, and the wide screen has none", async () => {
    const p = await phone();
    await click(buttonNamed("Menu"));
    await p.turn(false);
    expect(document.querySelector("[data-pill]")).toBeNull();
    await p.turn(true);
    expect(open()).toBe("menu");
  });

  describe("while it publishes", () => {
    const publishing = async () => {
      let asked = 0;
      let end!: { ok(): void; fail(e: Error): void };
      const p = await phone({
        publish: () => {
          asked++;
          return new Promise((ok, fail) => (end = { ok: () => ok({ result: "published", revision: "r9" }), fail }));
        },
      });
      await click(buttonNamed("Edit"));
      await click(buttonNamed("Sections"));
      await click(document.querySelector("[data-section-row] button[aria-expanded]"));
      await click(document.querySelector("[data-move=down]"));
      await settle();
      await act(async () => p.focus().send({ type: "done" }));
      await act(async () => p.focus().open("review"));
      await tick();
      await click(buttonNamed("Publish 1 change"));
      return { ...p, asked: () => asked, end: async (run: (e: typeof end) => void) => {
        await act(async () => run(end));
        await tick(50);
      } };
    };
    const wideButton = () => [...document.querySelectorAll<HTMLButtonElement>("[role=dialog] button")].find((b) => b.textContent === "Publishing…" || b.textContent?.startsWith("Publish"));

    test("the wide screen waits for the same publish and cannot start another", async () => {
      const p = await publishing();
      expect(p.asked()).toBe(1);
      await p.turn(false);
      expect(wideButton()!.disabled).toBe(true);
      expect(p.focus().beginPublish(1)).toBe(false);
      await p.turn(true);
      expect(bar().textContent).toContain("Publishing");
      await p.end((e) => e.ok());
      expect(open()).toBe("result");
      expect(front()!.textContent).toContain("Published");
      expect(p.asked()).toBe(1);
    });
    test("a publish that ends well on the wide screen is never a failure on the way back", async () => {
      const p = await publishing();
      await p.turn(false);
      await p.end((e) => e.ok());
      expect(document.querySelector("[role=dialog]")).toBeNull();
      await p.turn(true);
      expect(open()).toBe("bar");
      expect(document.body.textContent).not.toContain("Couldn't publish");
    });
    test("the result stays what it was when the phone turns twice", async () => {
      const p = await publishing();
      await p.end((e) => e.ok());
      expect(front()!.textContent).toContain("Published");
      await p.turn(false);
      await p.turn(true);
      expect(open()).toBe("result");
      expect(front()!.textContent).toContain("Published");
      expect(front()!.textContent).not.toContain("Couldn't publish");
    });
    const note = () => [...document.querySelectorAll("textarea")].find((t) => t.maxLength > 0)!;
    const write = (text: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(note(), text);
        note().dispatchEvent(new Event("input", { bubbles: true }));
      });
    const again = async (p: Awaited<ReturnType<typeof publishing>>) => {
      await act(async () => p.focus().send({ type: "close" }));
      await tick(250);
      await act(async () => p.focus().open("review"));
      await tick(30);
    };
    test("the note of a failed publish is there for the same changes, not for others", async () => {
      const p = await publishing();
      await p.end((e) => e.fail(new CmsError("Not written.", 503)));
      await again(p);
      await write("My note");
      await click(buttonNamed("Publish 1 change"));
      await p.end((e) => e.fail(new CmsError("Not written.", 503)));
      await again(p);
      expect(note().value).toBe("My note");
      await act(async () => p.focus().open("edit"));
      await tick(30);
      await click(document.querySelector("[data-section-row] button[aria-expanded]"));
      await click(document.querySelector("[data-move=down]"));
      await settle();
      await again(p);
      expect(note().value).not.toBe("My note");
    });
    test("a failure is still one after a turn, and tries again", async () => {
      const p = await publishing();
      await p.end((e) => e.fail(new CmsError("The release could not be written.", 503)));
      await p.turn(false);
      await p.turn(true);
      expect(front()!.textContent).toContain("The release could not be written.");
      await click(buttonNamed("Try again"));
      await p.end((e) => e.ok());
      expect([p.asked(), front()!.textContent!.includes("Published")]).toEqual([2, true]);
    });
  });
});

test("a site with no page: the middle of the pill opens the pages, with New page", async () => {
  await phone({ blocks: { "blocks-Logo": section("logo") } });
  const middle = bar().querySelector<HTMLButtonElement>('button[data-rest="middle"]');
  expect(middle).not.toBeNull();
  await click(middle);
  expect(open()).toBe("pages");
  expect(front()!.textContent).toContain("Nothing here yet.");
  await click(buttonNamed("New page"));
  expect(front()!.textContent).toContain("Path");
});

describe("the pages of a big site", () => {
  const many = (n: number) => Object.fromEntries([["pages-Home", home()], ...Array.from({ length: n - 1 }, (_, i) => [`pages-${encodeURIComponent(i ? `Page ${i}` : "Promoção")}`, { __resolveType: "page", name: i ? `Page ${i}` : "Promoção", path: i ? `/p/${i}` : "/promo", sections: [] }])]) as Record<string, Record<string, unknown>>;
  const search = () => front()!.querySelector<HTMLInputElement>("input[type=search]");
  const listed = () => [...front()!.querySelectorAll("button")].map((b) => b.querySelector("span > span")?.textContent).filter(Boolean);
  const openPages = () => click(bar().querySelector('button[data-rest="middle"]'));

  test("eight pages: no search", async () => {
    await phone({ blocks: many(8) });
    await openPages();
    expect(search()).toBeNull();
    expect(front()!.textContent).not.toContain("Open now");
  });

  test("nine: the open page first, and a search with no accents that marks what it finds", async () => {
    await phone({ blocks: many(9) });
    await openPages();
    expect(front()!.textContent).toContain("Open now");
    expect(listed()[0]).toBe("Home");
    expect(front()!.querySelector("[aria-current]")!.textContent).toContain("Home");
    await type(search()!, "PROMOCAO");
    expect(listed()).toEqual(["Promoção"]);
    expect(front()!.querySelector("mark")!.textContent).toBe("Promoção");
    await type(search()!, "zebra");
    expect(listed()).toEqual([]);
    expect(front()!.querySelector("[role=status]")!.textContent).toBe("No page has “zebra” in its name or path.");
    expect(buttonNamed("New page")).not.toBeNull();
    await click(front()!.querySelector('[aria-label="Clear search"]'));
    expect([search()!.value, document.activeElement === search(), listed().length >= 9]).toEqual(["", true, true]);
  });

  test("a new search shows its first results, also in a list that was scrolled", async () => {
    await phone({ blocks: many(30) });
    await openPages();
    const list = search()!.closest<HTMLElement>(".overflow-y-auto")!;
    list.scrollTop = 500;
    await type(search()!, "page");
    expect(list.scrollTop).toBe(0);
  });

  test("the list gets short during a search: the field stays until it is empty", async () => {
    const p = await phone({ blocks: many(9) });
    await openPages();
    await type(search()!, "page");
    // Someone else deletes a page.
    delete p.cms.blocks["pages-Page%201"];
    await act(async () => p.refresh());
    await tick(30);
    expect([search()?.value, listed().includes("Page 1")]).toEqual(["page", false]);
    await type(search()!, "");
    expect(search()).toBeNull();
    expect(listed()).toContain("Page 2");
  });

  test("a low panel has New page after the results, not over them", async () => {
    Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 315 });
    try {
      await phone({ blocks: many(9) });
      await openPages();
      expect(buttonNamed("New page")!.closest(".overflow-y-auto")).not.toBeNull();
    } finally {
      delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
    }
  });

  test("a pasted link opens its page", async () => {
    await phone({ blocks: many(9) });
    await openPages();
    await type(search()!, "https://shop.example.com/p/3?x=1");
    expect(listed()[0]).toBe("Page 3");
    await click([...front()!.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Page 3")));
    await tick(30);
    expect(open()).toBe("bar");
    expect(barButtons()[1]).toContain("Page 3");
  });
});

describe("the height of a form", () => {
  const taller = () => front()!.querySelector<HTMLButtonElement>('[data-grip] > button[aria-expanded]');
  test("its handle makes it taller and shorter; the next form opens at the usual height", async () => {
    Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 844 });
    try {
      await phone();
      await click(buttonNamed("Edit"));
      await click(buttonNamed("Sections"));
      const height = () => Number.parseFloat((pill() as HTMLElement).style.height);
      expect([taller()!.getAttribute("aria-expanded"), taller()!.getAttribute("aria-label")]).toEqual(["false", "Make the panel taller"]);
      await click(taller());
      await tick(700);
      expect([taller()!.getAttribute("aria-expanded"), height()]).toEqual(["true", 788]);
      // A section opens at the height that the list had.
      await click(front()!.querySelector("[data-section-row] button:not([data-sort-grip])"));
      expect(taller()!.getAttribute("aria-expanded")).toBe("true");
      await click(taller());
      await tick(700);
      expect([taller()!.getAttribute("aria-expanded"), height()]).toEqual(["false", 456]);
      await click(taller());
      await click([...front()!.querySelectorAll("button")].find((b) => b.textContent === "Done")!);
      await click(buttonNamed("Sections"));
      expect(taller()!.getAttribute("aria-expanded")).toBe("false");
    } finally {
      delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
    }
  });
});

describe("the height of a form while someone types", () => {
  const taller = () => front()!.querySelector('[data-grip] > button[aria-expanded]')!.getAttribute("aria-expanded");
  /** A phone of 844 px, with a finger and a visual viewport. */
  const typing = async (run: (vv: EventTarget & { height: number }, input: HTMLElement) => Promise<void>) => {
    const real = { matchMedia: globalThis.matchMedia, vv: Object.getOwnPropertyDescriptor(globalThis, "visualViewport"), rect: HTMLElement.prototype.getBoundingClientRect };
    const vv = Object.assign(new EventTarget(), { height: 844, width: 390, offsetTop: 0, scale: 1 });
    Object.defineProperty(globalThis, "visualViewport", { value: vv, configurable: true });
    Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 844 });
    HTMLElement.prototype.getBoundingClientRect = () => ({ top: 0, bottom: 844, left: 0, right: 390, width: 390, height: 844 }) as DOMRect;
    globalThis.matchMedia = ((q: string) => ({ matches: q.includes("coarse"), addEventListener() {}, removeEventListener() {} })) as unknown as typeof matchMedia;
    try {
      await phone();
      await click(buttonNamed("Edit"));
      await click(buttonNamed("Sections"));
      await click(document.querySelector("[data-section-row] button:not([data-sort-grip])"));
      await run(vv, front()!.querySelector<HTMLElement>("input,[contenteditable=true]")!);
    } finally {
      globalThis.matchMedia = real.matchMedia;
      HTMLElement.prototype.getBoundingClientRect = real.rect;
      delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
      if (real.vv) Object.defineProperty(globalThis, "visualViewport", real.vv);
      else delete (globalThis as { visualViewport?: unknown }).visualViewport;
    }
  };

  test("a keyboard that the browser tells of: the page stays in sight over the form", () =>
    typing(async (vv, input) => {
      await act(async () => input.focus());
      vv.height = 508;
      await act(async () => void vv.dispatchEvent(new Event("resize")));
      await skip(KEYBOARD_WAIT_MS + 160);
      expect([taller(), (pill() as HTMLElement).style.height]).toEqual(["false", "292px"]);
    }));
  test("a keyboard that it does not tell of: the form gets the room, and gives it back", () =>
    typing(async (_vv, input) => {
      await act(async () => input.focus());
      await skip(KEYBOARD_WAIT_MS + 160);
      expect(taller()).toBe("true");
      await act(async () => input.blur());
      await tick(160);
      expect(taller()).toBe("false");
      // A tap on the page that shows does the same, and the focus stays in the panel.
      await act(async () => input.focus());
      await skip(KEYBOARD_WAIT_MS + 160);
      expect(taller()).toBe("true");
      const shade = [...pill().parentElement!.children].filter((e) => e.classList.contains("bg-scrim")).at(-1)!;
      expect(shade.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }))).toBe(false);
      await click(shade);
      await tick(160);
      expect([taller(), document.activeElement === front()]).toEqual(["false", true]);
    }));
});

test("Add section goes up too; a tap on the page makes it lower first, and then closes it", async () => {
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 844 });
  try {
    await phone();
    await click(buttonNamed("Edit"));
    await click(buttonNamed("Sections"));
    await click(buttonNamed("Add section"));
    await tick(30);
    expect(front()!.getAttribute("aria-label")).toBe("Add section");
    // A finger pulls the header up.
    const head = front()!.querySelector<HTMLElement>("[data-grip]")!;
    const touch = (type: string, y: number) => act(async () => void head.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { touches: type === "touchend" ? [] : [{ clientX: 100, clientY: y }] })));
    await touch("touchstart", 500);
    for (const y of [480, 380, 280, 200]) await touch("touchmove", y);
    await touch("touchend", 200);
    const tall = () => front()!.querySelector("[data-grip] > button[aria-expanded]")!.getAttribute("aria-expanded");
    expect(tall()).toBe("true");
    const strip = () => [...pill().parentElement!.children].filter((e) => e.classList.contains("bg-scrim") && !e.classList.contains("pointer-events-none")).at(-1)!;
    await click(strip());
    expect([front()!.getAttribute("aria-label"), tall()]).toEqual(["Add section", "false"]);
    await click(strip());
    await tick(30);
    expect([front()!.getAttribute("aria-label"), tall()]).toEqual(["Sections", "false"]);
  } finally {
    delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
  }
});

describe("the grip of a row", () => {
  const listOf = (names: string[]) => ({ "pages-Home": { __resolveType: "page", name: "Home", path: "/", sections: names.map(section) } });
  const saved = (p: Awaited<ReturnType<typeof phone>>) => (p.cms.blocks["pages-Home"] as unknown as Page).sections.map((x) => x.field1);
  const rows = () => [...document.querySelectorAll<HTMLElement>("[data-section-row]")];
  const grip = (i: number) => rows()[i]!.querySelector<HTMLElement>("[data-sort-grip]")!;
  const pointer = (el: Element, type: string, y: number, more = {}) => act(async () => void el.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { pointerId: 1, pointerType: "touch", isPrimary: true, button: 0, clientX: 20, clientY: y, ...more })));
  const up = () => rows().findIndex((r) => r.className.includes("z-10"));
  const real = HTMLElement.prototype.getBoundingClientRect;
  // Rows of 60 px.
  beforeEach(() => {
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const i = this.hasAttribute("data-sort-row") ? [...this.parentElement!.children].indexOf(this) : -1;
      const [top, height] = i >= 0 ? [i * 60, 60] : [0, 600];
      return { top, height, bottom: top + height, left: 0, right: 390, width: 390 } as DOMRect;
    };
  });
  afterEach(() => void (HTMLElement.prototype.getBoundingClientRect = real));
  const edit = async (names: string[], canWrite = true) => {
    const p = await phone({ blocks: listOf(names), canWrite });
    await click(buttonNamed("Edit") ?? bar().querySelector("[data-rest=right]"));
    await click(buttonNamed("Sections"));
    return p;
  };

  test("lifts at once, and the row goes where it is dropped; Undo puts it back", async () => {
    const p = await edit(["one", "two", "three"]);
    const g = grip(0);
    await pointer(g, "pointerdown", 30);
    expect(up()).toBe(0);
    await pointer(g, "pointermove", 110);
    await tick(40);
    await pointer(g, "pointerup", 110);
    await skip(260);
    await skip(1200);
    expect([saved(p), up()]).toEqual([["two", "one", "three"], -1]);
    await click(buttonNamed("Undo"));
    await skip(1200);
    expect(saved(p)).toEqual(["one", "two", "three"]);
  });

  test("a tap on it opens nothing and moves nothing; Escape puts the row back and keeps the panel", async () => {
    const p = await edit(["one", "two"]);
    await pointer(grip(0), "pointerdown", 30);
    await pointer(grip(0), "pointerup", 30);
    await click(grip(0));
    await skip(260);
    expect([front()!.getAttribute("aria-label"), up()]).toEqual(["Sections", -1]);
    await pointer(grip(0), "pointerdown", 30);
    await pointer(grip(0), "pointermove", 100);
    await tick(40);
    await key("Escape");
    await skip(260);
    expect([front()?.getAttribute("aria-label"), up(), p.cms.saves.length]).toEqual(["Sections", -1, 0]);
  });

  test("it closes the options that are open", async () => {
    await edit(["one", "two"]);
    await click(rows()[1]!.querySelector("button[aria-expanded]"));
    expect(document.querySelector("[data-move]")).not.toBeNull();
    await pointer(grip(0), "pointerdown", 30);
    expect(document.querySelector("[data-move]")).toBeNull();
    await pointer(grip(0), "pointercancel", 30);
    await skip(260);
    expect(up()).toBe(-1);
  });

  test("the move is saved when the finger goes up: a tap on a row, or a second drag, right after it does not lose it", async () => {
    const p = await edit(["one", "two", "three"]);
    const dragFirst = async () => {
      await pointer(grip(0), "pointerdown", 30);
      await pointer(grip(0), "pointermove", 110);
      await tick(40);
      await pointer(grip(0), "pointerup", 110);
    };
    await dragFirst();
    await dragFirst();
    // The row that the finger sees there: "two" is first again.
    await click(rows()[0]!.querySelector("button:not([data-sort-grip])"));
    expect(front()!.querySelector("input")!.value).toBe("one");
    await skip(1500);
    expect(saved(p)).toEqual(["one", "two", "three"]);
    await click(buttonNamed("Back to Sections") ?? front()!.querySelector("button[aria-label^=Back]"));
    await dragFirst();
    await click(rows()[0]!.querySelector("button:not([data-sort-grip])"));
    expect(front()!.querySelector("input")!.value).toBe("two");
    await skip(1500);
    expect(saved(p)).toEqual(["two", "one", "three"]);
  });

  test("a change by someone else that arrives during the drag ends it, and nothing moves", async () => {
    const p = await edit(["one", "two", "three"]);
    await pointer(grip(0), "pointerdown", 30);
    await pointer(grip(0), "pointermove", 110);
    await tick(40);
    p.cms.saveAsOther("pages-Home", listOf(["one", "two", "three, by Bia"])["pages-Home"]);
    await act(async () => p.refresh());
    await tick(30);
    expect(up()).toBe(-1);
    await pointer(grip(0), "pointerup", 110);
    await skip(1500);
    expect([saved(p), p.cms.saves.length]).toEqual([["one", "two", "three, by Bia"], 0]);
  });

  test("a change of the list in this window during the drag: an edit goes on, another order ends it", async () => {
    const p = await edit(["one", "two", "three"]);
    const page = (names: string[]) => ({ ...listOf(names)["pages-Home"] });
    await pointer(grip(0), "pointerdown", 30);
    await pointer(grip(0), "pointermove", 110);
    await tick(40);
    await act(async () => p.edit("pages-Home", page(["one", "two", "three, edited"])));
    expect(up()).toBe(0);
    await pointer(grip(0), "pointerup", 110);
    await skip(260);
    await skip(1200);
    expect(saved(p)).toEqual(["two", "one", "three, edited"]);

    await pointer(grip(0), "pointerdown", 30);
    await pointer(grip(0), "pointermove", 110);
    await tick(40);
    await act(async () => p.edit("pages-Home", page(["new", "two", "one", "three, edited"])));
    expect(up()).toBe(-1);
    await pointer(grip(0), "pointerup", 110);
    await skip(1500);
    expect(saved(p)).toEqual(["new", "two", "one", "three, edited"]);
    expect(document.body.textContent).toContain("The list changed. Nothing moved.");
  });

  test("the arrow keys move the row, and the focus goes with it", async () => {
    const p = await edit(["one", "two", "three"]);
    const press = (k: string) => act(async () => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })));
    grip(0).focus();
    await press("ArrowUp");
    await press("ArrowDown");
    await press("ArrowDown");
    await skip(1500);
    expect([saved(p), document.activeElement === grip(2)]).toEqual([["two", "three", "one"], true]);
  });

  test("a person who can only see has no grip and no options", async () => {
    await edit(["one", "two"], false);
    expect(rows()).toHaveLength(2);
    expect(document.querySelector("[data-sort-grip],[data-section-row] button[aria-expanded]")).toBeNull();
  });
});

test("Undo keeps the options on the section that moved", async () => {
  await phone();
  await click(buttonNamed("Edit"));
  await click(buttonNamed("Sections"));
  const rows = () => [...document.querySelectorAll("[data-section-row]")];
  await click(rows()[0]!.querySelector("button[aria-expanded]"));
  await click(rows()[0]!.querySelector("[data-move=down]"));
  const openRow = () => rows().findIndex((r) => r.querySelector("[data-move]"));
  expect(openRow()).toBe(1);
  await click(buttonNamed("Undo"));
  expect(openRow()).toBe(0);
});

/** The form of a page in Content on a phone: a wide screen opened it, and then the phone turned. A tap on a phone opens the page itself. */
const openForm = async (p: Awaited<ReturnType<typeof phone>>, name: string) => {
  await click([...document.querySelectorAll("[data-content-columns] button")].find((b) => b.textContent!.startsWith("Pages"))!);
  await p.turn(false);
  await click([...document.querySelectorAll("li button")].find((b) => b.textContent!.startsWith(name))!);
  await tick(50);
  await p.turn(true);
};

test("the link and the JSON of a page are in the menu of its sections", async () => {
  await phone();
  await click(buttonNamed("Edit"));
  await click(buttonNamed("Sections"));
  const menu = async () => {
    await act(async () => void document.querySelector("[data-front] button[aria-haspopup=menu]")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    await tick(30);
    return [...document.querySelectorAll<HTMLElement>("[role=menuitem]")];
  };
  const items = await menu();
  expect(items.map((i) => i.textContent)).toEqual(["Page settings", "Copy link", "JSON", "DeleteThe site needs a home page."]);
  await click(items[2]);
  await tick(30);
  expect(front()!.getAttribute("aria-label")).toBe("JSON");
  await click(buttonNamed("Back to Sections"));
  expect(front()!.getAttribute("aria-label")).toBe("Sections");
});

test("in Content, an opened form ends the offer to undo", async () => {
  const p = await phone({ section: "content" });
  await openForm(p, "Home");
  await click(document.querySelector("[data-section-row] button[aria-expanded]"));
  await click(document.querySelector("[data-move=down]"));
  expect(p.focus().notice).not.toBeNull();
  await click(document.querySelector("[data-section-row] button:not([data-sort-grip])"));
  await tick();
  expect(p.focus().notice).toBeNull();
  expect(buttonNamed("Undo")).toBeNull();
});

describe("Done with the page's path still in its field", () => {
  const path = () => [...document.querySelectorAll<HTMLInputElement>("input")].find((i) => i.placeholder.startsWith("/") || i.value.startsWith("/"))!;
  const settings = async () => {
    const p = await phone({ blocks: { "pages-Home": home(), "pages-About": about() } });
    await click(buttonNamed("Edit"));
    await click(buttonNamed("Sections"));
    const menu = document.querySelector<HTMLElement>("[data-front] button[aria-haspopup=menu]")!;
    await act(async () => void menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    await tick(30);
    await click([...document.querySelectorAll("[role=menuitem]")].find((m) => m.textContent!.includes("Page settings"))!);
    await tick(30);
    return p;
  };
  const done = () => click([...front()!.querySelectorAll("button")].find((b) => b.textContent === "Done")!);

  test("asks before it closes, and saves the answer", async () => {
    const p = await settings();
    await type(path(), "/new-home");
    await done();
    const dialog = document.querySelector("[role=alertdialog]")!;
    expect(dialog.textContent).toContain("/new-home");
    expect(p.focus().nav.panel).toBe("edit");
    await click([...dialog.querySelectorAll("button")].at(-1)!);
    for (let i = 0; i < 10; i++) await tick(60);
    expect((p.cms.blocks["pages-Home"] as { path: string }).path).toBe("/new-home");
    await done();
    expect(p.focus().nav.panel).toBeNull();
  });
  test("a path that cannot be saved says so instead of closing", async () => {
    const p = await settings();
    await type(path(), "no slash");
    await done();
    expect(p.focus().nav.panel).toBe("edit");
    expect(front()!.querySelector("[role=alert]")).not.toBeNull();
    await done();
    expect(p.focus().nav.panel).toBeNull();
  });
});

test("a keyboard that the frame cannot see: the field goes to the top of its panel, with room under it", async () => {
  const real = globalThis.matchMedia;
  globalThis.matchMedia = ((q: string) => ({ matches: q.includes("coarse"), addEventListener() {}, removeEventListener() {} })) as unknown as typeof matchMedia;
  try {
    await phone();
    await click(buttonNamed("Edit"));
    await click(buttonNamed("Sections"));
    await click(document.querySelector("[data-section-row] button:not([data-sort-grip])"));
    const input = front()!.querySelector("input")!;
    const scroller = input.closest<HTMLElement>("[data-slot=scroll-area-viewport]")!;
    Object.defineProperty(scroller, "clientHeight", { value: 200 });
    input.getBoundingClientRect = () => ({ top: 700, bottom: 740 }) as DOMRect;
    scroller.getBoundingClientRect = () => ({ top: 400, bottom: 600 }) as DOMRect;
    await act(async () => input.focus());
    await skip(KEYBOARD_WAIT_MS + 60);
    expect([scroller.style.paddingBottom, scroller.scrollTop]).toEqual(["140px", 256]);
    await act(async () => input.blur());
    expect(scroller.style.paddingBottom).toBe("");
  } finally {
    globalThis.matchMedia = real;
  }
});

test("the next field, with the keyboard already open, does not count as a keyboard the frame cannot see", async () => {
  const real = { matchMedia: globalThis.matchMedia, vv: Object.getOwnPropertyDescriptor(globalThis, "visualViewport") };
  const vv = Object.assign(new EventTarget(), { height: 800, width: 390, offsetTop: 0, scale: 1 });
  Object.defineProperty(globalThis, "visualViewport", { value: vv, configurable: true });
  globalThis.matchMedia = ((q: string) => ({ matches: q.includes("coarse"), addEventListener() {}, removeEventListener() {} })) as unknown as typeof matchMedia;
  try {
    await phone();
    await click(buttonNamed("Edit"));
    await click(buttonNamed("Sections"));
    await click(document.querySelector("[data-section-row] button:not([data-sort-grip])"));
    const [first, second] = [...front()!.querySelectorAll<HTMLElement>("input,[contenteditable=true]")];
    const scroller = first!.closest<HTMLElement>("[data-slot=scroll-area-viewport]")!;
    const to = second ?? first!;
    await act(async () => first!.focus());
    vv.height = 460;
    await act(async () => void vv.dispatchEvent(new Event("resize")));
    await act(async () => first!.blur());
    await act(async () => to.focus());
    await skip(KEYBOARD_WAIT_MS + 60);
    expect(scroller.style.paddingBottom).toBe("");
  } finally {
    globalThis.matchMedia = real.matchMedia;
    if (real.vv) Object.defineProperty(globalThis, "visualViewport", real.vv);
    else delete (globalThis as { visualViewport?: unknown }).visualViewport;
  }
});

describe("Content on a phone", () => {
  const at = () => document.querySelector("[data-content-columns]")?.getAttribute("data-content-columns");
  const title = () => document.querySelector("h1")!.textContent;
  const row = (text: string) => [...document.querySelectorAll<HTMLButtonElement>("[data-content-columns] button")].find((b) => b.textContent!.startsWith(text))!;
  const promo = () => ({ "pages-Home": home(), "pages-About": about(), Promo: section("sale") });
  test("is one column at a time: the types, the entries, the entry; Back goes one up", async () => {
    await phone({ section: "content", blocks: promo() });
    expect([at(), title()]).toEqual(["0", "Content"]);
    await click(row("Pages"));
    expect([at(), title()]).toEqual(["1", "Pages"]);
    expect(buttonNamed("New page")).not.toBeNull();
    await click(buttonNamed("Back to Content"));
    expect(at()).toBe("0");
    // A saved section is in the first list.
    await click(row("Long"));
    expect([at(), title()]).toEqual(["2", "Promo"]);
    await click(buttonNamed("Back to Content"));
    expect(at()).toBe("0");
  });
  test("the focus goes to the title when the tapped row is gone, from each column", async () => {
    for (const name of ["Pages", "Long"]) {
      await phone({ section: "content", blocks: promo() });
      await act(async () => row(name).focus());
      await click(row(name));
      expect(document.activeElement === document.querySelector("h1")).toBe(true);
      await act(async () => root?.unmount());
      document.body.innerHTML = "";
    }
  });
  test("Back leaves the field first: one that asks when it is left keeps the entry open", async () => {
    const p = await phone({ section: "content" });
    await openForm(p, "Home");
    const field = document.querySelector("[data-content-column]:last-child")!.appendChild(document.createElement("input"));
    const asked = document.createElement("div");
    asked.setAttribute("role", "alertdialog");
    field.addEventListener("blur", () => document.body.append(asked), { once: true });
    field.focus();
    await click(buttonNamed("Back to Pages"));
    expect([document.activeElement === field, at()]).toEqual([false, "2"]);
    asked.remove();
    await click(buttonNamed("Back to Pages"));
    expect(at()).toBe("1");
    field.remove();
  });
  test("the Undo of a page is not offered in another block", async () => {
    const p = await phone({ section: "content", blocks: promo() });
    await openForm(p, "Home");
    await click(document.querySelector("[data-section-row] button[aria-expanded]"));
    await click(document.querySelector("[data-move=down]"));
    expect(p.focus().notice).not.toBeNull();
    await click(buttonNamed("Back to Pages"));
    await click(buttonNamed("Back to Content"));
    await click(row("Long"));
    await tick(30);
    expect(p.focus().notice).toBeNull();
  });
  test("turned, the open entry stays, with its three columns", async () => {
    const p = await phone({ section: "content" });
    await openForm(p, "Home");
    const form = document.querySelector("[data-content-column]:last-child")!.firstElementChild;
    await p.turn(false);
    expect(document.querySelector("[data-content-columns]")).toBeNull();
    expect(document.querySelector("[data-content-column]:last-child")!.firstElementChild).toBe(form);
    await p.turn(true);
    expect([at(), title()]).toEqual(["2", "Home"]);
  });
});

test("a change that was not saved shows in the open panel and over the bar, with no toast, until it is saved", async () => {
  const p = await phone();
  const problem = () => document.querySelector("[data-save-problem]");
  await click(buttonNamed("Edit"));
  await click(buttonNamed("Sections"));
  expect(problem()).toBeNull();
  p.broken.save = new CmsError("The storage is down.", 503);
  await click(document.querySelector("[data-section-row] button[aria-expanded]"));
  await click(document.querySelector("[data-move=down]"));
  await skip(1500);
  expect(front()!.contains(problem())).toBe(true);
  expect(problem()!.textContent).toBe("Not savedThe storage is down.Retry");
  expect(document.querySelector("[data-sonner-toast]")).toBeNull();
  await act(async () => p.focus().send({ type: "close" }));
  expect(pill().contains(problem())).toBe(false);
  expect(problem()).not.toBeNull();
  p.broken.save = null;
  await click(buttonNamed("Retry"));
  await skip(1500);
  expect(problem()).toBeNull();
});

test("on a wide screen, \"Not saved\" stays in a section with no draft bar, and a narrow one says it in the pill", async () => {
  const toasted = () => toast.getToasts().some((t) => t.id === "draft-save-error");
  const p = await phone();
  await p.turn(false);
  p.broken.save = new CmsError("The storage is down.", 503);
  const page = p.cms.blocks["pages-Home"] as Record<string, unknown>;
  await act(async () => p.edit("pages-Home", { ...page, name: "Start" }));
  await skip(1500);
  expect(toasted()).toBe(true);
  await p.render("releases", false);
  await tick(30);
  expect(toasted()).toBe(true);
  await p.turn(true);
  expect([toasted(), !!document.querySelector("[data-save-problem]")]).toEqual([false, true]);
  await p.turn(false);
  expect(toasted()).toBe(true);
});
