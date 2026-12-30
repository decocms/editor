// Experiments and Calendar on a phone (web/editor/phone-rules.tsx, web/editor/ui/gauge.tsx): the half circle that sets a
// share, a drawer for each name, and Undo after a delete.
import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot, useDom } from "./dom";
import { buttonNamed, click, FakeCms, longMeta, tick } from "./editor-harness";
import { SECTIONS } from "../web/editor";
import { FocusFrame, FocusProvider } from "../web/editor/focus";
import { RulesView } from "../web/editor/rules";
import { AUTOSAVE_MS, EditorProvider, useEditor } from "../web/editor/store";
import { SETTLE_MS } from "../web/editor/ui/settled";
import { carried, Gauge, parseShare, shareAt, tapped, turned } from "../web/editor/ui/gauge";

useDom();
let root: Root | null = null;
afterEach(async () => {
  // The last change is saved after a wait: it must end before this file's DOM goes.
  await tick(AUTOSAVE_MS + 50);
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const meta = () => {
  const m = longMeta(1);
  return { ...m, manifest: { blocks: { ...m.manifest.blocks, rules: { "split-traffic": {}, experiment: {}, calendar: {}, campaign: {} } } } };
};
const EXPERIMENTS = { __resolveType: "split-traffic", "New hero": 50, "A very long name of an experiment that is shown whole": 0 };
const CAMPAIGNS = { __resolveType: "calendar", Winter: { start: "2020-01-01T00:00:00.000Z" }, Old: { start: "2020-01-01T00:00:00.000Z", end: "2020-02-01T00:00:00.000Z" } };

async function show(kind: "experiments" | "campaigns", canWrite = true, campaigns: Record<string, unknown> & { __resolveType: string } = CAMPAIGNS) {
  const cms = new FakeCms({ experiments: EXPERIMENTS, campaigns }, meta());
  let ed!: ReturnType<typeof useEditor>;
  const Grab = () => ((ed = useEditor()), null);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root!.render(
      <EditorProvider org="acme" site="shop" client={cms.client()} person="ana@example.com" userId="ana" canWrite={canWrite}>
        <Grab />
        <FocusProvider on>
          <FocusFrame sections={SECTIONS} section={kind === "campaigns" ? "calendar" : "experiments"} onSection={() => {}} site={{ title: "Acme store", org: "Acme" }}>
            <RulesView kind={kind} />
          </FocusFrame>
        </FocusProvider>
      </EditorProvider>,
    ),
  );
  for (let i = 0; i < 12; i++) await tick(5);
  return { body: () => ed.blocks[kind]?.body as Record<string, unknown> };
}
const drawer = () => document.querySelector<HTMLElement>("[data-pill] [data-front]");
const row = (name: string) => [...document.querySelectorAll<HTMLElement>("main button, section button, div button")].find((b) => !b.closest("[data-pill]") && b.textContent!.includes(name))!;
const slider = () => document.querySelector<HTMLElement>("[role=slider]")!;
const open = async (name: string) => {
  await click(row(name));
  await tick(SETTLE_MS + 20);
};
const type = (el: HTMLInputElement, v: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, v);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
const key = (el: Element, k: string) => act(async () => void el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })));

describe("the angle", () => {
  test("a point on the arc is a share; near the centre and under it there is none", () => {
    expect(shareAt(26, 146)).toBeCloseTo(0);
    expect(shareAt(150, 22)).toBeCloseTo(50);
    expect(shareAt(274, 146)).toBeCloseTo(100);
    expect(shareAt(150, 130)).toBeNull();
    expect(shareAt(150, 230)).toBeNull();
    // Under an end it stays at that end.
    expect([shareAt(26, 170), shareAt(274, 170)]).toEqual([0, 100]);
  });
  test("a turn holds at the snaps, a tap goes to a round number", () => {
    expect([24, 23, 98.5, -3, 104].map(turned)).toEqual([25, 23, 100, 0, 100]);
    expect([47, 33, 96.5, 62].map(tapped)).toEqual([50, 35, 100, 60]);
  });
});

describe("the gauge", () => {
  async function gauge(value = 50) {
    const sent: number[] = [];
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<Gauge value={value} onChange={(v) => sent.push(v)} label="Share" />));
    const el = slider();
    el.setPointerCapture = () => {};
    document.querySelector("svg")!.parentElement!.getBoundingClientRect = () => ({ left: 0, top: 0, width: 300, height: 166 }) as DOMRect;
    const at = (v: number) => ({ clientX: 150 - 124 * Math.cos((Math.PI * v) / 100), clientY: 146 - 124 * Math.sin((Math.PI * v) / 100) });
    const finger = (kind: string, v: number) => act(async () => void el.dispatchEvent(new PointerEvent(kind, { ...at(v), bubbles: true, isPrimary: true, pointerId: 1 })));
    return { sent, el, at, finger };
  }
  test("it saves once, when the finger lets go", async () => {
    const { sent, el, finger } = await gauge();
    await finger("pointerdown", 50);
    for (const v of [54, 60, 66]) await finger("pointermove", v);
    expect(el.getAttribute("aria-valuenow")).toBe("66");
    expect(sent).toEqual([]);
    await finger("pointerup", 66);
    expect(sent).toEqual([66]);
  });
  test("a drag that the phone cancels changes nothing", async () => {
    const { sent, el, finger } = await gauge();
    await finger("pointerdown", 50);
    await finger("pointermove", 80);
    await finger("pointercancel", 80);
    expect(sent).toEqual([]);
    expect(el.getAttribute("aria-valuenow")).toBe("50");
  });
  test("the knob reaches both ends, wherever on it the finger is", async () => {
    for (const from of [44, 56])
      for (const end of [0, 100]) {
        const { sent, el, finger } = await gauge();
        await finger("pointerdown", from);
        await finger("pointermove", from + 3);
        // No jump to the finger.
        expect(Math.abs(Number(el.getAttribute("aria-valuenow")) - 53)).toBeLessThanOrEqual(1);
        await finger("pointermove", end);
        await finger("pointerup", end);
        expect(sent).toEqual([end]);
        await act(async () => root?.unmount());
        document.body.innerHTML = "";
      }
    // It never turns back while the finger goes on.
    for (const [from, value] of [[3, 0], [0, 4], [97, 100], [60, 53]] as const) {
      const path = Array.from({ length: 101 }, (_, p) => carried(p, from, value));
      expect(path.every((v, i) => i === 0 || v >= path[i - 1]!)).toBe(true);
      expect([path[0], path[100]]).toEqual([0, 100]);
    }
  });
  test("a typed share is a number, or nothing", () => {
    expect(["7.5", "7,5", "0.5", "0,4", "-5", "250", " 30% ", "08"].map(parseShare)).toEqual([8, 8, 1, 0, 0, 100, 30, 8]);
    expect(["", "1e2", "abc", "-", ".", "1.2.3", "5 0"].map(parseShare)).toEqual(Array(7).fill(null));
  });
  test("a tap on the arc jumps there", async () => {
    const { sent, at } = await gauge();
    const tap = () => act(async () => void document.querySelector("[data-arc]")!.dispatchEvent(new MouseEvent("click", { ...at(26), bubbles: true })));
    await tap();
    expect(sent).toEqual([25]);
  });
  test("keys, and the words for a screen reader", async () => {
    const { sent, el } = await gauge();
    expect(el.getAttribute("aria-valuetext")).toBe("50% see the variant, 50% see the original");
    for (const k of ["ArrowRight", "ArrowDown", "PageUp", "Home", "End"]) await key(el, k);
    expect(sent).toEqual([51, 49, 60, 0, 100]);
  });
  test("a typed number: Enter keeps it and it stops at 100, Escape does not", async () => {
    const { sent } = await gauge();
    const typed = async (v: string, end: string) => {
      await click(buttonNamed("50%. Type the percentage"));
      await type(document.querySelector("input")!, v);
      await key(document.querySelector("input")!, end);
    };
    await typed("30", "Escape");
    expect(sent).toEqual([]);
    await typed("999", "Enter");
    await typed("7", "Enter");
    expect(sent).toEqual([100, 7]);
  });
});

describe("experiments", () => {
  test("the second tap of the double tap that opened a drawer changes nothing in it", async () => {
    const { body } = await show("experiments");
    await click(row("New hero"));
    await tick();
    for (const b of [buttonNamed("1% more"), buttonNamed("1% less"), buttonNamed("Delete")]) await click(b);
    const arc = document.querySelector("[data-arc]")!;
    await act(async () => void arc.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })));
    expect(body()).toEqual(EXPERIMENTS);
    expect(drawer()!.getAttribute("aria-label")).toBe("New hero");
  });
  test("a row opens its drawer, and a change goes into the draft", async () => {
    const { body } = await show("experiments");
    expect(document.body.textContent).toContain("A very long name of an experiment that is shown whole");
    await open("New hero");
    expect(drawer()!.getAttribute("aria-label")).toBe("New hero");
    await click(buttonNamed("1% more"));
    expect(body()).toEqual({ ...EXPERIMENTS, "New hero": 51 });
  });
  test("a delete closes the drawer, and Undo brings it back in its place", async () => {
    const { body } = await show("experiments");
    await open("New hero");
    await click(buttonNamed("Delete"));
    expect(Object.hasOwn(body(), "New hero")).toBe(false);
    expect(drawer()).toBeNull();
    await tick(SETTLE_MS + 20);
    await click(buttonNamed("Undo"));
    expect(JSON.stringify(body())).toBe(JSON.stringify(EXPERIMENTS));
  });
  test("a double tap on Delete opens no other row that is behind the drawer", async () => {
    await show("experiments");
    await open("New hero");
    const tap = (el: Element) =>
      act(async () => {
        el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
        el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
      });
    await tap(buttonNamed("Delete")!);
    await tap(row("A very long name"));
    expect(drawer()).toBeNull();
    await tick(SETTLE_MS + 20);
    await tap(row("A very long name"));
    expect(drawer()).not.toBeNull();
  });
  test("a new one asks for its name, with the focus in the field, and opens", async () => {
    const { body } = await show("experiments");
    await tick(SETTLE_MS + 20);
    await click(buttonNamed("New experiment"));
    await tick();
    const field = drawer()!.querySelector("input")!;
    expect(document.activeElement).toBe(field);
    await type(field, "New hero");
    expect(drawer()!.textContent).toContain("That name is already used");
    await type(field, "Seal");
    await act(async () => field.form!.requestSubmit());
    await tick();
    expect(body().Seal).toBe(50);
    expect(drawer()!.getAttribute("aria-label")).toBe("Seal");
  });
  test("a person who can only read gets the share and nothing to change", async () => {
    await show("experiments", false);
    await open("New hero");
    expect(drawer()!.textContent).not.toContain("Delete");
    expect(slider().getAttribute("aria-disabled")).toBe("true");
  });
});

describe("calendar", () => {
  test("the month and the list are one screen, with no switch", async () => {
    await show("campaigns");
    expect(document.querySelectorAll("[data-bar]").length).toBeGreaterThan(0);
    expect(row("Winter")).toBeDefined();
    expect(row("Old")).toBeDefined();
    expect(document.querySelector("[role=radiogroup],[role=tablist]")).toBeNull();
  });
  test("dates save as they change; an end before the start is said", async () => {
    const { body } = await show("campaigns");
    await open("Winter");
    const [, end] = drawer()!.querySelectorAll("input");
    await type(end!, "2019-01-01T10:00");
    expect(drawer()!.textContent).toContain("The end must be after the start");
    await type(end!, "2030-01-01T10:00");
    expect(Date.parse((body().Winter as { end: string }).end)).toBe(new Date("2030-01-01T10:00").getTime());
    expect(drawer()!.querySelector("[role=alert]")).toBeNull();
  });
  test("a year that is half typed is not saved, and does not stay", async () => {
    const { body } = await show("campaigns");
    await open("Old");
    const before = JSON.stringify(body());
    const [, end] = drawer()!.querySelectorAll("input");
    const was = end!.value;
    for (const y of ["0002", "0020", "0202"]) await type(end!, `${y}-12-26T00:00`);
    expect(JSON.stringify(body())).toBe(before);
    await act(async () => void end!.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(end!.value).toBe(was);
    expect(JSON.stringify(body())).toBe(before);
    await type(end!, "2026-12-26T00:00");
    expect((body().Old as { end: string }).end).toMatch(/^2026-12-26T00:00:00[+-]\d{2}:\d{2}$/);
  });
  test("a short campaign at the end of a week stays inside the month", async () => {
    const day = new Date();
    day.setDate(day.getDate() + (6 - day.getDay()));
    day.setHours(22, 0, 0, 0);
    await show("campaigns", true, { __resolveType: "calendar", Flash: { start: day.toISOString(), end: new Date(day.getTime() + 3600e3).toISOString() } });
    const at = (document.querySelector<HTMLElement>("[data-bar=Flash]") ?? (await click(buttonNamed("Next month")), document.querySelector<HTMLElement>("[data-bar=Flash]")))!;
    expect(Number(/calc\(([\d.]+)%/.exec(at.style.left)![1])).toBeLessThan(97.5);
  });
  test("a date that is half typed is not a cleared one; a field left empty is", async () => {
    const { body } = await show("campaigns");
    await open("Old");
    const [, end] = drawer()!.querySelectorAll("input");
    await type(end!, "");
    expect((body().Old as { end?: string }).end).toBeDefined();
    await act(async () => void end!.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect((body().Old as { end?: string }).end).toBeUndefined();
  });
});
