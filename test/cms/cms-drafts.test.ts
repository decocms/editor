import { describe, expect, it } from "bun:test";
import {
  draftResource,
  draftToken,
  isValidDraftName,
  parseDraftFile,
  readDraftIndex,
  readDraftState,
  updateDraftIndex,
} from "../../src/cms/studio/cms-drafts";
import {
  deleteFile,
  seedDraftFile,
  setFile,
} from "./cms-test-helpers";
import {
  DeliveryUnavailableError,
  deliveryKeys,
  newDraftSlug,
} from "../../src/cms/studio/delivery-store";
import { memoryDeliveryStore } from "./hosted-test-helpers";

const SITE = "acme";
const R1 = "fe6c5e0d97ff-0193a1f2-6800-7c3e-9d2a-4b8e1f0c7a55";

describe("the draft index", () => {
  it("is kept sorted and deduped; an unchanged index isn't written", async () => {
    const delivery = memoryDeliveryStore();
    const slug = newDraftSlug();
    await updateDraftIndex(delivery.store, SITE, slug, () => ["b", "a", "b"]);
    expect((await readDraftIndex(delivery.store, SITE, slug)).names).toEqual([
      "a",
      "b",
    ]);
    const puts = delivery.log.length;
    await updateDraftIndex(delivery.store, SITE, slug, (n) => [...n, "a"]);
    expect(delivery.log.length).toBe(puts);
  });

  it("rereads and reapplies the change on 412, up to 3 attempts", async () => {
    const delivery = memoryDeliveryStore();
    const slug = newDraftSlug();
    const key = deliveryKeys.draftIndex(SITE, slug);
    await updateDraftIndex(delivery.store, SITE, slug, () => ["a"]);
    // Another writer lands before each of our first two writes.
    let races = 2;
    delivery.hooks.beforePut = (k) => {
      if (k !== key || races === 0) return;
      races--;
      const current = delivery.objects.get(key)!;
      const names = JSON.parse(current.text).names as string[];
      delivery.objects.set(key, {
        ...current,
        text: JSON.stringify({ names: [...names, `other${races}`].sort() }),
        etag: `"race${races}"`,
      });
    };
    const read = await updateDraftIndex(delivery.store, SITE, slug, (n) => [
      ...n,
      "mine",
    ]);
    expect(read.names).toEqual(["a", "mine", "other0", "other1"]);
    expect(delivery.log.filter((l) => l === `refused ${key}`)).toHaveLength(2);
  });

  it("gives up as Unavailable after 3 lost races", async () => {
    const delivery = memoryDeliveryStore();
    const slug = newDraftSlug();
    const key = deliveryKeys.draftIndex(SITE, slug);
    await updateDraftIndex(delivery.store, SITE, slug, () => ["a"]);
    let n = 0;
    delivery.hooks.beforePut = (k) => {
      if (k !== key) return;
      const current = delivery.objects.get(key)!;
      delivery.objects.set(key, { ...current, etag: `"moved${++n}"` });
    };
    await expect(
      updateDraftIndex(delivery.store, SITE, slug, (names) => [...names, "x"]),
    ).rejects.toBeInstanceOf(DeliveryUnavailableError);
    expect(n).toBe(3);
  });
});

describe("draft files", () => {
  it("parse the three operations and refuse anything else", () => {
    expect(parseDraftFile(setFile({ a: 1 }))).toEqual(setFile({ a: 1 }));
    expect(parseDraftFile(deleteFile())?.operation).toBe("delete");
    expect(
      parseDraftFile({ operation: "published", revision: R1, version: null }),
    ).toEqual({ operation: "published", revision: R1, version: null });
    expect(parseDraftFile({ operation: "set", data: [] })).toBeNull();
    expect(parseDraftFile({ operation: "set", data: {}, user: 1 })).toBeNull();
    expect(parseDraftFile({ operation: "move" })).toBeNull();
    expect(parseDraftFile(null)).toBeNull();
  });

  it("a malformed file fails the read", async () => {
    const delivery = memoryDeliveryStore();
    const slug = newDraftSlug();
    await updateDraftIndex(delivery.store, SITE, slug, () => ["a"]);
    await delivery.store.putJson(
      deliveryKeys.draftFile(SITE, slug, "a"),
      { set: {} },
      "",
    );
    await expect(readDraftState(delivery.store, SITE, slug)).rejects.toThrow(
      "malformed",
    );
  });
});

describe("draftToken", () => {
  it("moves with latest, the index or any existing file, and is 22 characters", async () => {
    const delivery = memoryDeliveryStore();
    const slug = newDraftSlug();
    await updateDraftIndex(delivery.store, SITE, slug, () => []);
    const empty = await readDraftState(delivery.store, SITE, slug);
    const t0 = draftToken(null, empty);
    expect(t0).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(draftToken(R1, empty)).not.toBe(t0);
    expect(draftToken(null, empty)).toBe(t0);
    await seedDraftFile(delivery.store, SITE, slug, "a", setFile({ a: 1 }));
    const one = await readDraftState(delivery.store, SITE, slug);
    const t1 = draftToken(null, one);
    expect(t1).not.toBe(t0);
    // An autosave of a listed name moves only its file: still a new token.
    const before = delivery.objects.get(
      deliveryKeys.draftIndex(SITE, slug),
    )!.etag;
    await seedDraftFile(delivery.store, SITE, slug, "a", setFile({ a: 2 }));
    expect(
      delivery.objects.get(deliveryKeys.draftIndex(SITE, slug))!.etag,
    ).toBe(before);
    expect(
      draftToken(null, await readDraftState(delivery.store, SITE, slug)),
    ).not.toBe(t1);
  });
});
