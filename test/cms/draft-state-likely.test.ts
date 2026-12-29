// `readDraftState` with `likely` names (src/cms/studio/cms-drafts.ts, an editor addition): the files of the names the
// caller expects are read together with the index, and the answer is the one the plain read gives, whatever the
// guess: right, short, long, wrong, or with a failed or malformed read of a name the index does or does not list.
import { describe, expect, it } from "bun:test";
import { readDraftState, updateDraftIndex } from "../../src/cms/studio/cms-drafts";
import { DeliveryUnavailableError, deliveryKeys, newDraftSlug } from "../../src/cms/studio/delivery-store";
import { seedDraftFile, setFile } from "./cms-test-helpers";
import { memoryDeliveryStore } from "./hosted-test-helpers";

const SITE = "acme";

async function draft(names: string[], extra: string[] = []) {
  const delivery = memoryDeliveryStore();
  const slug = newDraftSlug();
  await updateDraftIndex(delivery.store, SITE, slug, () => names);
  for (const name of [...names, ...extra]) await seedDraftFile(delivery.store, SITE, slug, name, setFile({ name }));
  delivery.reads.length = 0;
  return { delivery, slug };
}

const plain = (t: Awaited<ReturnType<typeof draft>>) => readDraftState(t.delivery.store, SITE, t.slug);
const likely = (t: Awaited<ReturnType<typeof draft>>, names: string[] | null) => readDraftState(t.delivery.store, SITE, t.slug, names);
/** As compared: the index, and the files in their order. */
const shape = (s: Awaited<ReturnType<typeof plain>>) => ({ index: s.index, files: [...s.files.entries()] });

describe("readDraftState with likely names", () => {
  const guesses: Array<[string, string[] | null]> = [
    ["none", null],
    ["empty", []],
    ["right", ["a", "b", "c"]],
    ["right, out of order and repeated", ["c", "a", "b", "a"]],
    ["short", ["a"]],
    ["long (a name the index does not list, with a file)", ["a", "b", "c", "gone"]],
    ["long (a name with no file)", ["a", "b", "c", "never"]],
    ["wrong", ["x", "y"]],
  ];
  for (const [label, names] of guesses) {
    it(`the plain read's answer: ${label}`, async () => {
      const t = await draft(["a", "b", "c"], ["gone"]);
      expect(shape(await likely(t, names))).toEqual(shape(await plain(t)));
    });
  }

  it("a right guess reads the index and the files at once; a short one reads the rest after the index", async () => {
    const t = await draft(["a", "b"]);
    const started: string[] = [];
    let inFlight = 0;
    let most = 0;
    const get = t.delivery.store.get.bind(t.delivery.store);
    t.delivery.store.get = (async (key: string, options?: never) => {
      started.push(key.split("/").at(-1)!);
      most = Math.max(most, ++inFlight);
      await new Promise((r) => setTimeout(r, 2));
      inFlight--;
      return get(key, options as never);
    }) as typeof t.delivery.store.get;
    await likely(t, ["a", "b"]);
    expect(most).toBe(3);
    started.length = 0;
    most = 0;
    await likely(t, ["a"]);
    expect(started).toEqual(["a.json", "index.json", "b.json"]);
    expect(most).toBe(2);
  });

  it("a missing index: no names, the guessed reads dropped", async () => {
    const delivery = memoryDeliveryStore();
    const slug = newDraftSlug();
    await delivery.store.putJson(deliveryKeys.draftFile(SITE, slug, "a"), setFile({ a: 1 }), "");
    expect(delivery.objects.has(deliveryKeys.draftIndex(SITE, slug))).toBe(false);
    const state = await readDraftState(delivery.store, SITE, slug, ["a"]);
    expect(state).toEqual({ index: { names: [], etag: null }, files: new Map() });
  });

  it("a malformed or failed read of a listed name throws as the plain read does; of an unlisted name it is dropped", async () => {
    const t = await draft(["a", "b"]);
    await t.delivery.store.putJson(deliveryKeys.draftFile(SITE, t.slug, "b"), { set: {} }, "");
    await expect(plain(t)).rejects.toThrow("malformed");
    await expect(likely(t, ["a", "b"])).rejects.toThrow("malformed");

    const u = await draft(["a"]);
    await u.delivery.store.putJson(deliveryKeys.draftFile(SITE, u.slug, "z"), { set: {} }, "");
    expect(shape(await likely(u, ["a", "z"]))).toEqual(shape(await plain(u)));

    const v = await draft(["a", "b"]);
    v.delivery.hooks.beforeGet = (key) => {
      if (key.endsWith("/b.json") || key.endsWith("/x.json")) throw new DeliveryUnavailableError(key, new Error("R2 down"));
    };
    await expect(likely(v, ["a", "b"])).rejects.toBeInstanceOf(DeliveryUnavailableError);
    await expect(likely(v, ["a"])).rejects.toBeInstanceOf(DeliveryUnavailableError); // b read after the index: fails there
    v.delivery.hooks.beforeGet = (key) => {
      if (key.endsWith("/x.json")) throw new DeliveryUnavailableError(key, new Error("R2 down"));
    };
    expect(shape(await likely(v, ["a", "b", "x"]))).toEqual(shape(await plain(v)));
  });

  it("a failed index read throws its error, as the plain read does", async () => {
    const t = await draft(["a"]);
    t.delivery.hooks.beforeGet = (key) => {
      if (key.endsWith("/index.json")) throw new DeliveryUnavailableError(key, new Error("R2 down"));
    };
    await expect(likely(t, ["a"])).rejects.toBeInstanceOf(DeliveryUnavailableError);
    await expect(plain(t)).rejects.toBeInstanceOf(DeliveryUnavailableError);
  });
});
