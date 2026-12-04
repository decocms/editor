/**
 * Vendored from decocms/studio cfb1d11 `apps/api/src/api/routes/cms-lifecycle.test.ts`. deco Editor: no GitHub module
 * to switch off, and the schema is put in the bucket directly (the schema push route stays Studio's). The rest is
 * unchanged.
 *
 * Condition 1 of the design: no GitHub call in any content operation. The
 * whole lifecycle — site setup (schema push), opening the editor, saving, a
 * conflict, undo, publish, history, rollback, draft list and discard — runs
 * through the hosted CMS routes with every function of `@/git-providers`
 * (and the repo-content readers) set to throw.
 */

import { beforeAll, describe, expect, it } from "bun:test";
import { blockVersion } from "../../src/cms/studio/block-version";
import { clearRevisionCache } from "../../src/cms/studio/cms-release";
import { CACHE_SCHEMA, deliveryKeys } from "../../src/cms/studio/delivery-store";
import { cmsTestApp } from "./cms-test-app";
import { SCHEMA_TEXT } from "./hosted-test-helpers";

beforeAll(() => clearRevisionCache());

describe("the hosted CMS lifecycle with GitHub off", () => {
  it("runs end to end without one GitHub call", async () => {
    const t = cmsTestApp();
    const draft = "threads/t-42";

    // Site setup: CI pushes the schema.
    await t.delivery.store.putText(deliveryKeys.schema("acme"), SCHEMA_TEXT, CACHE_SCHEMA);

    // Opening the editor: its draft, the form schema, the blocks.
    const opened = await t.call("POST", "acme/drafts", { name: draft });
    expect(opened.status).toBe(200);
    expect(
      (await t.rpc("acme", draft, "schema.get")).body.result.schema,
    ).toBeTruthy();
    expect(
      (await t.rpc("acme", draft, "blocks.list")).body.result.blocks,
    ).toEqual({});

    // Ana saves; Bob, on a stale copy, gets a conflict naming Ana.
    t.as({ userId: "usr_ana", method: "session" });
    const saved = await t.rpc("acme", draft, "blocks.apply", {
      set: { header: { title: "Black Friday" }, footer: { t: 1 } },
      ifMatch: { header: null, footer: null },
    });
    expect(saved.body.result.versions.header).toBe(
      blockVersion({ title: "Black Friday" }),
    );
    t.as({ userId: "usr_bob", method: "mcpOAuth" });
    const conflict = await t.rpc("acme", draft, "blocks.apply", {
      set: { header: { title: "Mine" } },
      ifMatch: { header: null },
    });
    expect(conflict.body.error.code).toBe(-32002);
    expect(conflict.body.error.data.draft.header).toMatchObject({
      block: { title: "Black Friday" },
      editor: { userId: "usr_ana" },
    });

    // Undo a block (changes.discard), then publish.
    const listed = await t.rpc("acme", draft, "changes.list");
    expect(Object.keys(listed.body.result.changes).sort()).toEqual([
      "footer",
      "header",
    ]);
    expect(
      (await t.rpc("acme", draft, "changes.discard", { names: ["footer"] }))
        .body.error,
    ).toBeUndefined();
    const published = await t.call(
      "POST",
      `acme/drafts/${encodeURIComponent(draft)}/publish`,
      {
        message: "Black Friday",
      },
    );
    expect(published.body).toMatchObject({
      result: "published",
      previous: null,
      draftEmptied: true,
    });
    const first = published.body.revision as string;

    // A second publish, then history and a rollback to the first.
    await t.rpc("acme", draft, "blocks.apply", {
      set: { header: { title: "Cyber Monday" } },
      ifMatch: { header: null },
    });
    // deco Editor: a revision id sorts by its millisecond; two publishes in the same one list in either order (a flake
    // of Studio's test too).
    await new Promise((r) => setTimeout(r, 2));
    const second = await t.call(
      "POST",
      `acme/drafts/${encodeURIComponent(draft)}/publish`,
      {},
    );
    expect(second.body).toMatchObject({ result: "published", previous: first });
    const releases = await t.call("GET", "acme/releases");
    expect(
      releases.body.revisions.map((r: { status: string }) => r.status),
    ).toEqual(["current", "listed"]);
    expect(releases.body.revisions[0].meta).toMatchObject({
      via: "cli",
      author: "usr_bob",
    });
    const rolled = await t.call("POST", `acme/releases/${first}/rollback`, {});
    expect(rolled.body).toMatchObject({
      result: "published",
      previous: second.body.revision,
    });
    expect(
      (await t.rpc("acme", draft, "blocks.list")).body.result.blocks,
    ).toEqual({
      header: { title: "Black Friday" },
    });

    // Drafts list and discard.
    expect((await t.call("GET", "acme/drafts")).body.drafts).toHaveLength(1);
    expect(
      (await t.call("DELETE", `acme/drafts/${encodeURIComponent(draft)}`))
        .status,
    ).toBe(200);
    expect((await t.call("GET", "acme/drafts")).body.drafts).toHaveLength(0);

  });
});
