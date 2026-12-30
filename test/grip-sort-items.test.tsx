// The items of a list in a form: a grip on a phone, dnd-kit on desktop (web/studio/lib/grip-sort.tsx).
import { createRoot, useDom } from "./dom";
import { afterEach, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, useState } from "react";
import type { Root } from "react-dom/client";
import { FormHostProvider } from "../web/editor/form-host";
import type { SchemaProperty } from "../web/studio/components/sections-editor/resolve-schema";
import { SchemaForm } from "../web/studio/components/sections-editor/schema-form";
import { SectionVariantList } from "../web/studio/components/sections-editor/section-variant-list";
import { SortHostProvider } from "../web/studio/lib/grip-sort";

useDom();
let root: Root | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const HOST = { assetBase: null, loaded: () => true, load: async () => {}, readOnly: false };
const schema: SchemaProperty = { type: "object", properties: { links: { type: "array", title: "Links", items: { type: "object", properties: { label: { type: "string", title: "Label" } } } } } };
type Value = { links: Array<{ label: string }> };

const pointer = (el: Element, type: string, y: number) =>
  act(async () => void el.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { pointerId: 1, pointerType: "touch", isPrimary: true, button: 0, clientX: 20, clientY: y })));
const frame = () => act(async () => void (await new Promise((r) => setTimeout(r, 40))));
/** Rows of 60 px. */
const real = HTMLElement.prototype.getBoundingClientRect;
function rowsOf60() {
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const row = this.closest("[data-sort-row]");
    const i = row === this ? [...document.querySelectorAll("[data-sort-row]")].indexOf(this) : -1;
    const [top, height] = i >= 0 ? [i * 60, 60] : [0, 600];
    return { top, height, bottom: top + height, left: 0, right: 390, width: 390 } as DOMRect;
  };
}
afterEach(() => void (HTMLElement.prototype.getBoundingClientRect = real));
const moved = () => [...document.querySelectorAll<HTMLElement>("*")].filter((e) => e.style.transform.includes("translateY")).length;

const released: boolean[] = [];
async function form(phone: boolean) {
  released.length = 0;
  const host = { hold() {}, grow: () => false, release: (grew: boolean) => void released.push(grew) };
  let now: Value = { links: ["one", "two", "three"].map((label) => ({ label })) };
  function Form() {
    const [value, setValue] = useState(now);
    now = value;
    return <SchemaForm schema={schema} value={value} onChange={(v) => setValue(v as unknown as Value)} persistDefaults={false} basePath="" />;
  }
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const client = new QueryClient();
  const show = (on: boolean) => act(async () =>
    root!.render(
      <QueryClientProvider client={client}>
        <FormHostProvider value={HOST}>
          <SortHostProvider value={on ? host : null}>
            <Form />
          </SortHostProvider>
        </FormHostProvider>
      </QueryClientProvider>,
    ),
  );
  await show(phone);
  return Object.assign(() => now.links.map((l) => l.label), { show });
}
const grips = () => [...document.querySelectorAll<HTMLElement>("[data-sort-grip]")];

test("on a phone each item has a grip, and the arrow keys on it move the item", async () => {
  const labels = await form(true);
  expect(grips()).toHaveLength(3);
  grips()[2]!.focus();
  await act(async () => void grips()[2]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true })));
  expect(labels()).toEqual(["one", "three", "two"]);
  expect(document.activeElement).toBe(grips()[1]!);
});

test("on a phone the menu of an item moves it with no drag", async () => {
  const labels = await form(true);
  const menu = [...document.querySelectorAll<HTMLElement>("[data-sort-row]")][0]!.querySelector("[aria-haspopup=menu]")!;
  await act(async () => void menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  const item = (text: string) => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((m) => m.textContent === text)!;
  expect(item("Up").getAttribute("aria-disabled")).toBe("true");
  await act(async () => item("Down").click());
  expect(labels()).toEqual(["two", "one", "three"]);
});

test("a turn of the phone during a drag ends it: nothing stays up, and the next drag works", async () => {
  rowsOf60();
  const labels = await form(true);
  await pointer(grips()[0]!, "pointerdown", 30);
  await pointer(grips()[0]!, "pointermove", 110);
  await frame();
  expect(moved()).toBeGreaterThan(0);
  await labels.show(false);
  expect([moved(), released, labels()]).toEqual([0, [false], ["one", "two", "three"]]);
  await labels.show(true);
  await pointer(grips()[0]!, "pointerdown", 30);
  await pointer(grips()[0]!, "pointermove", 110);
  await frame();
  await pointer(grips()[0]!, "pointerup", 110);
  expect(labels()).toEqual(["two", "one", "three"]);
});

test("a pointer that is lost puts the row back", async () => {
  rowsOf60();
  const labels = await form(true);
  await pointer(grips()[0]!, "pointerdown", 30);
  await pointer(grips()[0]!, "pointermove", 110);
  await frame();
  await pointer(document.documentElement, "lostpointercapture", 110);
  expect([moved(), released, labels()]).toEqual([0, [false], ["one", "two", "three"]]);
});

test("a phone's item does not tell a screen reader to press the space bar", async () => {
  await form(true);
  expect(document.querySelectorAll("[aria-roledescription=sortable],[data-sort-row] [aria-describedby^=DndDescribedBy]")).toHaveLength(0);
});

test("variants with one name and one rule, put in another order by someone else during a drag: nothing moves", async () => {
  rowsOf60();
  const moves: number[][] = [];
  const show = (values: string[]) =>
    act(async () =>
      root!.render(
        <SortHostProvider value={{ hold() {}, grow: () => false, release() {} }}>
          <SectionVariantList
            listKey="a"
            variants={values.map((value, index) => ({ index, label: "Default", source: { value } }))}
            selectedIndex={0}
            onSelect={() => {}}
            onDuplicate={() => {}}
            onDelete={() => {}}
            onRemoveAll={() => {}}
            onReorder={(from, to) => moves.push([from, to])}
            onAdd={() => {}}
          />
        </SortHostProvider>,
      ),
    );
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const drag = async (between: string[]) => {
    await show(["a", "b", "c"]);
    await pointer(grips()[0]!, "pointerdown", 30);
    await pointer(grips()[0]!, "pointermove", 110);
    await frame();
    await show(between);
    await pointer(grips()[0]!, "pointerup", 110);
  };
  await drag(["b", "a", "c"]);
  expect(moves).toEqual([]);
  // Drawn again with the same variants: the drag goes on.
  await drag(["a", "b", "c"]);
  expect(moves).toEqual([[0, 1]]);
  expect(document.querySelectorAll("[aria-roledescription=sortable]")).toHaveLength(0);
});

test("on desktop there is no grip button: the row itself drags", async () => {
  await form(false);
  expect([grips().length, document.querySelectorAll("[data-sort-row]").length, document.querySelectorAll("[aria-roledescription=sortable]").length]).toEqual([0, 0, 3]);
});
