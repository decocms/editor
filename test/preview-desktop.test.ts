import { describe, expect, test } from "bun:test";
import { DESKTOP_WIDTH, desktopFit } from "../web/editor/content";

describe("desktopFit", () => {
  test("renders at the v7 desktop width", () => expect(DESKTOP_WIDTH).toBe(1280));

  test("scales a narrow panel down and fills its height", () => {
    const fit = desktopFit({ w: 640, h: 500 });
    expect(fit).toEqual({ scale: 0.5, w: 1280, h: 1000 });
    // The scaled box is exactly the panel.
    expect(fit!.w * fit!.scale).toBe(640);
    expect(fit!.h * fit!.scale).toBe(500);
  });

  test("never scales up: a panel as wide as desktop or wider keeps its natural size", () => {
    expect(desktopFit({ w: 1280, h: 800 })).toBeNull();
    expect(desktopFit({ w: 1600, h: 800 })).toBeNull();
  });

  test("an unmeasured panel is left alone", () => {
    expect(desktopFit({ w: 0, h: 0 })).toBeNull();
    expect(desktopFit({ w: 600, h: 0 })).toBeNull();
  });
});
