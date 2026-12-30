// Content and Blog on a phone (web/editor/content-browser.tsx, web/editor/blog.tsx): the lists of the drawers, a page that
// opens as itself, and Undo after a delete.
import { afterEach, describe, expect, test } from "bun:test";
import { toast } from "@decocms/ui/components/sonner.tsx";
import { act, useState } from "react";
import type { Root } from "react-dom/client";
import { createRoot, useDom } from "./dom";
import { buttonNamed, click, FakeCms, longMeta, tick } from "./editor-harness";
import { SECTIONS } from "../web/editor";
import { BlogView } from "../web/editor/blog";
import { CmsError, type CmsClient } from "../web/editor/cms";
import { ContentBrowser } from "../web/editor/content-browser";
import { FocusFrame, FocusProvider, useFocus } from "../web/editor/focus";
import { AUTOSAVE_MS, EditorProvider, useEditor } from "../web/editor/store";
import { SETTLE_MS } from "../web/editor/ui/settled";

useDom();
let root: Root | null = null;
afterEach(async () => {
  // The last change is saved after a wait: it must end before this file's DOM goes.
  await tick(AUTOSAVE_MS + 50);
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const page = (name: string, path: string) => ({ __resolveType: "page", name, path, sections: [] });
const post = (title: string, date: string) => ({ name: title, __resolveType: "blog/loaders/Blogpost.ts", post: { title, date, slug: title.toLowerCase() } });
const meta = () => {
  const m = longMeta(1);
  const text = { type: "string" };
  return {
    ...m,
    manifest: { blocks: { ...m.manifest.blocks, loaders: { "blog/loaders/Blogpost.ts": { $ref: "#/definitions/Post" } } } },
    schema: { ...m.schema, definitions: { ...m.schema.definitions, Post: { type: "object", properties: { __resolveType: { type: "string", enum: ["blog/loaders/Blogpost.ts"], default: "blog/loaders/Blogpost.ts" }, name: text, post: { type: "object", title: "Post", properties: { title: { type: "string", title: "Title" }, slug: { type: "string", title: "Slug" } } } } } } },
  };
};
const POSTS = { "collections/blog/posts/a": post("Wool", "2026-12-03"), "collections/blog/posts/b": post("Boots", "2026-12-01") };

async function show(section: "content" | "blog", { phone = true, canWrite = true, with: over = () => ({}), blocks = {} }: { phone?: boolean; canWrite?: boolean; with?(base: any, cms: FakeCms): object; blocks?: Record<string, any> } = {}) {
  const cms = new FakeCms({ "pages-Home": page("Home", "/"), "pages-A sale with a long name that is shown whole": page("A sale with a long name that is shown whole", "/sale"), ...POSTS, ...blocks }, meta());
  const base = cms.client();
  const client = { ...base, ...over(base, cms) } as CmsClient;
  const now: { section: string; ed: ReturnType<typeof useEditor>; focus: ReturnType<typeof useFocus>; go(s: string): void } = { section, ed: null!, focus: null!, go: () => {} };
  const Grab = () => ((now.ed = useEditor()), (now.focus = useFocus()), null);
  const Screen = () => {
    const [at, setAt] = useState<string>(section);
    now.section = at;
    now.go = setAt;
    return (
      <FocusFrame sections={SECTIONS} section={at} onSection={setAt} site={{ title: "Acme store", org: "Acme" }}>
        <Grab />
        {at === "content" ? <ContentBrowser /> : at === "blog" ? <BlogView /> : <button type="button" onClick={() => under.push(at)}>Under</button>}
      </FocusFrame>
    );
  };
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root!.render(
      <EditorProvider org="acme" site="shop" client={client} person="ana@example.com" userId="ana" canWrite={canWrite}>
        <FocusProvider on={phone}>
          <Screen />
        </FocusProvider>
      </EditorProvider>,
    ),
  );
  for (let i = 0; i < 12; i++) await tick(5);
  return now;
}
/** What the button under the tapped row got. */
const under: string[] = [];
const row = (text: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent!.startsWith(text))!;
const bar = () => [...document.querySelectorAll('[data-pill] [role=group][aria-label="Editor"] button')].map((b) => b.getAttribute("aria-label") ?? b.textContent);
const search = (v: string) =>
  act(async () => {
    const el = [...document.querySelectorAll<HTMLInputElement>("input")].find((i) => !i.closest("[inert], .hidden, .invisible") && /search/i.test(i.placeholder))!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, v);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });

/** A finger: the press, then the click it makes. */
const tap = (el: Element, clientY = 0) =>
  act(async () => {
    el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, clientY }));
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1, clientY }));
  });

describe("a double tap", () => {
  test("on a page does not press what the page has there; another place counts at once", async () => {
    under.length = 0;
    await show("content");
    await click(row("Pages"));
    await tap(row("Home"));
    await tap(row("Under"));
    expect(under).toEqual([]);
    await tap(row("Under"), 200);
    expect(under).toEqual(["editor"]);
  });
  test("on what opens a drawer does not press what the drawer has there", async () => {
    const now = await show("blog");
    await tap(buttonNamed("Menu")!);
    await tap(row("Drafts"));
    expect(now.focus.nav.panel).toBe("menu");
    await tick(SETTLE_MS);
    await tap(row("Drafts"));
    expect(now.focus.nav.panel).toBe("drafts");
  });
});

describe("content", () => {
  test("a page opens as itself, on the screen of the page, with its sections", async () => {
    const now = await show("content");
    await click(row("Pages"));
    await click(row("A sale with a long name that is shown whole"));
    await tick();
    expect(now.section).toBe("editor");
    expect(now.focus.page).toEqual({ name: "pages-A sale with a long name that is shown whole", visited: null, label: "A sale with a long name that is shown whole" });
    expect(now.focus.nav.panel).toBe("edit");
  });
  test("back from a page: the same list, with its search and its place; another screen forgets it", async () => {
    const now = await show("content");
    await click(row("Pages"));
    await search("a");
    const box = () => row("A sale with").closest<HTMLElement>(".overflow-y-auto")!;
    box().scrollTop = 120;
    await click(row("A sale with"));
    expect(now.section).toBe("editor");
    await act(async () => now.go("content"));
    await tick();
    expect(document.querySelector("h1")!.textContent).toBe("Pages");
    // The search of a wide screen is there too, hidden.
    expect([...document.querySelectorAll("input")].filter((i) => i.value === "a").length).toBe(2);
    expect(box().scrollTop).toBe(120);
    await click(row("A sale with"));
    await act(async () => now.go("blog"));
    await act(async () => now.go("content"));
    await tick();
    expect(document.querySelector("h1")!.textContent).toBe("Content");
  });
  test("another way to the page opens no drawer", async () => {
    const now = await show("content");
    await tick(SETTLE_MS + 20);
    await click(buttonNamed("Page"));
    expect(now.section).toBe("editor");
    expect(now.focus.nav.panel).toBeNull();
  });
  test("on a wide screen the page opens in the third column, as before", async () => {
    const now = await show("content", { phone: false });
    await click(row("A sale with a long name that is shown whole"));
    expect(now.section).toBe("content");
    expect(document.querySelector("li [aria-current=true]")!.textContent).toContain("A sale with a long name");
  });
  test("a row and its menu are two buttons; who may only read has no menu", async () => {
    for (const canWrite of [true, false]) {
      await show("content", { canWrite });
      const rows = row("Home");
      if (canWrite) {
        await click(row("Pages"));
        expect(rows.querySelector("button")).toBeNull();
      }
      expect(!!document.querySelector('[aria-label="More options for Home"], [aria-label*="Home"][aria-haspopup=menu]')).toBe(canWrite);
      await act(async () => root?.unmount());
      root = null;
      document.body.innerHTML = "";
    }
  });
});

describe("blog", () => {
  test("the list, its search, and a post with its title at the top", async () => {
    await show("blog");
    expect(bar()).toEqual(["Menu", "New post"]);
    await search("woo");
    expect(row("Boots")).toBeUndefined();
    await click(row("Wool"));
    expect(document.querySelector("h1")!.textContent).toBe("Wool");
    // The record is one group, and it is open.
    expect([...document.querySelectorAll("input")].some((i) => i.value === "wool")).toBe(true);
    expect(bar()).toEqual(["Menu", "Page"]);
    await click(buttonNamed("Back to Posts"));
    expect(document.querySelector("h1")!.textContent).toBe("Blog");
  });
  const A = "collections/blog/posts/a";
  const body = () => document.querySelector("[data-pill]")!.textContent;
  /** The draft has a change of these records. */
  const changed = (...keys: string[]) => (base: any) => {
    const changes = Object.fromEntries(keys.map((k) => [k, { kind: "set", version: "v1", baseVersion: "v0" }]));
    return { boot: async (...a: unknown[]) => ({ ...(await base.boot(...a)), changes: { changes } }), changes: async () => ({ changes }), indexAndChanges: async (...a: unknown[]) => [(await base.indexAndChanges(...a))[0], { changes }] };
  };
  const pressDelete = async () => {
    await act(async () => void document.querySelector("header [aria-haspopup=menu]")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    await tick();
    await tap([...document.querySelectorAll("[role=menuitem]")].find((b) => b.textContent!.includes("Delet"))!);
  };
  const settle = async () => {
    for (let i = 0; i < 6; i++) await tick();
  };
  const undo = async () => {
    await tick(SETTLE_MS + 20);
    await click(buttonNamed("Undo"));
    await tick(AUTOSAVE_MS + 100);
  };

  test("a deleted post comes back with Undo, as it was", async () => {
    const now = await show("blog", { with: changed(A) });
    await click(row("Wool"));
    await pressDelete();
    await settle();
    expect(now.ed.blocks[A]).toBeUndefined();
    expect(row("Wool")).toBeUndefined();
    expect(body()).toContain("Deleted: “Wool”");
    await undo();
    expect(now.ed.blocks[A]!.body).toEqual(POSTS[A]);
    expect(now.ed.save.kind).not.toBe("error");
    expect(row("Wool")).toBeDefined();
  });
  test("Undo of a post as the live site has it takes it out of the draft, with no new version", async () => {
    const discarded: string[][] = [];
    const now = await show("blog", {
      with: (_, cms) => ({
        discard: async (_d: string, names: string[]) => {
          discarded.push(names);
          for (const n of names) cms.saveAsOther(n, POSTS[n as typeof A]);
        },
      }),
    });
    await click(row("Wool"));
    await pressDelete();
    await settle();
    await undo();
    expect(discarded).toEqual([[A]]);
    expect(row("Wool")).toBeDefined();
    expect(now.ed.save.kind).toBe("idle");
  });
  test("an old key, not of the blog's folder, is in the list as soon as Undo saves it", async () => {
    let reads = true;
    await show("blog", {
      blocks: { "my-old-post": post("Old", "2026-12-09") },
      with: (base) => ({
        ...changed("my-old-post")(base),
        indexAndChanges: async (...a: unknown[]) => {
          if (!reads) return new Promise(() => {});
          return [(await base.indexAndChanges(...a))[0], { changes: { "my-old-post": { kind: "set", version: "v1", baseVersion: "v0" } } }];
        },
      }),
    });
    await click(row("Old"));
    await pressDelete();
    await settle();
    reads = false;
    expect(row("Old")).toBeUndefined();
    await undo();
    expect(row("Old")).toBeDefined();
  });
  test("a slow delete runs once, and does not close another record", async () => {
    let end!: () => void;
    let calls = 0;
    const now = await show("blog", { with: (base) => ({ apply: async (...a: unknown[]) => (calls++, await new Promise<void>((r) => (end = r)), base.apply(...a)) }) });
    await click(row("Wool"));
    await pressDelete();
    await tick();
    await pressDelete();
    expect(document.querySelector("[role=menuitem]")!.textContent).toContain("Deleting…");
    expect(document.querySelector("[role=menuitem]")!.getAttribute("aria-disabled")).toBe("true");
    await act(async () => void document.querySelector("[role=menu]")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    await click(buttonNamed("Back to Posts"));
    await click(row("Boots"));
    end();
    await settle();
    expect([calls, now.ed.blocks[A]]).toEqual([1, undefined]);
    expect(document.querySelector("h1")!.textContent).toBe("Boots");
  });
  test("the delete worked and only the read after it failed: it is a delete, with Undo", async () => {
    let broken = false;
    toast.dismiss();
    const now = await show("blog", {
      with: (base) => ({
        ...changed(A)(base),
        apply: async (...a: unknown[]) => ((broken = true), base.apply(...a)),
        indexAndChanges: async (...a: unknown[]) => {
          if (broken) throw new Error("The storage is down.");
          return [(await base.indexAndChanges(...a))[0], { changes: { [A]: { kind: "set", version: "v1", baseVersion: "v0" } } }];
        },
      }),
    });
    const toasts = toast.getToasts().length;
    await click(row("Wool"));
    await pressDelete();
    await settle();
    expect(toast.getToasts().length).toBe(toasts);
    expect([row("Wool"), document.querySelector("h1")!.textContent]).toEqual([undefined as never, "Blog"]);
    await undo();
    expect(row("Wool")).toBeDefined();
    expect(now.ed.save.kind).not.toBe("error");
  });
  test("a delete that meets a change of someone else says so, and can go on", async () => {
    let calls = 0;
    const now = await show("blog", {
      with: (base) => ({
        apply: async (...a: unknown[]) => {
          if (calls++ === 0) throw new CmsError("a precondition failed", 200, -32002);
          return base.apply(...a);
        },
      }),
    });
    await click(row("Wool"));
    await pressDelete();
    await settle();
    const said = toast.getToasts().at(-1) as unknown as { description: string; action: { label: string; onClick(): void } };
    expect(said.description).toBe("Someone else changed this in the same draft. Delete it anyway?");
    expect(document.querySelector("h1")!.textContent).toBe("Wool");
    await act(async () => said.action.onClick());
    await settle();
    expect(now.ed.blocks[A]).toBeUndefined();
  });
  test("the second tap on Delete does not press what the list has there", async () => {
    await show("blog");
    await click(row("Wool"));
    await pressDelete();
    await settle();
    const authors = () => [...document.querySelectorAll<HTMLElement>("header button")].find((b) => b.textContent === "Authors")!;
    await tap(authors());
    expect(authors().getAttribute("aria-pressed") ?? authors().getAttribute("aria-checked") ?? authors().getAttribute("aria-current")).not.toBe("true");
    expect(row("Boots")).toBeDefined();
    await tap(authors(), 300);
    expect(row("Boots")).toBeUndefined();
  });
  test("who may only read gets no New, no Delete, and fields that take nothing", async () => {
    for (const phone of [true, false]) {
      await show("blog", { canWrite: false, phone });
      expect(buttonNamed("New post")).toBeNull();
      await click(row("Wool"));
      expect([...document.querySelectorAll("button")].some((b) => b.textContent!.trim() === "Delete")).toBe(false);
      expect(document.querySelector("header [aria-haspopup=menu]")).toBeNull();
      expect([...document.querySelectorAll("input")].filter((i) => /^wool$/i.test(i.value)).every((i) => i.closest("[inert]"))).toBe(true);
      expect(document.querySelector("[role=note]")).not.toBeNull();
      await act(async () => root?.unmount());
      root = null;
      document.body.innerHTML = "";
    }
  });
});
