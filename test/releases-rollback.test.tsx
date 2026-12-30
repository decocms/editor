// Roll back asks before it changes the live site (web/editor/releases.tsx): a dialog, or the pill's drawer on a phone.
import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot, useDom } from "./dom";
import { buttonNamed, click, FakeCms, longMeta, tick } from "./editor-harness";
import { SECTIONS } from "../web/editor";
import type { CmsClient } from "../web/editor/cms";
import { FocusFrame, FocusProvider } from "../web/editor/focus";
import { Releases, type ReleasesPage } from "../web/editor/releases";
import { EditorProvider, useEditor } from "../web/editor/store";
import { SETTLE_MS } from "../web/editor/ui/settled";

useDom();
let root: Root | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const release = (id: string, message: string | null, publishedAt: string) => ({ id, status: "previous", meta: { previous: null, author: "ana", via: "web", message, publishedAt } });

async function show(phone: boolean) {
  const calls: string[] = [];
  const page = { live: "rel3", revisions: [release("rel3", "Winter", "2026-12-29T10:00:00Z"), release("rel2", "Boots", "2026-12-28T10:00:00Z"), release("rel1", null, "2026-12-27T10:00:00Z")], nextCursor: null } as unknown as ReleasesPage;
  const client = {
    ...new FakeCms({}, longMeta(1)).client(),
    rollback: async (id: string) => {
      calls.push(id);
      page.live = id;
      return { result: "published", revision: id };
    },
  } as unknown as CmsClient;
  const load = async () => ({ ...page });
  let editor!: ReturnType<typeof useEditor>;
  const Grab = () => ((editor = useEditor()), null);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root!.render(
      <EditorProvider org="acme" site="shop" client={client} person="ana@example.com" canWrite>
        <FocusProvider on={phone}>
          <FocusFrame sections={SECTIONS} section="releases" onSection={() => {}} site={{ title: "Acme store", org: "Acme" }}>
            <Grab />
            <Releases load={load} />
          </FocusFrame>
        </FocusProvider>
      </EditorProvider>,
    ),
  );
  for (let i = 0; i < 6; i++) await tick();
  /** Someone publishes or rolls back elsewhere, and the list is read again. */
  const goesLive = async (id: string) => {
    page.live = id;
    await act(async () => editor.releasesChanged());
    for (let i = 0; i < 4; i++) await tick();
  };
  return Object.assign(calls, { goesLive });
}
/** A finger: the press, then the click it makes. */
const tap = (el: Element) =>
  act(async () => {
    el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" }));
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
  });
const question = () => [...document.querySelectorAll<HTMLElement>("[role=alertdialog], [role=dialog]:not([inert])")].find((d) => d.textContent!.includes("Roll back the site?")) ?? null;
const answer = (name: string) => [...question()!.querySelectorAll("button")].find((b) => b.textContent === name)!;
const live = () => document.querySelector('[aria-label="Live release"]')!.textContent;

/** The button of the drawer of a release, on a phone. */
const opener = () => [...document.querySelectorAll<HTMLElement>("[data-pill] [data-front] button")].find((b) => b.textContent === "Roll back");
/** The way to the question: the button of the row, or on a phone the row and then the button of its drawer. */
const open = async (phone: boolean, title = "Boots") => {
  if (!phone) return void (await click(buttonNamed(`Roll back to ${title}`)));
  await click([...document.querySelectorAll("section button")].find((b) => !b.closest("[data-pill]") && b.textContent!.startsWith(title))!);
  await tick();
  await click(opener()!);
};

for (const phone of [false, true])
  describe(phone ? "on a phone" : "on a desktop", () => {
    test("the button only asks, and says which release comes back", async () => {
      const calls = await show(phone);
      await open(phone);
      await tick();
      expect(question()!.textContent).toContain("“Boots”");
      expect(calls).toEqual([]);
      expect(live()).toContain("Winter");
    });
    test("Cancel and Escape change nothing, and give the focus back", async () => {
      const calls = await show(phone);
      if (!phone) buttonNamed("Roll back to Boots")!.focus();
      await open(phone);
      await tick();
      await click(answer("Cancel"));
      await tick();
      await tick(20);
      expect(question()).toBeNull();
      // On a phone "no" goes back to the release, which is still open.
      if (phone) {
        opener()!.focus();
        await click(opener()!);
      } else await open(phone);
      await tick();
      await act(async () => void question()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
      await tick();
      await tick(20);
      expect(question()).toBeNull();
      expect(document.activeElement === (phone ? opener() : buttonNamed("Roll back to Boots"))).toBe(true);
      expect(calls).toEqual([]);
    });
    test("the answer rolls back once, and the release is live", async () => {
      const calls = await show(phone);
      await open(phone);
      await tick();
      await tick(SETTLE_MS);
      const yes = answer("Roll back");
      await tap(yes);
      await tap(yes);
      for (let i = 0; i < 4; i++) await tick();
      expect(calls).toEqual(["rel2"]);
      expect(question()).toBeNull();
      expect(live()).toContain("Boots");
    });
    test("a double tap on the button of the row does not answer; the question stays", async () => {
      const calls = await show(phone);
      await open(phone);
      await tick();
      const yes = answer("Roll back");
      await tap(yes);
      await click(yes);
      // Pressed too early, and let go after the wait.
      await act(async () => void yes.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
      await tick(SETTLE_MS);
      await act(async () => void yes.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })));
      expect(calls).toEqual([]);
      expect(question()).not.toBeNull();
      await tap(yes);
      expect(calls).toEqual(["rel2"]);
    });
    test("a key answers, after the wait", async () => {
      const calls = await show(phone);
      await open(phone);
      await tick(SETTLE_MS + 20);
      await click(answer("Roll back"));
      expect(calls).toEqual(["rel2"]);
    });
    test("a release that goes live meanwhile closes the question for good", async () => {
      const calls = await show(phone);
      await open(phone);
      await tick();
      await calls.goesLive("rel2");
      expect(question()).toBeNull();
      await calls.goesLive("rel3");
      expect(question()).toBeNull();
      expect(calls).toEqual([]);
    });
    test("a screen reader gets the text with the release", async () => {
      await show(phone);
      await open(phone);
      await tick();
      expect(document.getElementById(question()!.getAttribute("aria-describedby")!)!.textContent).toContain("“Boots”");
    });
    test("a release with no message is named by its id", async () => {
      await show(phone);
      await open(phone, "No message");
      await tick();
      expect(question()!.textContent).toContain("“rel1”");
    });
  });

describe("the list of a phone", () => {
  test("a row does not roll back: it opens the release, and closing gives the focus back", async () => {
    const calls = await show(true);
    expect(document.querySelectorAll('[aria-label^="Roll back to"]').length).toBe(0);
    const row = [...document.querySelectorAll<HTMLElement>("section button")].find((b) => b.textContent!.startsWith("Boots"))!;
    row.focus();
    await click(row);
    await tick();
    const drawer = document.querySelector("[data-pill] [data-front]")!;
    expect(drawer.getAttribute("aria-label")).toBe("Boots");
    expect(drawer.textContent).toContain("rel2");
    expect(drawer.textContent).toContain("Winter");
    await click([...drawer.querySelectorAll("button")].find((b) => b.textContent === "Close")!);
    await tick(20);
    expect(document.activeElement === row).toBe(true);
    expect(calls).toEqual([]);
  });
  test("a release that goes live elsewhere closes its drawer", async () => {
    const calls = await show(true);
    await click([...document.querySelectorAll("section button")].find((b) => b.textContent!.startsWith("Boots"))!);
    await tick();
    await calls.goesLive("rel2");
    expect(document.querySelector("[data-pill] [data-front]")).toBeNull();
    await calls.goesLive("rel3");
    expect(document.querySelector("[data-pill] [data-front]")).toBeNull();
  });
});
