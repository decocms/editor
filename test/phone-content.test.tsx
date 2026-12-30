// Content and Blog on a phone (web/editor/content-browser.tsx, web/editor/blog.tsx): the lists of the drawers, a page that
// opens as itself, and Undo after a delete.
import { afterEach, describe, expect, test } from "bun:test";
import { act, useState } from "react";
import type { Root } from "react-dom/client";
import { createRoot, useDom } from "./dom";
import { buttonNamed, click, FakeCms, longMeta, tick } from "./editor-harness";
import { SECTIONS } from "../web/editor";
import { BlogView } from "../web/editor/blog";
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

async function show(section: "content" | "blog", { phone = true, canWrite = true } = {}) {
  const cms = new FakeCms({ "pages-Home": page("Home", "/"), "pages-A sale with a long name that is shown whole": page("A sale with a long name that is shown whole", "/sale"), ...POSTS }, meta());
  const now: { section: string; ed: ReturnType<typeof useEditor>; focus: ReturnType<typeof useFocus>; go(s: string): void } = { section, ed: null!, focus: null!, go: () => {} };
  const Grab = () => ((now.ed = useEditor()), (now.focus = useFocus()), null);
  const Screen = () => {
    const [at, setAt] = useState<string>(section);
    now.section = at;
    now.go = setAt;
    return (
      <FocusFrame sections={SECTIONS} section={at} onSection={setAt} site={{ title: "Acme store", org: "Acme" }}>
        <Grab />
        {at === "content" ? <ContentBrowser /> : at === "blog" ? <BlogView /> : <p>the page</p>}
      </FocusFrame>
    );
  };
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root!.render(
      <EditorProvider org="acme" site="shop" client={cms.client()} person="ana@example.com" canWrite={canWrite}>
        <FocusProvider on={phone}>
          <Screen />
        </FocusProvider>
      </EditorProvider>,
    ),
  );
  for (let i = 0; i < 12; i++) await tick(5);
  return now;
}
const row = (text: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent!.startsWith(text))!;
const bar = () => [...document.querySelectorAll('[data-pill] [role=group][aria-label="Editor"] button')].map((b) => b.getAttribute("aria-label") ?? b.textContent);
const search = (v: string) =>
  act(async () => {
    const el = [...document.querySelectorAll<HTMLInputElement>("input")].find((i) => !i.closest("[inert], .hidden, .invisible") && /search/i.test(i.placeholder))!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, v);
    el.dispatchEvent(new Event("input", { bubbles: true }));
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
  test("a deleted post comes back with Undo, as it was", async () => {
    const now = await show("blog");
    await click(row("Wool"));
    const more = document.querySelector<HTMLElement>("header [aria-haspopup=menu]")!;
    await act(async () => void more.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    await tick();
    await click([...document.querySelectorAll("[role=menuitem]")].find((b) => b.textContent!.includes("Delete"))!);
    for (let i = 0; i < 6; i++) await tick();
    expect(now.ed.blocks["collections/blog/posts/a"]).toBeUndefined();
    expect(row("Wool")).toBeUndefined();
    expect(document.querySelector("[data-pill]")!.textContent).toContain("“Wool” deleted");
    await tick(SETTLE_MS + 20);
    await click(buttonNamed("Undo"));
    await tick(AUTOSAVE_MS + 100);
    expect(now.ed.blocks["collections/blog/posts/a"]!.body).toEqual(POSTS["collections/blog/posts/a"]);
    expect(now.ed.save.kind).not.toBe("error");
    expect(row("Wool")).toBeDefined();
  });
});
