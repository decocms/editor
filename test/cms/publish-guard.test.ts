// Two drafts that change the same block: the second publish must not overwrite the first one's change unseen, and a
// save built on a live version that another publish replaced must not land as if nothing happened.
import { beforeAll, describe, expect, it } from "bun:test";
import { blockVersion } from "../../src/cms/studio/block-version";
import { clearRevisionCache } from "../../src/cms/studio/cms-release";
import { cmsTestApp } from "./cms-test-app";

beforeAll(() => clearRevisionCache());

const enc = encodeURIComponent;

/** A site whose live header is `{ title: "v0" }`, and two drafts A and B. */
async function setup() {
  const t = cmsTestApp();
  for (const d of ["seed", "a", "b"]) await t.call("POST", "acme/drafts", { name: d });
  await t.rpc("acme", "seed", "blocks.apply", { set: { header: { title: "v0" }, footer: { t: 0 } }, ifMatch: { header: null, footer: null } });
  expect((await t.call("POST", "acme/drafts/seed/publish", {})).body.result).toBe("published");
  const publish = (d: string) => t.call("POST", `acme/drafts/${enc(d)}/publish`, {});
  return { t, publish };
}

describe("publish guard", () => {
  it("refuses a publish that would overwrite a block another draft published since", async () => {
    const { t, publish } = await setup();
    // Both drafts change the header, from v0.
    await t.rpc("acme", "a", "blocks.apply", { set: { header: { title: "from A" } }, ifMatch: { header: null } });
    await t.rpc("acme", "b", "blocks.apply", { set: { header: { title: "from B" }, footer: { t: 2 } }, ifMatch: { header: null, footer: null } });
    expect((await publish("a")).body.result).toBe("published");

    const refused = await publish("b");
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("publish_conflict");
    const [c] = refused.body.data.conflicts;
    expect(c).toMatchObject({
      name: "header",
      base: blockVersion({ title: "v0" }),
      live: blockVersion({ title: "from A" }),
      baseBlock: { title: "v0" },
      mine: { title: "from B" },
      theirs: { title: "from A" },
    });
    expect(refused.body.data.conflicts).toHaveLength(1);
    // Nothing of B went live: A's header stays.
    expect((await t.rpc("acme", "seed", "blocks.list")).body.result.blocks.header).toEqual({ title: "from A" });

    // Keep mine: B saves its header again, built on live's version now; then the publish goes through.
    const kept = await t.rpc("acme", "b", "blocks.apply", {
      set: { header: { title: "from B" } },
      ifMatch: { header: blockVersion({ title: "from B" }) },
      ifLive: { header: blockVersion({ title: "from A" }) },
    });
    expect(kept.body.error).toBeUndefined();
    expect((await publish("b")).body.result).toBe("published");
    expect((await t.rpc("acme", "seed", "blocks.list")).body.result.blocks).toMatchObject({ header: { title: "from B" }, footer: { t: 2 } });
  });

  it("takes live when the draft discards its copy", async () => {
    const { t, publish } = await setup();
    await t.rpc("acme", "a", "blocks.apply", { set: { header: { title: "from A" } }, ifMatch: { header: null } });
    await t.rpc("acme", "b", "blocks.apply", { set: { header: { title: "from B" } }, ifMatch: { header: null } });
    await publish("a");
    expect((await publish("b")).status).toBe(409);
    await t.rpc("acme", "b", "changes.discard", { names: ["header"] });
    expect((await publish("b")).body.result).toBe("up-to-date");
    expect((await t.rpc("acme", "seed", "blocks.list")).body.result.blocks.header).toEqual({ title: "from A" });
  });

  it("refuses a delete of a block that live changed since", async () => {
    const { t, publish } = await setup();
    await t.rpc("acme", "b", "blocks.apply", { delete: ["header"], ifMatch: { header: null } });
    await t.rpc("acme", "a", "blocks.apply", { set: { header: { title: "from A" } }, ifMatch: { header: null } });
    await publish("a");
    const refused = await publish("b");
    expect(refused.body.data?.conflicts?.[0]).toMatchObject({ name: "header", live: blockVersion({ title: "from A" }), draftVersion: "tombstone" });
  });

  it("publishes when the other draft's publish made live equal to this draft's copy", async () => {
    const { t, publish } = await setup();
    await t.rpc("acme", "a", "blocks.apply", { set: { header: { title: "same" } }, ifMatch: { header: null } });
    await t.rpc("acme", "b", "blocks.apply", { set: { header: { title: "same" } }, ifMatch: { header: null } });
    await publish("a");
    expect((await publish("b")).status).toBe(200);
  });

  it("refuses a save built on a live version that another publish replaced", async () => {
    const { t, publish } = await setup();
    const v0 = blockVersion({ title: "v0" });
    await t.rpc("acme", "a", "blocks.apply", { set: { header: { title: "from A" } }, ifMatch: { header: null } });
    await publish("a");
    // B read the header at v0 (not in B's draft), then saves.
    const refused = await t.rpc("acme", "b", "blocks.apply", { set: { header: { title: "from B" } }, ifMatch: { header: null }, ifLive: { header: v0 } });
    expect(refused.body.error?.code).toBe(-32002);
    expect(refused.body.error.data.live.header).toEqual({ version: blockVersion({ title: "from A" }), block: { title: "from A" } });
    expect((await t.rpc("acme", "b", "changes.list")).body.result.changes).toEqual({});
    // Built on the live version now: it lands, and publishes.
    const ok = await t.rpc("acme", "b", "blocks.apply", { set: { header: { title: "merged" } }, ifMatch: { header: null }, ifLive: { header: blockVersion({ title: "from A" }) } });
    expect(ok.body.error).toBeUndefined();
    expect((await publish("b")).body.result).toBe("published");
  });

  it("refuses a malformed ifLive", async () => {
    const { t } = await setup();
    const r = await t.rpc("acme", "b", "blocks.apply", { set: { header: { title: "x" } }, ifMatch: { header: null }, ifLive: { header: 3 } });
    expect(r.body.error?.code).toBe(-32602);
  });
  it("two drafts that change different blocks both publish, and both changes are live", async () => {
    const { t, publish } = await setup();
    await t.rpc("acme", "a", "blocks.apply", { set: { header: { title: "from A" } }, ifMatch: { header: null } });
    await t.rpc("acme", "b", "blocks.apply", { set: { footer: { t: "from B" } }, ifMatch: { footer: null } });
    expect((await publish("a")).body.result).toBe("published");
    const second = await publish("b");
    expect(second.status).toBe(200);
    expect(second.body.result).toBe("published");
    expect((await t.rpc("acme", "seed", "blocks.list")).body.result.blocks).toMatchObject({ header: { title: "from A" }, footer: { t: "from B" } });
  });
});
