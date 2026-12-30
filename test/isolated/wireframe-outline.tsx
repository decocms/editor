// The wireframe's hover outline over a page section: a child of <html>, so a site that zooms its body (CSS `zoom`)
// does not scale the outline a second time. The DOM here has no layout, so `getBoundingClientRect` plays an engine:
// standard zoom (Chrome 128+, Firefox: a rect includes every zoom) or the older zoom (WebKit: a rect is the element's
// own unzoomed lengths). Either way the outline must cover the section as drawn.
// Isolated: the module keeps its window listeners (a click on a link is reported, not followed) for the whole process.
import { useDom } from "../dom";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import wireframe from "../../web/studio/studio-modules/wireframe";
import type { WireframeIn, WireframeOut } from "../../web/studio/studio-modules/messages";

useDom();

/** Where the section is drawn, in viewport pixels. */
const DRAWN = { top: 120, left: 40, width: 800, height: 300 };
type Engine = "standard" | "legacy";
const world = { engine: "standard" as Engine, bodyZoom: 1, htmlZoom: 1, outlineShift: 0 };

const rect = (b: { top: number; left: number; width: number; height: number }) =>
  ({ ...b, right: b.left + b.width, bottom: b.top + b.height, x: b.left, y: b.top, toJSON: () => ({}) }) as DOMRect;
const scale = (b: typeof DRAWN, k: number) => ({ top: b.top * k, left: b.left * k, width: b.width * k, height: b.height * k });
const px = (v: string) => Number.parseFloat(v) || 0;

const proto = HTMLElement.prototype;
const realRect = proto.getBoundingClientRect;
const realInterval = globalThis.setInterval;
let send: (m: WireframeIn) => void = () => {};
const said: WireframeOut[] = [];

beforeAll(async () => {
  proto.getBoundingClientRect = function (this: HTMLElement) {
    const role = this.dataset.decoWireframe;
    // The probe: a 10px child of a zoom: 2 box.
    if (role === "zoom-probe-child") return rect({ top: 0, left: 0, width: world.engine === "standard" ? 20 : 10, height: 10 });
    if (role === "outline") {
      const set = { top: px(this.style.top), left: px(this.style.left) + world.outlineShift, width: px(this.style.width), height: px(this.style.height) };
      // A child of <html>: drawn at its lengths times <html>'s zoom; the older zoom gives them back unzoomed.
      return rect(world.engine === "standard" ? scale(set, world.htmlZoom) : set);
    }
    if (this.id === "s") return rect(world.engine === "standard" ? DRAWN : scale(DRAWN, 1 / (world.bodyZoom * world.htmlZoom)));
    return realRect.call(this);
  };
  // The module's scroll heartbeat: not needed here, and it would keep the process alive.
  globalThis.setInterval = (() => 0) as unknown as typeof setInterval;
  const listeners: ((m: WireframeIn) => void)[] = [];
  await wireframe({
    studioOrigin: "https://editor.decocms.com",
    url: "https://editor.decocms.com/studio-modules/v1/wireframe.js",
    send: (m: WireframeOut) => void (m.type === "wireframe:landed" && said.push(m)),
    on: (l) => (listeners.push(l), () => {}),
  });
  send = (m) => listeners.forEach((l) => l(m));
});
// The DOM goes away in useDom's own afterAll: the page is cleaned in the last test.
afterAll(() => {
  globalThis.setInterval = realInterval;
  proto.getBoundingClientRect = realRect;
});

const frame = () => new Promise<void>((r) => setTimeout(r, 40));

/** A fresh activation in `engine`, with these zooms, and the pointer over the section. */
async function hoverIn(engine: Engine, { bodyZoom = 1, htmlZoom = 1, outlineShift = 0 } = {}) {
  send({ type: "wireframe:deactivate" });
  Object.assign(world, { engine, bodyZoom, htmlZoom, outlineShift });
  document.documentElement.style.zoom = htmlZoom === 1 ? "" : String(htmlZoom);
  document.body.style.zoom = bodyZoom === 1 ? "" : String(bodyZoom);
  send({ type: "wireframe:activate" });
  document.body.innerHTML = `<section id="s" data-manifest-key="site/sections/Hero.tsx"><p id="in">Hi</p></section>`;
  document.getElementById("in")!.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
  await frame();
  return document.querySelector<HTMLElement>("[data-deco-wireframe=outline]")!;
}
const lengths = (o: HTMLElement) => [o.style.top, o.style.left, o.style.width, o.style.height].map(px);

describe("the wireframe's hover outline", () => {
  for (const engine of ["standard", "legacy"] as const) {
    test(`${engine} zoom, body zoom 1.25: a child of <html> that covers the section as drawn`, async () => {
      const outline = await hoverIn(engine, { bodyZoom: 1.25 });
      expect(outline.parentElement).toBe(document.documentElement);
      expect(document.querySelector("[data-deco-wireframe=badge]")!.parentElement).toBe(document.documentElement);
      expect(outline.style.display).toBe("block");
      expect(lengths(outline)).toEqual([120, 40, 800, 300]);
      expect(document.querySelector("[data-deco-wireframe^=zoom-probe]")).toBeNull();
    });

    test(`${engine} zoom, <html> zoom 2 and body zoom 1.25: the lengths are over <html>'s zoom`, async () => {
      const outline = await hoverIn(engine, { bodyZoom: 1.25, htmlZoom: 2 });
      expect(lengths(outline)).toEqual([60, 20, 400, 150]);
    });
  }

  test("an offset the placement did not know is corrected once, by the measured outline", async () => {
    const outline = await hoverIn("standard", { bodyZoom: 1.25, outlineShift: 10 });
    expect(lengths(outline)).toEqual([120, 30, 800, 300]);
  });

  test("an HTML swap puts the outline back under <html>", async () => {
    document.documentElement.querySelectorAll("[data-deco-wireframe]").forEach((n) => n.remove());
    dispatchEvent(new CustomEvent("deco-studio:html-swap", { detail: { phase: "start" } }));
    dispatchEvent(new CustomEvent("deco-studio:html-swap", { detail: { phase: "end" } }));
    expect(document.querySelector("[data-deco-wireframe=outline]")?.parentElement).toBe(document.documentElement);
    // The swap holds the scroll offset for a second, each frame: a scroll-to (to no section) lets it go now.
    send({ type: "wireframe:scroll-to", sectionIndex: 99 });
  });

  test("the section of a link is outlined for a moment, and gets its own style back", async () => {
    const section = document.querySelector<HTMLElement>("[data-manifest-key]")!;
    section.style.outline = "1px dotted red";
    const was = section.style.outline;
    section.scrollIntoView = () => {};
    send({ type: "wireframe:sections", labels: [""], kinds: ["normal"], keys: [["site/sections/Hero.tsx"]] });
    send({ type: "wireframe:scroll-to", sectionIndex: 0 });
    expect(section.style.outline).toBe(was);
    send({ type: "wireframe:scroll-to", sectionIndex: 0, flash: true });
    send({ type: "wireframe:scroll-to", sectionIndex: 0, flash: true });
    await new Promise((r) => setTimeout(r, 800));
    expect(section.style.outline).toContain("4px");
    await new Promise((r) => setTimeout(r, 2_100));
    expect(section.style.outline).toBe(was);
    // It holds the page there for some seconds; a key is the person's.
    dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
    expect(said).toEqual([{ type: "wireframe:landed", sectionIndex: 0 }]);
  });

  test("deactivate removes the outline from <html>", () => {
    send({ type: "wireframe:deactivate" });
    expect(document.querySelector("[data-deco-wireframe]")).toBeNull();
    document.documentElement.style.zoom = "";
    document.body.style.zoom = "";
    document.body.innerHTML = "";
  });
});
