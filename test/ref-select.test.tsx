// The select of a union's blocks (web/studio/components/sections-editor/fields/any-of-field.tsx, RefSelect). A closed
// Radix Select draws every item into a detached fragment; a union of hundreds of loaders or sections drew them all each
// time a form opened. Closed, only the selected item is drawn.
import { createRoot, useDom } from "./dom";
import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import type { Root } from "react-dom/client";
import { RefSelect } from "../web/studio/components/sections-editor/fields/any-of-field";
import type { BlockRefOption } from "../web/studio/components/sections-editor/block-ref-field-utils";

useDom();

let root: Root | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

/** `n` loaders; `drawn` counts the items drawn (each reads its title for its label). */
function loaders(n: number) {
  const drawn = new Set<string>();
  const refs = Array.from({ length: n }, (_, i): BlockRefOption => {
    const resolveType = `acme/loaders/list${i}.ts`;
    return {
      resolveType,
      get title() {
        drawn.add(resolveType);
        return `List ${i}`;
      },
    };
  });
  return { refs, drawn };
}

async function mount(refs: BlockRefOption[], value: string, onChange: (v: string) => void = () => {}) {
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root!.render(<RefSelect id="products" value={value} refs={refs} onChange={onChange} placeholder="Select" />));
  return host.querySelector<HTMLButtonElement>("#products")!;
}

describe("RefSelect", () => {
  test("closed, it draws only the selected item, and shows its label", async () => {
    const { refs, drawn } = loaders(400);
    const trigger = await mount(refs, "acme/loaders/list7.ts");
    expect(trigger.textContent).toContain("List 7");
    expect([...drawn]).toEqual(["acme/loaders/list7.ts"]);
  });

  test("closed with nothing picked: no item, the placeholder", async () => {
    const { refs, drawn } = loaders(400);
    const trigger = await mount(refs, "");
    expect(trigger.textContent).toContain("Select");
    expect(drawn.size).toBe(0);
  });

  test("open, it lists every item, and a pick changes the value", async () => {
    const { refs, drawn } = loaders(30);
    const picked: string[] = [];
    const trigger = await mount(refs, "acme/loaders/list7.ts", (v) => picked.push(v));
    await act(async () => void trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    const options = [...document.querySelectorAll<HTMLElement>("[role=option]")];
    expect(options.map((o) => o.textContent)).toEqual(refs.map((_, i) => `List ${i}`));
    expect(drawn.size).toBe(30);
    await act(async () => {
      options[3]!.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "mouse" }));
      options[3]!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(picked).toEqual(["acme/loaders/list3.ts"]);
  });
});
