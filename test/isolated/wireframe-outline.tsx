// The wireframe's hover outline over a page section: a child of <html>, so a site that zooms its body (CSS `zoom`)
// does not scale the outline a second time; its lengths are the section's rect (divided by <html>'s own zoom).
// Isolated: the module keeps its window listeners (a click on a link is reported, not followed) for the whole process.
import { useDom } from "../dom";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import wireframe from "../../web/studio/studio-modules/wireframe";
import type { WireframeIn, WireframeOut } from "../../web/studio/studio-modules/messages";

useDom();

const RECT = { top: 120, left: 40, width: 800, height: 300 };
let send: (m: WireframeIn) => void = () => {};
const realInterval = globalThis.setInterval;

beforeAll(async () => {
  // The module's scroll heartbeat: not needed here, and it would keep the process alive.
  globalThis.setInterval = (() => 0) as unknown as typeof setInterval;
  const listeners: ((m: WireframeIn) => void)[] = [];
  await wireframe({
    studioOrigin: "https://editor.decocms.com",
    url: "https://editor.decocms.com/studio-modules/v1/wireframe.js",
    send: (_: WireframeOut) => {},
    on: (l) => (listeners.push(l), () => {}),
  });
  send = (m) => listeners.forEach((l) => l(m));
});
// The DOM goes away in useDom's own afterAll: the page is cleaned in the last test.
afterAll(() => {
  globalThis.setInterval = realInterval;
});

const frame = () => new Promise<void>((r) => setTimeout(r, 40));

async function hoverSection() {
  document.body.innerHTML = `<section id="s" data-manifest-key="site/sections/Hero.tsx"><p id="in">Hi</p></section>`;
  const section = document.getElementById("s")!;
  section.getBoundingClientRect = () => ({ ...RECT, right: RECT.left + RECT.width, bottom: RECT.top + RECT.height, x: RECT.left, y: RECT.top, toJSON: () => ({}) }) as DOMRect;
  document.getElementById("in")!.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
  await frame();
  return document.querySelector<HTMLElement>("[data-deco-wireframe=outline]")!;
}

describe("the wireframe's hover outline", () => {
  test("on a body with zoom 1.25, the outline is a child of <html> with the section's rect", async () => {
    document.body.style.zoom = "1.25";
    send({ type: "wireframe:activate" });
    const outline = await hoverSection();
    expect(outline.parentElement).toBe(document.documentElement);
    expect(document.querySelector("[data-deco-wireframe=badge]")!.parentElement).toBe(document.documentElement);
    expect(outline.style.display).toBe("block");
    expect([outline.style.top, outline.style.left, outline.style.width, outline.style.height]).toEqual(["120px", "40px", "800px", "300px"]);
  });

  test("an HTML swap puts the outline back under <html>", async () => {
    document.documentElement.querySelectorAll("[data-deco-wireframe]").forEach((n) => n.remove());
    dispatchEvent(new CustomEvent("deco-studio:html-swap", { detail: { phase: "start" } }));
    dispatchEvent(new CustomEvent("deco-studio:html-swap", { detail: { phase: "end" } }));
    expect(document.querySelector("[data-deco-wireframe=outline]")?.parentElement).toBe(document.documentElement);
    // The swap holds the scroll offset for a second, each frame: a scroll-to (to no section) lets it go now.
    send({ type: "wireframe:scroll-to", sectionIndex: 99 });
  });

  test("a zoom on <html> itself divides the lengths", async () => {
    document.body.style.zoom = "";
    document.documentElement.style.zoom = "2";
    const outline = await hoverSection();
    expect([outline.style.top, outline.style.left, outline.style.width, outline.style.height]).toEqual(["60px", "20px", "400px", "150px"]);
  });

  test("deactivate removes the outline from <html>", () => {
    send({ type: "wireframe:deactivate" });
    expect(document.querySelector("[data-deco-wireframe]")).toBeNull();
    document.documentElement.style.zoom = "";
    document.body.innerHTML = "";
  });
});
