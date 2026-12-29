// The store reports each save call (round trip) where it runs, for the `content_change` flow (perf.ts): saves chained
// while the person types are each heard, though React shows their `saved` and next `saving` as one render.
import { useDom } from "./dom";
import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import type { CmsClient } from "../web/editor/cms";
import { FakeCms, longMeta, mountContent, tick } from "./editor-harness";
import type { SaveCall } from "../web/editor/perf";

useDom();

const SAVE_MS = 600;

/** A CMS whose saves take `SAVE_MS`, as a slow network does. */
class SlowCms extends FakeCms {
  override client(): CmsClient {
    const c = super.client();
    const save = c.save.bind(c);
    return { ...c, save: async (...a: Parameters<CmsClient["save"]>) => (await new Promise((r) => setTimeout(r, SAVE_MS)), save(...a)) } as CmsClient;
  }
}

const page = { __resolveType: "page", name: "Home", path: "/", sections: [] };
let unmount: (() => Promise<void>) | null = null;
afterEach(async () => {
  await unmount?.();
  unmount = null;
});

test("edits while a save is in flight: each save call is heard once, with its time and its wait", async () => {
  const cms = new SlowCms({ "pages-home": page }, longMeta(1));
  const m = await mountContent(cms);
  unmount = m.unmount;
  const calls: SaveCall[] = [];
  const stop = m.ed().onSaveCall((c) => calls.push(c));
  // Typing with pauses: each flush finds the save before still in flight (saves at 300-900, 900-1500, 1500-2100 ms).
  await act(async () => m.ed().edit("pages-home", { ...page, name: "H" })); // its flush at 300 ms sends at once
  await tick(310);
  await act(async () => m.ed().edit("pages-home", { ...page, name: "Ho" })); // its flush at 610 ms waits for the first until 900 ms
  await tick(650);
  await act(async () => m.ed().edit("pages-home", { ...page, name: "Hom" })); // after the second was sent; its flush at 1260 ms waits until 1500 ms
  for (let i = 0; i < 30 && calls.length < 3; i++) await tick(100);
  await tick(50);
  expect(cms.saves).toHaveLength(3);
  expect(calls).toHaveLength(3);
  for (const c of calls) expect(c.endedAt - c.startedAt).toBeGreaterThanOrEqual(SAVE_MS - 5);
  // The first went at once; the next two waited for the one before.
  expect(calls[0]!.waitMs).toBeLessThan(20);
  expect(calls[1]!.waitMs).toBeGreaterThan(20);
  expect(calls[2]!.waitMs).toBeGreaterThan(20);
  // Each starts after the one before answered (one save at a time).
  expect(calls[1]!.startedAt).toBeGreaterThanOrEqual(calls[0]!.endedAt);
  expect(calls[2]!.startedAt).toBeGreaterThanOrEqual(calls[1]!.endedAt);
  stop();
  await act(async () => m.ed().edit("pages-home", { ...page, name: "Home" }));
  for (let i = 0; i < 12 && cms.saves.length < 4; i++) await tick(100);
  expect(cms.saves).toHaveLength(4);
  expect(calls).toHaveLength(3);
}, 15_000);
