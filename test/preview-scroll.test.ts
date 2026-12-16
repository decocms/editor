import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { holdScroll, keepScroll } from "../web/studio/studio-modules/wireframe";

// A window small enough to scroll: the module only uses these globals.
const g = globalThis as unknown as Record<string, unknown>;
const NAMES = ["scrollX", "scrollY", "scrollTo", "addEventListener", "removeEventListener", "requestAnimationFrame", "cancelAnimationFrame", "sessionStorage", "location", "setInterval", "setTimeout", "clearTimeout"];
const KEY = "__cms_preview_scroll:/page";
let saved: Record<string, PropertyDescriptor | undefined>;
let target: EventTarget;
let store: Map<string, string>;
let beats: (() => void)[];
let timers: Map<number, () => void>;

const at = () => [g.scrollX, g.scrollY];
/** The page moves on its own (its router jumps, a short page clamps). */
const jump = (y: number) => {
  g.scrollY = y;
  target.dispatchEvent(new Event("scroll"));
};
const settle = () => {
  for (const [id, run] of timers) {
    timers.delete(id);
    run();
  }
};

beforeEach(() => {
  saved = Object.fromEntries(NAMES.map((n) => [n, Object.getOwnPropertyDescriptor(globalThis, n)]));
  target = new EventTarget();
  store = new Map();
  beats = [];
  timers = new Map();
  let id = 0;
  const set = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
  set("scrollX", 0);
  set("scrollY", 0);
  set("scrollTo", ({ left, top }: { left: number; top: number }) => {
    g.scrollX = left;
    g.scrollY = top;
  });
  set("addEventListener", target.addEventListener.bind(target));
  set("removeEventListener", target.removeEventListener.bind(target));
  set("requestAnimationFrame", () => 0);
  set("cancelAnimationFrame", () => {});
  set("sessionStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
  set("location", { pathname: "/page" });
  set("setInterval", (run: () => void) => beats.push(run));
  set("setTimeout", (run: () => void) => (timers.set(++id, run), id));
  set("clearTimeout", (t: number) => timers.delete(t));
});
afterEach(() => {
  for (const n of NAMES) {
    const d = saved[n];
    if (d) Object.defineProperty(globalThis, n, d);
    else delete g[n];
  }
});

describe("holdScroll", () => {
  test("a page that jumps to the top while it refreshes goes back where it was", () => {
    const hold = holdScroll(0, 1800);
    jump(0);
    expect(at()).toEqual([0, 1800]);
    hold.settle();
    jump(0);
    expect(at()).toEqual([0, 1800]);
    settle();
    jump(0);
    expect(at()).toEqual([0, 0]);
  });
  test("a person's scroll during the refresh moves the held offset", () => {
    holdScroll(0, 1800);
    target.dispatchEvent(new Event("wheel"));
    jump(900);
    expect(at()).toEqual([0, 900]);
  });
  test("a second refresh before the first settles keeps holding", () => {
    const hold = holdScroll(0, 1800);
    hold.settle();
    expect(hold.renew()).toBe(true);
    settle();
    jump(0);
    expect(at()).toEqual([0, 1800]);
    hold.release();
    expect(hold.renew()).toBe(false);
  });
});

describe("keepScroll", () => {
  const ago = (ms: number) => store.set(KEY, JSON.stringify({ x: 0, y: 1800, t: Date.now() - ms }));
  test("a reload restores the offset; an earlier visit's is ignored", () => {
    ago(2_000);
    expect(keepScroll()).not.toBeNull();
    expect(at()).toEqual([0, 1800]);
    g.scrollY = 0;
    ago(60_000);
    expect(keepScroll()).toBeNull();
    expect(at()).toEqual([0, 0]);
  });
  test("an open page keeps its offset fresh long after the last scroll", () => {
    keepScroll();
    g.scrollY = 1800;
    ago(60_000);
    beats.forEach((beat) => beat());
    expect(Date.now() - JSON.parse(store.get(KEY)!).t).toBeLessThan(1_000);
  });
});
