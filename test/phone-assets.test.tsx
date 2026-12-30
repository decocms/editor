// Assets on a phone (web/editor/assets-gallery.tsx): a file opens in the drawer of the bar, with its actions; the delete
// asks first, and a replace is compared before it goes live.
import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot, useDom } from "./dom";
import { buttonNamed, click, FakeCms, longMeta, tick } from "./editor-harness";
import { SECTIONS } from "../web/editor";
import type { Asset, AssetPage, AssetsApi } from "../web/editor/assets";
import { AssetsGallery } from "../web/editor/assets-gallery";
import { FocusFrame, FocusProvider } from "../web/editor/focus";
import { EditorProvider } from "../web/editor/store";
import { SETTLE_MS } from "../web/editor/ui/settled";

useDom();
let root: Root | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const LONG = "winter-catalog-with-every-jacket-and-every-boot-of-the-store-final-version.pdf";
const asset = (key: string, more: Partial<Asset> = {}): Asset => ({ key, size: 2048, lastModified: "2026-12-26T12:00:00Z", publicUrl: `https://assets.example.com/${key}`, ...more });
async function show({ phone = true, items = [asset("boot.png"), asset(LONG), asset("vtex.png", { source: "vtex" })], fail = false, removeMs = () => 30, canWrite = true, page }: { phone?: boolean; canWrite?: boolean; items?: Asset[]; fail?: boolean; removeMs?: (key: string) => number; page?: () => Promise<AssetPage> } = {}) {
  const calls: string[] = [];
  let left = items;
  const api: AssetsApi = {
    maxBytes: 1e6,
    list: page ?? (async () => ({ storage: { id: "s", name: "shop", publicUrlBase: null }, items: left, next: null })),
    upload: async (file, replace) => (calls.push(`upload ${file.name} over ${replace}`), { key: replace ?? file.name, publicUrl: "https://assets.example.com/x" }),
    remove: async (key) => {
      calls.push(`remove ${key}`);
      await new Promise((r) => setTimeout(r, removeMs(key)));
      if (fail) throw new Error("no answer");
      left = left.filter((i) => i.key !== key);
    },
  };
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root!.render(
      <EditorProvider org="acme" site="shop" client={new FakeCms({}, longMeta(1)).client()} person="ana@example.com" userId="ana" canWrite={canWrite}>
        <FocusProvider on={phone}>
          <FocusFrame sections={SECTIONS} section="assets" onSection={() => {}} site={{ title: "Acme store", org: "Acme" }}>
            <AssetsGallery api={api} canUpload={canWrite} />
          </FocusFrame>
        </FocusProvider>
      </EditorProvider>,
    ),
  );
  for (let i = 0; i < 6; i++) await tick();
  return calls;
}
const front = () => document.querySelector<HTMLElement>("[data-pill] [data-front]");
const inFront = (name: string) => [...front()!.querySelectorAll<HTMLButtonElement>("button,a")].find((b) => (b.getAttribute("aria-label") ?? b.textContent) === name);
const open = async (name: string) => {
  await click(buttonNamed(`Show details for ${name}`));
  await tick(SETTLE_MS + 20);
};

describe("a file on a phone", () => {
  test("its name is under the picture; it opens in the drawer with its four actions and its facts", async () => {
    await show();
    expect(buttonNamed("Show details for boot.png")!.textContent).toBe("boot.png");
    await open("boot.png");
    expect(document.querySelector("aside")).toBeNull();
    expect(front()!.getAttribute("aria-label")).toBe("boot.png");
    for (const name of ["Copy URL", "Open", "Replace", "Delete"]) expect(inFront(name)).toBeDefined();
    expect((inFront("Open") as unknown as HTMLAnchorElement).href).toBe("https://assets.example.com/boot.png");
    expect(front()!.querySelector("dl")!.textContent).toContain("2.0 KB");
  });
  test("Close gives the focus back to the file", async () => {
    await show();
    await open("boot.png");
    await click(inFront("Close"));
    await tick(20);
    expect(front()).toBeNull();
    expect(document.activeElement).toBe(buttonNamed("Show details for boot.png"));
  });
  test("a long name is whole in the drawer, in its address", async () => {
    await show();
    await open(LONG);
    expect([...front()!.querySelectorAll("p")].some((p) => p.textContent === `https://assets.example.com/${LONG}`)).toBe(true);
  });
  test("a file of the VTEX store has no Replace and no Delete, and says why", async () => {
    await show();
    await open("vtex.png");
    expect([inFront("Replace"), inFront("Delete")]).toEqual([undefined, undefined]);
    expect(front()!.textContent).toContain("VTEX");
  });
  test("a wide screen keeps its panel at the side", async () => {
    await show({ phone: false });
    await open("boot.png");
    expect(document.querySelector("aside")!.textContent).toContain("boot.png");
    expect(document.querySelector("[data-pill]")).toBeNull();
  });
});

describe("delete on a phone", () => {
  test("asks with the name of the file; a no goes back to the file", async () => {
    const calls = await show();
    await open("boot.png");
    await click(inFront("Delete"));
    await tick();
    expect(front()!.textContent).toContain("Delete boot.png?");
    await click(inFront("Cancel"));
    await tick(20);
    expect(front()!.getAttribute("aria-label")).toBe("boot.png");
    expect(calls).toEqual([]);
  });
  test("a yes deletes once: the drawer says so and closes when the file is gone", async () => {
    const calls = await show({ removeMs: () => 400 });
    await open("boot.png");
    await click(inFront("Delete"));
    await tick(SETTLE_MS + 20);
    const yes = inFront("Delete")!;
    await click(yes);
    await click(yes);
    expect(front()!.textContent).toContain("Deleting…");
    expect(inFront("Delete")!.disabled).toBe(true);
    await tick(450);
    for (let i = 0; i < 4; i++) await tick();
    expect(calls).toEqual(["remove boot.png"]);
    expect(front()).toBeNull();
    expect(buttonNamed("Show details for boot.png")).toBeNull();
  });
  test("when it fails the file stays, open, and can be tried again", async () => {
    await show({ fail: true });
    await open("boot.png");
    await click(inFront("Delete"));
    await tick(SETTLE_MS + 20);
    await click(inFront("Delete"));
    await tick(60);
    expect(front()!.getAttribute("aria-label")).toBe("boot.png");
    expect(inFront("Delete")!.disabled).toBe(false);
  });
});

describe("two deletes at a time", () => {
  const two = [asset("a.png"), asset("b.png")];
  const remove = async (name: string) => {
    await open(name);
    await click(inFront("Delete"));
    await tick(SETTLE_MS + 20);
  };
  test("the end of one leaves the other as it is: busy, open, and with the focus", async () => {
    const calls = await show({ items: two, removeMs: (key) => (key === "a.png" ? 1500 : 4000) });
    await remove("a.png");
    await click(inFront("Delete"));
    await click(inFront("Close"));
    await remove("b.png");
    await click(inFront("Delete"));
    await tick(900);
    expect(buttonNamed("Show details for a.png")).toBeNull();
    expect(front()!.getAttribute("aria-label")).toBe("b.png");
    expect(front()!.textContent).toContain("Deleting…");
    expect([inFront("Delete")!.disabled, inFront("Replace")!.disabled]).toEqual([true, true]);
    expect(front()!.contains(document.activeElement)).toBe(true);
    expect(calls).toEqual(["remove a.png", "remove b.png"]);
  });
  test("the end of one does not answer the question about the other", async () => {
    await show({ items: two, removeMs: () => 1500 });
    await remove("a.png");
    await click(inFront("Delete"));
    await click(inFront("Close"));
    await remove("b.png");
    await tick(500);
    expect(buttonNamed("Show details for a.png")).toBeNull();
    expect(front()!.textContent).toContain("Delete b.png?");
    expect(front()!.contains(document.activeElement)).toBe(true);
  });
});

test("the question says which of two files with one name goes", async () => {
  const uuid = (n: number) => `0f1e2d3c-4b5a-4978-8695-a4b3c2d1e0f${n}`;
  await show({ items: [asset(`${uuid(1)}-hero.png`), asset(`${uuid(2)}-hero.png`)] });
  await click(document.querySelectorAll('[aria-label="Show details for hero.png"]')[1]!);
  await tick(SETTLE_MS + 20);
  await click(inFront("Delete"));
  await tick();
  expect(front()!.textContent).toContain("Delete hero.png?");
  expect(front()!.textContent).toContain(`${uuid(2)}-hero.png · Dec 26, 2026`);
});
test("the second tap of a double tap does not open or delete the file", async () => {
  await show();
  await click(buttonNamed("Show details for boot.png"));
  await tick();
  const link = inFront("Open")!;
  const e = new MouseEvent("click", { bubbles: true, cancelable: true });
  await act(async () => void link.dispatchEvent(e));
  await click(inFront("Delete"));
  await tick();
  expect([e.defaultPrevented, front()!.getAttribute("aria-label")]).toEqual([true, "boot.png"]);
});
test("a picture that does not load is a short text, not an empty box", async () => {
  await show();
  await open("boot.png");
  await act(async () => void front()!.querySelector("img")!.dispatchEvent(new Event("error")));
  expect(front()!.querySelector("img")).toBeNull();
  expect(front()!.textContent).toContain("This file can't be shown here.");
});

describe("replace on a phone", () => {
  const choose = async (name: string) => {
    const input = front()!.querySelector<HTMLInputElement>("input[type=file]")!;
    Object.defineProperty(input, "files", { configurable: true, value: [new File(["x"], name)] });
    await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
  };
  test("says that the live site changes, waits for a file and for the button, then goes back to the file", async () => {
    const calls = await show();
    await open("boot.png");
    await click(inFront("Replace"));
    await tick();
    expect(front()!.textContent).toContain("live site");
    expect(inFront("Replace")!.disabled).toBe(true);
    await choose("new.png");
    expect(calls).toEqual([]);
    await click(inFront("Replace"));
    await tick(20);
    expect(calls).toEqual(["upload new.png over boot.png"]);
    expect(front()!.getAttribute("aria-label")).toBe("boot.png");
  });
  test("a file of another format cannot replace it", async () => {
    await show();
    await open("boot.png");
    await click(inFront("Replace"));
    await tick();
    await choose("new.gif");
    expect(front()!.querySelector("[role=status]")!.textContent).toContain("PNG");
    expect(inFront("Replace")!.disabled).toBe(true);
  });
});

test("with no file yet, a phone points to Upload and says nothing of dropping", async () => {
  await show({ items: [] });
  expect(document.body.textContent).toContain("Tap Upload to add the first one.");
});

describe("the bar", () => {
  const upload = () => [...document.querySelectorAll<HTMLButtonElement>("[data-pill] button")].find((b) => b.textContent === "Upload");
  test("Upload waits for the files, and for the retry when they do not come", async () => {
    await show({ page: () => new Promise(() => {}) });
    expect(upload()!.disabled).toBe(true);
    await act(async () => root!.unmount());
    await show({ page: async () => Promise.reject(new Error("no")) });
    expect(upload()!.disabled).toBe(true);
    expect(buttonNamed("Retry")).not.toBeNull();
  });
  test("who may only read has no Upload, no Replace and no Delete", async () => {
    await show({ canWrite: false });
    expect(upload()).toBeUndefined();
    await open("boot.png");
    expect([inFront("Copy URL"), inFront("Open")].map(Boolean)).toEqual([true, true]);
    expect([inFront("Replace"), inFront("Delete")]).toEqual([undefined, undefined]);
  });
});
test("the details of a file on a wide screen change nothing for who may only read", async () => {
  await show({ phone: false, canWrite: false });
  await click(buttonNamed("Show details for boot.png"));
  const has = (name: string) => [...document.querySelectorAll("aside button, aside a")].some((b) => b.textContent!.trim() === name);
  expect(["Open", "Replace", "Delete"].map(has)).toEqual([true, false, false]);
});
