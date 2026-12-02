import { describe, expect, test } from "bun:test";
import { promoteFrame, requestFrame, type PreviewFrames } from "../web/editor/content";
import { viaLabel, withLive, type ReleasesPage } from "../web/editor/releases";
import { AUTOSAVE_MS } from "../web/editor/store";

const a = { url: "https://site/?__draft=a", key: "a#0#0" };
const b = { url: "https://site/?__draft=b", key: "b#0#0" };
const c = { url: "https://site/?__draft=c", key: "c#0#0" };
const empty: PreviewFrames = { shown: null, incoming: null };

describe("preview frames", () => {
  test("the first frame shows at once", () => {
    expect(requestFrame(empty, a)).toEqual({ shown: a, incoming: null });
  });
  test("a new frame loads behind the shown one, then replaces it", () => {
    const f = requestFrame({ shown: a, incoming: null }, b);
    expect(f).toEqual({ shown: a, incoming: b });
    expect(promoteFrame(f)).toEqual({ shown: b, incoming: null });
  });
  test("a newer ask replaces the one still loading", () => {
    expect(requestFrame({ shown: a, incoming: b }, c)).toEqual({ shown: a, incoming: c });
  });
  test("asking for the shown frame drops the incoming one", () => {
    expect(requestFrame({ shown: a, incoming: b }, a)).toEqual({ shown: a, incoming: null });
  });
  test("no preview: nothing shown", () => {
    expect(requestFrame({ shown: a, incoming: b }, null)).toEqual(empty);
  });
});

test("autosave waits well under a second", () => {
  expect(AUTOSAVE_MS).toBeLessThanOrEqual(300);
});

describe("releases", () => {
  const rel = (id: string) => ({ id, status: "listed" as const });
  const page: ReleasesPage = { live: "r1", revisions: [rel("r2"), rel("r1")], nextCursor: null };
  test("a stale listing keeps the release just made live", () => {
    expect(withLive(page, "r2").live).toBe("r2");
  });
  test("a listing without that release is left as is", () => {
    expect(withLive(page, "r9").live).toBe("r1");
    expect(withLive(page, null).live).toBe("r1");
  });
  test("studio-agent reads as studio", () => {
    expect(viaLabel("studio-agent")).toBe("studio");
    expect(viaLabel("cli")).toBe("cli");
  });
});

describe("preview pending bar", () => {
  const { previewBusy } = require("../web/editor/content") as typeof import("../web/editor/content");
  const idle = { saving: false, swapping: false, loadedKey: "a#0#0", frames: { shown: a, incoming: null } };
  test("idle once the shown frame loaded", () => expect(previewBusy(idle)).toBe(false));
  test("the shown frame's first load", () => expect(previewBusy({ ...idle, loadedKey: null })).toBe(true));
  test("a save in flight", () => expect(previewBusy({ ...idle, saving: true })).toBe(true));
  test("an HTML swap until html-swap:end", () => expect(previewBusy({ ...idle, swapping: true })).toBe(true));
  test("a frame loading behind the shown one", () =>
    expect(previewBusy({ ...idle, frames: { shown: a, incoming: b } })).toBe(true));
  test("no preview", () => expect(previewBusy({ ...idle, loadedKey: null, frames: empty })).toBe(false));
});

describe("preview pending bar: one edit is one bar", () => {
  const { stepBar, PREVIEW_BAR_GRACE_MS: G } = require("../web/editor/content") as typeof import("../web/editor/content");
  const run = (steps: [number, boolean][]) => {
    let s = { on: false, idleSince: null as number | null };
    const on: boolean[] = [];
    for (const [t, busy] of steps) on.push((s = stepBar(s, busy, t)).on);
    return on;
  };
  test("the gap between the save's answer and html-swap:start keeps the bar", () =>
    // saving, saved (the swap is asked for in the next render), swapping, html-swap:end, then the grace runs out
    expect(run([[0, true], [300, false], [316, true], [900, false], [900 + G, false]])).toEqual([true, true, true, true, false]));
  test("a failed swap's fallback reload continues the same bar", () =>
    expect(run([[0, true], [400, false], [410, true], [2000, false], [2000 + G - 1, false], [2000 + G, false]])).toEqual([
      true, true, true, true, true, false,
    ]));
  test("it ends after the grace once idle", () => expect(run([[0, true], [10, false], [10 + G, false]])).toEqual([true, true, false]));
});

describe("the toolbar follows the preview's edit cycle", () => {
  const { editCycleRunning } = require("../web/editor/store") as typeof import("../web/editor/store");
  test("saving", () => expect(editCycleRunning({ kind: "saving" }, false)).toBe(true));
  test("saved, while the bar still runs (swap, reload, grace): Publish stays disabled", () =>
    expect(editCycleRunning({ kind: "saved", at: 1 }, true)).toBe(true));
  test("ends with the bar", () => expect(editCycleRunning({ kind: "saved", at: 1 }, false)).toBe(false));
  test("a failed save ends it", () => expect(editCycleRunning({ kind: "error", message: "x" }, true)).toBe(false));
});
