// Roll back asks before it changes the live site (web/editor/releases.tsx): a dialog, or the pill's drawer on a phone.
// On a desktop the releases are a table whose rows open in place.
import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot, skip, stopClock, useDom } from "./dom";
import { buttonNamed, click, FakeCms, longMeta, tick } from "./editor-harness";
import { SECTIONS } from "../web/editor";
import type { CmsClient } from "../web/editor/cms";
import { FocusFrame, FocusProvider } from "../web/editor/focus";
import { MonitorProvider } from "../web/editor/monitor";
import { noteLines, Releases, type ReleasesPage } from "../web/editor/releases";
import { EditorProvider, useEditor } from "../web/editor/store";
import { SETTLE_MS } from "../web/editor/ui/settled";

useDom();
let root: Root | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const release = (id: string, message: string | null, publishedAt: string, extra: Record<string, unknown> = {}) => ({ id, status: "previous", meta: { previous: null, author: "ana", via: "web", message, publishedAt, ...extra } });
/** Studio's members: who "ana" is. */
const people = async () => ({ status: 200, body: { people: { ana: { name: "Ana Souza", email: "ana@example.com", image: null } } } });

/** A second tap must come in the wait of the page, also on a slow machine: only `skip` moves the clock. */
async function show(phone: boolean, over: Partial<ReleasesPage> = {}, canRollback?: boolean, releaseChanges?: (id: string) => Promise<unknown>) {
  const reads: Array<string | null> = [];
  stopClock();
  const calls: string[] = [];
  const page = { live: "rel3", revisions: [release("rel3", "Winter", "2026-12-29T10:00:00Z"), release("rel2", "Boots", "2026-12-28T10:00:00Z"), release("rel1", null, "2026-12-27T10:00:00Z")], nextCursor: null, ...over } as unknown as ReleasesPage;
  const client = {
    ...new FakeCms({}, longMeta(1)).client(),
    rollback: async (id: string) => {
      calls.push(id);
      page.live = id;
      return { result: "published", revision: id };
    },
    ...(releaseChanges ? { releaseChanges } : {}),
  } as unknown as CmsClient;
  const load = async (cursor: string | null) => (reads.push(cursor), { ...page });
  let editor!: ReturnType<typeof useEditor>;
  const Grab = () => ((editor = useEditor()), null);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root!.render(
      <EditorProvider org="acme" site="shop" client={client} person="ana@example.com" userId="ana" canWrite>
        <FocusProvider on={phone}>
          <FocusFrame sections={SECTIONS} section="releases" onSection={() => {}} site={{ title: "Acme store", org: "Acme" }}>
            <Grab />
            <MonitorProvider call={people as never}>
              <Releases load={load} canRollback={canRollback} />
            </MonitorProvider>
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
  return Object.assign(calls, { goesLive, reads });
}
/** A finger: the press, then the click it makes. */
const tap = (el: Element, clientY = 0) =>
  act(async () => {
    el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch", clientY }));
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1, clientY }));
  });
const question = () => [...document.querySelectorAll<HTMLElement>("[role=alertdialog], [role=dialog]:not([inert])")].find((d) => d.textContent!.includes("Roll back the site?")) ?? null;
const answer = (name: string) => [...question()!.querySelectorAll("button")].find((b) => b.textContent === name)!;
/** The live release: the phone's card, or the table's row that has the Live badge. */
const live = () => document.querySelector('[aria-label="Live release"], li[data-live]')!.textContent;

/** The button of the drawer of a release, on a phone. */
const opener = () => [...document.querySelectorAll<HTMLElement>("[data-pill] [data-front] button")].find((b) => b.textContent === "Roll back");
/** The way to the question: the button of the row, or on a phone the row and then the button of its drawer. */
const open = async (phone: boolean, title = "Boots") => {
  if (!phone) return void (await click(buttonNamed(`Roll back to ${title}`)));
  await click([...document.querySelectorAll("section button")].find((b) => !b.closest("[data-pill]") && b.textContent!.startsWith(title))!);
  await skip(SETTLE_MS + 20);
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
        await skip(SETTLE_MS + 20);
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
      await skip(SETTLE_MS + 20);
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
      await skip(SETTLE_MS + 20);
      await act(async () => void yes.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })));
      expect(calls).toEqual([]);
      expect(question()).not.toBeNull();
      await tap(yes);
      expect(calls).toEqual(["rel2"]);
    });
    test("a key answers, after the wait", async () => {
      const calls = await show(phone);
      await open(phone);
      await skip(SETTLE_MS + 20);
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
  const rowOf = (t: string) => [...document.querySelectorAll<HTMLElement>("section button")].find((b) => b.textContent!.startsWith(t))!;
  const drawer = () => document.querySelector("[data-pill] [data-front]");
  test("a double tap on the last yes opens no release that is behind it", async () => {
    const calls = await show(true);
    await open(true);
    await skip(SETTLE_MS + 20);
    await tap(answer("Roll back"));
    for (let i = 0; i < 4; i++) await tick();
    expect(calls).toEqual(["rel2"]);
    await tap(rowOf("Winter"));
    await tick();
    expect(drawer()).toBeNull();
    // A tap that starts after the wait counts.
    await skip(SETTLE_MS + 20);
    await tap(rowOf("Winter"));
    await tick();
    expect(drawer()!.getAttribute("aria-label")).toBe("Winter");
  });
  test("a tap in another place counts at once", async () => {
    await show(true);
    await open(true);
    await skip(SETTLE_MS + 20);
    await tap(answer("Roll back"), 700);
    for (let i = 0; i < 4; i++) await tick();
    await tap(rowOf("Winter"), 690);
    await tick();
    expect(drawer()).toBeNull();
    await tap(rowOf("Winter"), 300);
    await tick();
    expect(drawer()!.getAttribute("aria-label")).toBe("Winter");
  });
  test("a double tap on Cancel does not ask again", async () => {
    await show(true);
    await open(true);
    await tick();
    await tap(answer("Cancel"));
    await tick();
    await tap(opener()!);
    await tick();
    expect(question()).toBeNull();
  });
  test("a live release that is not in the loaded list is a card with its identifier", async () => {
    await show(true, { live: "rel0-long-identifier" });
    expect(live()).toContain("rel0-long-");
    await click(rowOf("Boots"));
    await tick();
    expect(drawer()!.textContent).toContain("rel0-long-");
  });
  test("without the right, or for an unreadable release, a line says why there is no button", async () => {
    await show(true, {}, false);
    await click(rowOf("Boots"));
    await tick();
    expect(opener()).toBeUndefined();
    expect(drawer()!.textContent).toContain("You do not have permission to roll back");
    await act(async () => root?.unmount());
    document.body.innerHTML = "";
    await show(true, { revisions: [release("rel3", "Winter", "2026-12-29T10:00:00Z"), { id: "relx", status: "unreadable", meta: null }] as never });
    await click(rowOf("Unreadable"));
    await tick();
    expect(opener()).toBeUndefined();
    expect(drawer()!.textContent).toContain("cannot be read");
  });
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

describe("the table of a desktop", () => {
  const rows = () => [...document.querySelectorAll<HTMLElement>("li[data-release]")];
  const rowOf = (id: string) => document.querySelector<HTMLElement>(`li[data-release="${id}"]`)!;
  const opener = (id: string) => rowOf(id).querySelector<HTMLButtonElement>("button[aria-expanded]")!;
  const details = (id: string) => rowOf(id).querySelector("[data-release-details]");

  test("one row per release from list_releases, newest first, under the columns Release, Who and when, Status", async () => {
    await show(false);
    expect(document.body.textContent).toContain("Release");
    expect(document.body.textContent).toContain("Who and when");
    expect(document.body.textContent).toContain("Status");
    expect(rows().map((r) => r.dataset.release)).toEqual(["rel3", "rel2", "rel1"]);
    expect(opener("rel3").textContent).toBe("Winter");
    expect(opener("rel1").textContent).toBe("No message");
    // Who published it, by the member's name, and when.
    expect(rowOf("rel2").textContent).toContain("Ana Souza");
    // No timeline: no day headings.
    expect(document.querySelector("section h2")).toBeNull();
  });

  test("the live release is marked: a Live badge on its row only, and no Roll back there", async () => {
    await show(false);
    expect(rows().filter((r) => r.dataset.live !== undefined).map((r) => r.dataset.release)).toEqual(["rel3"]);
    expect(rowOf("rel3").textContent).toContain("Live");
    expect(rowOf("rel2").textContent).not.toContain("Live");
    expect(buttonNamed("Roll back to Winter")).toBeFalsy();
    expect(buttonNamed("Roll back to Boots")).toBeTruthy();
  });

  test("a live release further back than the loaded list is named by its identifier", async () => {
    await show(false, { live: "rel0-long-identifier" });
    expect(rows().some((r) => r.dataset.live !== undefined)).toBe(false);
    expect(document.querySelector('[aria-label="Live release"]')!.textContent).toContain("rel0-long-");
  });

  test("a row opens in place to its note and who published it, and closes again; it does not roll back", async () => {
    const calls = await show(false, { revisions: [release("rel3", "Winter", "2026-12-29T10:00:00Z"), release("rel2", "Boots\n- Home banner\n- Footer links", "2026-12-28T10:00:00Z")] as never });
    expect(details("rel2")).toBeNull();
    await click(opener("rel2"));
    expect(opener("rel2").getAttribute("aria-expanded")).toBe("true");
    const d = details("rel2")!;
    expect(d.textContent).toContain("Note");
    expect([...d.querySelectorAll("ul li")].map((l) => l.textContent)).toEqual(["Home banner", "Footer links"]);
    expect(d.textContent).toContain("Published by");
    expect(d.textContent).toContain("Ana Souza");
    expect(d.textContent).toContain("via web");
    // The title is the first line only.
    expect(opener("rel2").textContent).toBe("Boots");
    await click(opener("rel3"));
    expect(details("rel3")!.textContent).toContain("No note beyond the title.");
    expect(details("rel2")).toBeNull();
    await click(opener("rel3"));
    expect(details("rel3")).toBeNull();
    expect(calls).toEqual([]);
    expect(question()).toBeNull();
  });

  test("a release made from another says so, and opens that one", async () => {
    await show(false, { revisions: [release("rel3", "Winter", "2026-12-29T10:00:00Z", { reapplyOf: "rel1" }), release("rel2", "Boots", "2026-12-28T10:00:00Z"), release("rel1", "Autumn", "2026-12-27T10:00:00Z")] as never });
    expect(rowOf("rel3").querySelector("[data-release-summary]")!.textContent).toBe("Same content as Autumn");
    await click(opener("rel3"));
    const link = [...details("rel3")!.querySelectorAll("button")].find((b) => b.textContent!.startsWith("Same content as"))!;
    await click(link);
    expect(details("rel1")).not.toBeNull();
  });

  test("each row says what its release changed, and the open row lists it; until then, or when it can't be read, the note's first line", async () => {
    const asked: string[] = [];
    // Every row is on screen.
    const IO = globalThis.IntersectionObserver;
    globalThis.IntersectionObserver = class {
      constructor(private readonly cb: IntersectionObserverCallback) {}
      observe(el: Element) {
        queueMicrotask(() => this.cb([{ isIntersecting: true, target: el } as never], this as never));
      }
      disconnect() {}
    } as never;
    try {
      const changes = [
        { name: "pages-home", status: "edited", kind: "page", path: "/", title: "Home", sections: { changed: ["site/sections/HeroBanner.tsx"], added: [], removed: [], moved: false }, fields: ["seo"] },
        { name: "Footer", status: "edited", kind: "block" },
      ];
      const revisions = [release("rel3", "Winter\n- Hero for winter", "2026-12-29T10:00:00Z", { previous: "rel2" }), release("rel2", "Boots\n- Boots banner\n- Footer", "2026-12-28T10:00:00Z")];
      await show(false, { revisions } as never, undefined, async (id) => {
        asked.push(id);
        if (id === "rel2") throw new Error("older server");
        return { revision: id, previous: "rel2", reapplyOf: null, more: 0, changes };
      });
      for (let i = 0; i < 4; i++) await tick();
      expect(asked.sort()).toEqual(["rel2", "rel3"]);
      expect(rowOf("rel3").querySelector("[data-release-summary]")!.textContent).toBe("Home: Hero Banner and SEO · Footer");
      expect(rowOf("rel2").querySelector("[data-release-summary]")!.textContent).toBe("Boots banner +1");
      await click(opener("rel3"));
      const list = details("rel3")!.querySelector("[data-release-changes]")!;
      expect(list.textContent).toContain("What changed");
      expect([...list.querySelectorAll("li")].map((l) => l.textContent)).toEqual(["HomeChanged: Hero BannerSEO", "Footer"]);
      // The note stays, under it.
      expect(details("rel3")!.textContent).toContain("Hero for winter");
    } finally {
      globalThis.IntersectionObserver = IO;
    }
  });

  test("Roll back on a row asks first and calls the same rollback, with the release's id", async () => {
    const calls = await show(false);
    await click(buttonNamed("Roll back to Boots"));
    await tick();
    expect(question()!.textContent).toContain("Roll back the site?");
    expect(calls).toEqual([]);
    // Pressing Roll back does not open the row.
    expect(details("rel2")).toBeNull();
    await skip(SETTLE_MS + 20);
    await click(answer("Roll back"));
    for (let i = 0; i < 4; i++) await tick();
    expect(calls).toEqual(["rel2"]);
    expect(rowOf("rel2").dataset.live).toBe("true");
  });

  test("without the right to roll back, no row has the button, and an open row says why", async () => {
    await show(false, {}, false);
    expect(document.querySelectorAll('[aria-label^="Roll back to"]').length).toBe(0);
    await click(opener("rel2"));
    expect(details("rel2")!.textContent).toContain("You do not have permission to roll back");
  });

  test("an unreadable release is a plain row: no opening, no Roll back", async () => {
    await show(false, { revisions: [release("rel3", "Winter", "2026-12-29T10:00:00Z"), { id: "relx", status: "unreadable", meta: null }] as never });
    expect(rowOf("relx").textContent).toContain("Unreadable release");
    expect(rowOf("relx").querySelector("button")).toBeNull();
  });

  test("Load more reads the next page", async () => {
    const calls = await show(false, { nextCursor: "c2" });
    await click(buttonNamed("Load more"));
    expect(calls.reads).toEqual([null, "c2"]);
  });
});

test("a note is the message's lines after its title, without list marks", () => {
  expect(noteLines("Title\n- one\n\n * two\n• three")).toEqual(["one", "two", "three"]);
  expect(noteLines("Title")).toEqual([]);
  expect(noteLines(null)).toEqual([]);
});
