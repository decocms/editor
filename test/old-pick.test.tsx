// The one check of the draft used last that the editor, not the person, chose (`oldPick`), and its notice.
import { createRoot, useDom } from "./dom";
import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { FakeCms, tick } from "./editor-harness";
import type { CmsClient } from "../web/editor/cms";
import { WasInNotice } from "../web/editor/draft-bar";
import { MonitorProvider } from "../web/editor/monitor";
import { OneToaster } from "../web/editor/toaster";
import { EditorProvider, forgetOldPick, oldPick, storedDraft, useEditor, type EditorState } from "../web/editor/store";

useDom();
afterEach(() => localStorage.clear());

const row = (name: string, createdBy: string) => ({ name, createdBy, createdAt: "2026-01-01T00:00:00Z", slug: name, via: "studio", previewUrl: null, etag: null, pointer: null });
const LIST = [row("ana-aaaaaaaa", "u-ana"), row("ana-silva-bbbbbbbb", "u-silva"), row("sites-cccccccc", "u-silva"), row("bia-dddddddd", "u-bia"), row("ana-eeeeeeee", "")] as never as Parameters<typeof oldPick>[2];
const ME = { userId: "u-ana", prefix: "ana" };
const KEY = "sites:draft:acme/shop";
const MARK = "sites:draft-checked:acme/shop";
const check = ({ me = ME as Parameters<typeof oldPick>[3], prefix = "ana", canWrite = true } = {}) => oldPick("acme", "shop", LIST, me, prefix, canWrite)?.name ?? null;

describe("oldPick", () => {
  test("another person's draft with the person's prefix, or `sites-`, is found; it is forgotten only with the notice", () => {
    for (const name of ["ana-silva-bbbbbbbb", "sites-cccccccc"]) {
      localStorage.clear();
      localStorage.setItem(KEY, name);
      expect(check()).toBe(name);
      expect(localStorage.getItem(KEY)).toBe(name);
      expect(check()).toBe(name); // the notice was not there yet: again
      forgetOldPick("acme", "shop");
      expect(localStorage.getItem(KEY)).toBeNull();
      localStorage.setItem(KEY, name);
      expect(check()).toBeNull();
    }
    localStorage.clear();
    localStorage.setItem(KEY, "sites-cccccccc");
    expect(check({ me: { userId: "u-ana", prefix: null }, prefix: "sites" })).toBe("sites-cccccccc");
  });
  test("each other case keeps it, and the check is over", () => {
    const keeps = (name: string, o?: Parameters<typeof check>[0]) => {
      localStorage.setItem(KEY, name);
      expect(check(o)).toBeNull();
      expect(localStorage.getItem(KEY)).toBe(name);
      expect(localStorage.getItem(MARK)).toBe("1");
      localStorage.clear();
    };
    keeps("ana-aaaaaaaa"); // their own
    keeps("bia-dddddddd"); // a name that the old rule did not take: a pick
    keeps("ana-eeeeeeee"); // nobody knows who made it
  });
  test("a person who may not write now, or has edits that are not saved: the draft stays, and a later visit checks", () => {
    localStorage.setItem(KEY, "ana-silva-bbbbbbbb");
    expect(check({ canWrite: false })).toBeNull();
    localStorage.setItem("editor:unsaved:acme/shop/ana-silva-bbbbbbbb", "[]");
    expect(check()).toBeNull();
    expect(localStorage.getItem(MARK)).toBeNull();
    localStorage.removeItem("editor:unsaved:acme/shop/ana-silva-bbbbbbbb");
    expect(check()).toBe("ana-silva-bbbbbbbb");
  });
  test("a browser whose storage is full keeps the draft: it would move the person on each visit", () => {
    localStorage.setItem(KEY, "ana-silva-bbbbbbbb");
    const has = Object.getOwnPropertyDescriptor(globalThis, "localStorage")!;
    const kept = localStorage;
    const full = {
      getItem: (k: string) => kept.getItem(k),
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    Object.defineProperty(globalThis, "localStorage", { value: full, configurable: true });
    try {
      expect(check()).toBeNull();
    } finally {
      Object.defineProperty(globalThis, "localStorage", has);
    }
    expect(localStorage.getItem(KEY)).toBe("ana-silva-bbbbbbbb");
  });
  test("once: a pick after the check stays", () => {
    localStorage.setItem(KEY, "ana-aaaaaaaa");
    expect(check()).toBeNull();
    localStorage.setItem(KEY, "ana-silva-bbbbbbbb");
    expect(check()).toBeNull();
    expect(storedDraft("acme", "shop")).toBe("ana-silva-bbbbbbbb");
  });
  test("no check yet: the draft is not in the list, none is stored, or the person is not known", () => {
    expect(check()).toBeNull();
    localStorage.setItem(KEY, "ana-gone");
    expect(check()).toBeNull();
    localStorage.setItem(KEY, "ana-silva-bbbbbbbb");
    expect(check({ me: { userId: null, prefix: "ana" } })).toBeNull();
    expect(localStorage.getItem(MARK)).toBeNull();
    expect(localStorage.getItem(KEY)).toBe("ana-silva-bbbbbbbb");
  });
});

test("the person's own draft opens, a notice says whose the other was, and its button opens it again", async () => {
  localStorage.setItem(KEY, "ana-silva-bbbbbbbb");
  const client = Object.assign(Object.create(null), new FakeCms({}, null).client(), { listDrafts: async () => LIST, getDraft: async (name: string) => LIST.find((d) => d.name === name) }) as CmsClient;
  const people = async () => ({ status: 200, body: { people: { "u-silva": { name: "Ana Silva", email: null, image: null } } } });
  let ed!: EditorState;
  const Grab = () => ((ed = useEditor()), null);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const show = () =>
    act(async () =>
      root.render(
        <EditorProvider org="acme" site="shop" client={client} person="ana@example.com" userId="u-ana">
          <MonitorProvider call={people as never}>
            <Grab />
            <WasInNotice />
          </MonitorProvider>
          <OneToaster />
        </EditorProvider>,
      ),
    );
  await show();
  await tick(50);
  expect(ed.draft?.name).toBe("ana-aaaaaaaa");
  expect(localStorage.getItem(KEY)).toBe("ana-aaaaaaaa");
  expect(document.body.textContent).toContain("You were in Ana Silva's draft");
  const again = [...document.querySelectorAll("button")].find((b) => b.textContent === "Open it again")!;
  await act(async () => again.click());
  await tick(30);
  expect(ed.draft?.name).toBe("ana-silva-bbbbbbbb");
  expect(localStorage.getItem(KEY)).toBe("ana-silva-bbbbbbbb");
  // Back in their own: said once.
  await tick(400);
  await act(async () => void (await ed.selectDraft("ana-aaaaaaaa")));
  await tick(400);
  expect(ed.draft?.name).toBe("ana-aaaaaaaa");
  expect([...document.querySelectorAll("[data-sonner-toast]:not([data-removed=true])")].filter((t) => t.textContent?.includes("You were in")).length).toBe(0);
  await act(async () => root.unmount());
  host.remove();
});
