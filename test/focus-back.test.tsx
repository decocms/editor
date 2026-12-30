// A drawer or a question gives the focus back to the button that opened it (web/editor/ui/opener.ts), also in Safari, where
// a tapped button never has the focus.
import { afterEach, describe, expect, test } from "bun:test";
import { act, useEffect, useState } from "react";
import type { Root } from "react-dom/client";
import { createRoot, useDom } from "./dom";
import { buttonNamed, tick } from "./editor-harness";
import { BigButton, Pick, PillFrame, PillOver } from "../web/editor/pill";
import { PILL_START } from "../web/editor/pill-nav";
import { Ask } from "../web/editor/ui/ask";
import { SETTLE_MS } from "../web/editor/ui/settled";

useDom();
let root: Root | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

function Screen() {
  const [open, setOpen] = useState(false);
  const [asks, setAsks] = useState(false);
  const [gone, setGone] = useState(false);
  const [text, setText] = useState(false);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    const on = () => setOpen(true);
    document.addEventListener("open", on);
    return () => document.removeEventListener("open", on);
  }, []);
  const [order, setOrder] = useState<"a" | "b">("a");
  return (
    <>
      <h1 tabIndex={-1}>Title</h1>
      {!gone && (
        <button type="button" onClick={() => setOpen(true)}>
          Row
        </button>
      )}
      <button type="button" onClick={() => setAsks(true)}>
        Ask here
      </button>
      <button type="button" onClick={() => setTimeout(() => setOpen(true), 1_100)}>
        Late
      </button>
      <input aria-label="Field" />
      <button type="button" onClick={() => setText(true)}>
        Save
      </button>
      <Ask question={text ? { title: "Changed", text: "By someone.", action: "Save mine", backTo: document.querySelector<HTMLElement>("[aria-label=Field]") } : null} onClose={() => setText(false)} onYes={() => setSaved(true)} />
      {saved && <p>Saved</p>}
      <Pick label="Order" value={order} options={[{ value: "a", text: "First" }, { value: "b", text: "Second" }]} onChange={setOrder} />
      <PillOver open={open} onClose={() => setOpen(false)} title="Drawer">
        <BigButton onClick={() => setAsks(true)}>Delete</BigButton>
      </PillOver>
      <Ask question={asks ? { title: "Delete?", text: "For good.", action: "Yes" } : null} onClose={() => setAsks(false)} onYes={() => (setOpen(false), setGone(true))} />
    </>
  );
}
/** "New" is in the bar, and opens a drawer of the screen. */
const bar = (
  <>
    <button type="button" data-rest="left">
      Menu
    </button>
    <button type="button" onClick={() => buttonNamed("Row")!.dispatchEvent(new CustomEvent("open", { bubbles: true }))}>
      New
    </button>
  </>
);
async function show(on: boolean) {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root!.render(
      <PillFrame on={on} nav={PILL_START} send={() => {}} locked={false} over={false} chip={null} panels={null} bar={bar}>
        <Screen />
      </PillFrame>,
    ),
  );
  await tick();
}
/** A tap in Safari: the click comes, and the focus stays where it was, or goes to the drawer around the button. */
const tap = (el: HTMLElement) =>
  act(async () => {
    (el.closest<HTMLElement>("[data-front]") ?? (document.activeElement as HTMLElement | null))?.[el.closest("[data-front]") ? "focus" : "blur"]();
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
  });
const front = (name: string) => [...document.querySelectorAll<HTMLElement>("[data-front] button, [role=alertdialog] button")].find((b) => b.textContent === name)!;
const focused = () => document.activeElement?.textContent;

describe("with taps that give no focus", () => {
  test("a drawer gives it back to its row, and a question to the button in the drawer", async () => {
    await show(true);
    await tap(buttonNamed("Row")!);
    await tick();
    await tap(front("Delete"));
    await tick();
    await tap(front("Cancel"));
    await tick(30);
    expect(focused()).toBe("Delete");
    await tap(front("Close"));
    await tick(30);
    expect(focused()).toBe("Row");
  });
  test("a row that was deleted: the title of the screen takes it", async () => {
    await show(true);
    await tap(buttonNamed("Row")!);
    await tick();
    await tap(front("Delete"));
    await tick(SETTLE_MS + 20);
    await act(async () => front("Yes").click());
    await tick(80);
    expect(buttonNamed("Row")).toBeNull();
    expect(focused()).toBe("Title");
  });
  for (const phone of [true, false])
    test(`a question on the screen, ${phone ? "phone" : "desktop"}`, async () => {
      await show(phone);
      await tap(buttonNamed("Ask here")!);
      await tick();
      await tap(front("Cancel"));
      await tick(30);
      expect(focused()).toBe("Ask here");
    });
  for (const phone of [true, false])
    test(`a question over a form: the field takes it after a no, not after a yes, ${phone ? "phone" : "desktop"}`, async () => {
      await show(phone);
      const field = document.querySelector("[aria-label=Field]");
      const given: Array<string | null> = [];
      field!.addEventListener("focus", () => given.push("field"));
      for (const [answer, times] of [["Cancel", 1], ["Save mine", 1]] as const) {
        await tap(buttonNamed("Save")!);
        await tick(SETTLE_MS + 20);
        await act(async () => front(answer).click());
        await tick(80);
        expect([answer, given.length, document.body.textContent!.includes("Saved")]).toEqual([answer, times, answer === "Save mine"]);
        (document.activeElement as HTMLElement).blur();
      }
    });
  test("a drawer that closes gives it straight to its row, not to the bar first", async () => {
    await show(true);
    await tap(buttonNamed("Row")!);
    await tick();
    const seen: string[] = [];
    const note = (e: Event) => seen.push((e.target as Element).textContent!);
    document.addEventListener("focusin", note);
    await tap(front("Close"));
    await tick(90);
    document.removeEventListener("focusin", note);
    expect(seen.filter((t) => t === "Menu" || t === "Row")).toEqual(["Row"]);
  });
  test("a drawer that a button of the bar opened gives it back to that button", async () => {
    await show(true);
    await tap(buttonNamed("New")!);
    await tick();
    await tap(front("Close"));
    await tick(90);
    expect(focused()).toBe("New");
  });
  test("a choice asked in the drawer", async () => {
    await show(true);
    await tap(document.querySelector<HTMLElement>('[aria-label^="Order"]')!);
    await tick();
    await tap(front("Second"));
    await tick(30);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Order: Second");
  });
});

test("a drawer that opens by itself gives the focus back to what had it, not to an old press", async () => {
  await show(true);
  await tap(buttonNamed("Late")!);
  buttonNamed("Row")!.focus();
  await tick(1_200);
  await tap(front("Close"));
  await tick(30);
  expect(focused()).toBe("Row");
});
