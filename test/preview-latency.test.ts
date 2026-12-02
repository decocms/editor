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
