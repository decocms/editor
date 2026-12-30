// The page of a link is brought to its section, and stays there while the page still loads (web/studio/studio-modules/
// landing.ts). demo-storefront's router restores the scroll when it hydrated: it goes to the top, ~10 ms after the
// scroll to the section was asked, and that ends a smooth scroll.
import { useDom } from "./dom";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { landOn } from "../web/studio/studio-modules/landing";

useDom();

/** The page: where it is, where a smooth scroll goes, and where each section is. */
let y = 0;
let goal: number | null = null;
let stop = () => {};
const said: string[] = [];
beforeEach(() => {
  y = 0;
  goal = null;
  said.length = 0;
  Object.defineProperty(window, "scrollY", { configurable: true, get: () => y });
  Object.defineProperty(globalThis, "scrollY", { configurable: true, get: () => y });
  Object.defineProperty(document.documentElement, "scrollHeight", { configurable: true, get: () => 9_000 });
});
afterEach(() => {
  stop();
});
const section = (at: number, name = "s") => Object.assign(document.createElement("section"), { id: name, getBoundingClientRect: () => ({ top: at - y }) as DOMRect });
const land = (find: () => Element | null) =>
  (stop = landOn({
    find,
    go: (s) => {
      said.push(`go ${s.id}`);
      goal = s.getBoundingClientRect().top + y;
    },
    arrived: (s) => said.push(`arrived ${s.id}`),
    end: () => said.push("end"),
  }));
/** Lets `ms` go by; a smooth scroll moves 1,000 px in each 20 ms. */
const pass = async (ms: number) => {
  for (let t = 0; t < ms; t += 20) {
    if (goal !== null) y = Math.abs(goal - y) <= 1_000 ? goal : y + Math.sign(goal - y) * 1_000;
    if (goal === y) goal = null;
    await new Promise((r) => setTimeout(r, 20));
  }
};
/** What a router does: `scrollTo(0, 0)`, which also ends a smooth scroll. */
const toTop = () => {
  goal = null;
  y = 0;
};

test("the router goes to the top right after the scroll was asked, and again later: the page ends at the section", async () => {
  const s = section(5_257);
  land(() => s);
  toTop();
  await pass(1_400);
  expect(y).toBe(5_257);
  expect(said).toEqual(["go s", "go s", "arrived s"]);
  toTop();
  await pass(1_400);
  expect(y).toBe(5_257);
  expect(said.slice(3)).toEqual(["go s", "arrived s"]);
});
test("a section that comes late, or is made again when the page hydrated", async () => {
  let s: Element | null = null;
  land(() => s);
  await pass(200);
  expect(said).toEqual([]);
  s = section(3_000);
  await pass(1_200);
  expect(y).toBe(3_000);
  s = section(3_000, "again");
  await pass(500);
  expect(said).toEqual(["go s", "arrived s", "arrived again"]);
});
test("the person takes over: nothing moves the page again", async () => {
  const s = section(5_000);
  land(() => s);
  await pass(1_200);
  dispatchEvent(new Event("wheel"));
  toTop();
  await pass(400);
  expect(y).toBe(0);
  expect(said).toEqual(["go s", "arrived s", "end"]);
});
test("a page that moved but not to its top is left there", async () => {
  const s = section(5_000);
  land(() => s);
  await pass(1_200);
  y = 2_000;
  await pass(400);
  expect(y).toBe(2_000);
});
