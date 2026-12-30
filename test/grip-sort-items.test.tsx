// The items of a list in a form: a grip on a phone, dnd-kit on desktop (web/studio/lib/grip-sort.tsx).
import { createRoot, useDom } from "./dom";
import { afterEach, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, useState } from "react";
import type { Root } from "react-dom/client";
import { FormHostProvider } from "../web/editor/form-host";
import type { SchemaProperty } from "../web/studio/components/sections-editor/resolve-schema";
import { SchemaForm } from "../web/studio/components/sections-editor/schema-form";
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

async function form(phone: boolean) {
  let now: Value = { links: ["one", "two", "three"].map((label) => ({ label })) };
  function Form() {
    const [value, setValue] = useState(now);
    now = value;
    return <SchemaForm schema={schema} value={value} onChange={(v) => setValue(v as unknown as Value)} persistDefaults={false} basePath="" />;
  }
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root!.render(
      <QueryClientProvider client={new QueryClient()}>
        <FormHostProvider value={HOST}>
          <SortHostProvider value={phone ? { hold() {}, grow: () => false, release() {} } : null}>
            <Form />
          </SortHostProvider>
        </FormHostProvider>
      </QueryClientProvider>,
    ),
  );
  return () => now.links.map((l) => l.label);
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

test("on desktop there is no grip button: the row itself drags", async () => {
  await form(false);
  expect([grips().length, document.querySelectorAll("[data-sort-row]").length, document.querySelectorAll("[aria-roledescription=sortable]").length]).toEqual([0, 0, 3]);
});
