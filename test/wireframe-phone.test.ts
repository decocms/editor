// What the page of the site shows while it is edited on a phone (web/studio/studio-modules/wireframe.ts): an outline with
// a name for each section, and room at its foot for what covers it.
import { afterEach, describe, expect, test } from "bun:test";
import { useDom } from "./dom";
import wireframe from "../web/studio/studio-modules/wireframe";
import type { WireframeIn, WireframeOut } from "../web/studio/studio-modules/messages";

useDom();
afterEach(() => {
  document.body.innerHTML = "";
  document.documentElement.style.paddingBottom = "";
});

function start() {
  document.body.innerHTML = '<header data-manifest-key="a">Top</header><section data-manifest-key="b"><a href="/sale">Sale</a></section>';
  // happy-dom has no layout.
  for (const el of document.querySelectorAll("[data-manifest-key]")) el.getBoundingClientRect = () => ({ top: 10, left: 0, width: 300, height: 200 }) as DOMRect;
  const sent: WireframeOut[] = [];
  let hear!: (m: WireframeIn) => void;
  void wireframe({ studioOrigin: "https://editor.example", url: "x", send: (m) => sent.push(m), on: (f) => ((hear = f), () => {}) });
  hear({ type: "wireframe:activate" });
  hear({ type: "wireframe:sections", labels: ["", ""], kinds: ["normal", "normal"], keys: [["a"], ["b"]] });
  return { hear, sent };
}
const layer = () => document.documentElement.querySelector<HTMLElement>(':scope > [data-deco-wireframe="outlines"]');
const names = () => [...(layer()?.querySelectorAll("span") ?? [])].map((s) => s.textContent);
const boxes = () => [...(layer()?.querySelectorAll<HTMLElement>(":scope > div") ?? [])];

describe("outlines", () => {
  test("each section has its name; the picked one has a solid line; none when they are off", () => {
    const { hear } = start();
    expect(layer()).toBeNull();
    hear({ type: "wireframe:outlines", names: ["Header", "Hero"], selected: 1, scale: 0.5 });
    expect(names()).toEqual(["Header", "Hero"]);
    expect(boxes().map((b) => b.style.border.includes("solid"))).toEqual([false, true]);
    // Not in `<body>`, and it takes no taps.
    expect(layer()!.style.pointerEvents).toBe("none");
    // The editor shrinks the page to half: the name is drawn twice as large.
    expect(boxes()[0]!.querySelector("span")!.style.fontSize).toBe("24px");
    hear({ type: "wireframe:outlines", names: null, selected: null, scale: 1 });
    expect(layer()).toBeNull();
    hear({ type: "wireframe:deactivate" });
  });
  test("a tap still reports its section or its link, and the outlines go when the editing ends", () => {
    const { hear, sent } = start();
    hear({ type: "wireframe:outlines", names: ["Header", "Hero"], selected: null, scale: 1 });
    document.querySelector("header")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    const onLink = new MouseEvent("click", { bubbles: true, cancelable: true });
    document.querySelector("a")!.dispatchEvent(onLink);
    expect(sent.filter((m) => m.type !== "wireframe:hover").map((m) => [m.type, (m as { sectionIndex: number }).sectionIndex])).toEqual([
      ["wireframe:select", 0],
      ["wireframe:link", 1],
    ]);
    expect(sent.find((m) => m.type === "wireframe:link")).toMatchObject({ manifestKey: "b" });
    expect(onLink.defaultPrevented).toBe(true);
    hear({ type: "wireframe:deactivate" });
    expect(layer()).toBeNull();
  });
});

test("the page gets the room asked for at its foot, and gives it back", () => {
  const { hear } = start();
  hear({ type: "wireframe:inset", bottom: 480 });
  expect(document.documentElement.style.paddingBottom).toBe("480px");
  hear({ type: "wireframe:inset", bottom: Number.NaN });
  // The site's own style applies again, not a zero of ours.
  expect(document.documentElement.style.paddingBottom).toBe("");
  hear({ type: "wireframe:inset", bottom: 90 });
  hear({ type: "wireframe:inset", bottom: 0 });
  expect(document.documentElement.getAttribute("style") ?? "").not.toContain("padding");
  hear({ type: "wireframe:deactivate" });
});
