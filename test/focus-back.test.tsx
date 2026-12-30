// A drawer or a question gives the focus back to the button that opened it (web/editor/ui/opener.ts), also in Safari, where
// a tapped button never has the focus.
import { afterEach, describe, expect, test } from "bun:test";
import { act, useState } from "react";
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
      <Pick label="Order" value={order} options={[{ value: "a", text: "First" }, { value: "b", text: "Second" }]} onChange={setOrder} />
      <PillOver open={open} onClose={() => setOpen(false)} title="Drawer">
        <BigButton onClick={() => setAsks(true)}>Delete</BigButton>
      </PillOver>
      <Ask question={asks ? { title: "Delete?", text: "For good.", action: "Yes" } : null} onClose={() => setAsks(false)} onYes={() => (setOpen(false), setGone(true))} />
    </>
  );
}
async function show(on: boolean) {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root!.render(
      <PillFrame on={on} nav={PILL_START} send={() => {}} locked={false} over={false} chip={null} panels={null} bar={<p>bar</p>}>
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
