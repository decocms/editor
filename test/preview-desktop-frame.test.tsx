// The desktop preview keeps its iframe when the panel crosses DESKTOP_WIDTH (web/editor/content.tsx, DesktopFrame): a
// remounted iframe loads its page again, which in Studio cost a full preview reload on open (the panel's first
// measure), on hiding or showing the editor, and on a window resize across 1280px.
import { createRoot, useDom } from "./dom";
import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import type { Root } from "react-dom/client";
import { DesktopFrame, desktopFit } from "../web/editor/content";

useDom();

let root: Root | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
});

const render = async (fit: ReturnType<typeof desktopFit>) =>
  act(async () =>
    root!.render(
      <DesktopFrame fit={fit}>
        <iframe title="preview" />
      </DesktopFrame>,
    ),
  );

describe("DesktopFrame", () => {
  test("the iframe is the same element with and without a fit", async () => {
    const host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    // On open the panel is not measured yet (no fit), then it is narrower than desktop (a fit).
    await render(desktopFit({ w: 0, h: 0 }));
    const first = host.querySelector("iframe");
    expect(first).not.toBeNull();
    expect(host.querySelector('[data-testid="preview-desktop-fit"]')).toBeNull();
    await render(desktopFit({ w: 916, h: 900 }));
    expect(host.querySelector('[data-testid="preview-desktop-fit"]')).not.toBeNull();
    expect(host.querySelector("iframe")).toBe(first);
    // The editor hidden: the panel is wider than desktop, no fit; shown again: a fit.
    await render(desktopFit({ w: 1316, h: 900 }));
    expect(host.querySelector("iframe")).toBe(first);
    await render(desktopFit({ w: 916, h: 900 }));
    expect(host.querySelector("iframe")).toBe(first);
  });

  test("scaled with a fit, natural size (scale 1) without one", async () => {
    const host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    await render(desktopFit({ w: 640, h: 500 }));
    const box = host.querySelector<HTMLElement>(".origin-top-left")!;
    expect(box.style.width).toBe("1280px");
    expect(box.style.height).toBe("1000px");
    expect(box.style.transform).toBe("scale(0.5)");
    await render(null);
    expect(box.style.width).toBe("100%");
    expect(box.style.height).toBe("100%");
    expect(box.style.transform).toBe("");
  });
});
