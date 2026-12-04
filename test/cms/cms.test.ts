/**
 * Route tests of the hosted CMS API (`cms.ts`): today's gates in order,
 * `via` from the auth method, draft names with `/`, and schema push, which
 * only a project with the "Blocks v8 site" switch on takes and which never
 * writes the switch. Buckets and the drafts table are in memory.
 *
 * Vendored from decocms/studio cfb1d11 `apps/api/src/api/routes/cms.test.ts`. deco Editor: the gates are a stub
 * (see ./cms-test-app.ts), so the cases of Studio's gate order (plan, project scope, org block, API key allowlist,
 * `cmsPermission`) and of the removed routes (schema push, site tokens) are left out; the rest is unchanged.
 */

import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { clearRevisionCache } from "../../src/cms/studio/cms-release";
import { clearSchemaCache } from "../../src/cms/studio/cms-storage";
import { seedRelease } from "./cms-test-helpers";
import {
  DeliveryUnavailableError,
  deliveryKeys,
} from "../../src/cms/studio/delivery-store";
import { newRevisionId } from "../../src/cms/studio/revision-id";
import { cmsTestApp } from "./cms-test-app";

beforeEach(() => {
  clearRevisionCache();
  clearSchemaCache();
});

describe("gates, in today's order", () => {
  it("503 when the delivery bucket isn't configured, after the site check", async () => {
    const t = cmsTestApp({ configured: false });
    expect((await t.call("GET", "nope/drafts")).status).toBe(404);
    const res = await t.call("GET", "acme/drafts");
    expect(res.status).toBe(503);
    expect(res.body.code).toBe("hosted_delivery_unconfigured");
  });
});

describe("drafts", () => {
  it("creates idempotently, records via from the auth method, and resolves names with /", async () => {
    const t = cmsTestApp();
    t.as({ userId: "usr_ana", method: "mcpOAuth" });
    const created = await t.call("POST", "acme/drafts", {
      name: "threads/t-1",
      via: "studio",
    });
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({
      name: "threads/t-1",
      createdBy: "usr_ana",
      via: "cli",
      created: true,
    });
    // The draft index's key, at the draft token (22 base64url characters).
    expect(created.body.pointer).toMatch(
      new RegExp(
        `^delivery\\.decocms\\.com/sites/acme/drafts/${created.body.slug}/index\\.json@[A-Za-z0-9_-]{22}$`,
      ),
    );
    expect(created.body.previewUrl).toBe(
      `https://preview.acme.com/?__draft=${encodeURIComponent(created.body.pointer)}`,
    );
    t.as({ userId: "usr_bob", method: "apiKey" });
    const again = await t.call("POST", "acme/drafts", { name: "threads/t-1" });
    expect(again.body).toMatchObject({
      slug: created.body.slug,
      created: false,
      via: "cli",
    });
    const resolved = await t.call(
      "GET",
      `acme/drafts/${encodeURIComponent("threads/t-1")}`,
    );
    expect(resolved.status).toBe(200);
    expect(resolved.body.slug).toBe(created.body.slug);
    const list = await t.call("GET", "acme/drafts");
    expect(list.body.drafts.map((d: { name: string }) => d.name)).toEqual([
      "threads/t-1",
    ]);
  });

  it.each([
    [{ method: "session" as const }, "studio"],
    [{ method: "mcpOAuth" as const }, "cli"],
    [{ method: "apiKey" as const }, "token"],
    [{ method: "apiKey" as const, onBehalfOf: true }, "studio-agent"],
    [{ method: "studioJwt" as const }, "studio-agent"],
  ])("via for %j is %s", async (auth, via) => {
    const t = cmsTestApp();
    t.as({ userId: "u", ...auth });
    expect((await t.call("POST", "acme/drafts", { name: "d" })).body.via).toBe(
      via,
    );
  });

  it("refuses a bad name, and answers 404 for a draft that doesn't exist", async () => {
    const t = cmsTestApp();
    expect(
      (await t.call("POST", "acme/drafts", { name: "../x" })).body.code,
    ).toBe("invalid_draft_name");
    expect((await t.call("GET", "acme/drafts/missing")).body.code).toBe(
      "draft_not_found",
    );
    expect((await t.rpc("acme", "missing", "blocks.list")).status).toBe(404);
    expect(
      (await t.call("POST", "acme/drafts/missing/publish", {})).status,
    ).toBe(404);
    expect((await t.call("DELETE", "acme/drafts/missing")).status).toBe(404);
  });

  it("refuses a save without a precondition for every block it touches", async () => {
    const t = cmsTestApp();
    await t.call("POST", "acme/drafts", { name: "d" });
    const res = await t.rpc("acme", "d", "blocks.apply", { set: { a: {} } });
    expect(res.body.error.code).toBe(-32602);
  });
});

describe("rpc: cms.index and cms.blocks", () => {
  it("answers Studio's methods with the protocol's, in one batch, in order", async () => {
    const t = cmsTestApp();
    await t.call("POST", "acme/drafts", { name: "d" });
    const saved = await t.rpc("acme", "d", "blocks.apply", {
      set: { home: { __resolveType: "website/pages/Page.tsx", path: "/" } },
      ifMatch: { home: null },
    });
    expect(saved.body.error).toBeUndefined();
    const res = await t.call("POST", "acme/drafts/d/rpc", [
      { jsonrpc: "2.0", id: 1, method: "cms.index", params: {} },
      { jsonrpc: "2.0", id: 2, method: "schema.get", params: {} },
      { jsonrpc: "2.0", id: 3, method: "changes.list", params: {} },
      {
        jsonrpc: "2.0",
        id: 4,
        method: "cms.blocks",
        params: { names: ["home", "x"] },
      },
    ]);
    expect(res.status).toBe(200);
    expect(res.body.map((a: { id: number }) => a.id)).toEqual([1, 2, 3, 4]);
    expect(res.body[0].result.entries.home.meta).toEqual({
      type: "website/pages/Page.tsx",
      path: "/",
    });
    expect(res.body[0].result.draft.home.editor.userId).toBeDefined();
    expect(Object.keys(res.body[2].result.changes)).toEqual(["home"]);
    expect(res.body[3].result).toMatchObject({
      blocks: { home: { __resolveType: "website/pages/Page.tsx", path: "/" } },
      missing: ["x"],
    });
    const again = await t.rpc("acme", "d", "cms.index", {
      ifNoneMatch: res.body[0].result.revision,
    });
    expect(again.body.result).toEqual({
      notModified: true,
      revision: res.body[0].result.revision,
    });
    // The draft resource's pointer carries the same token.
    const draft = await t.call("GET", "acme/drafts/d");
    expect(draft.body.pointer.endsWith(`@${res.body[0].result.revision}`)).toBe(
      true,
    );
  });
});

describe("rpc: cms.draft", () => {
  it("answers the draft resource after the batch's save, as GET drafts/:name does", async () => {
    const t = cmsTestApp();
    await t.call("POST", "acme/drafts", { name: "d" });
    const before = await t.call("GET", "acme/drafts/d");
    const res = await t.call("POST", "acme/drafts/d/rpc", [
      {
        jsonrpc: "2.0",
        id: 1,
        method: "blocks.apply",
        params: {
          set: { home: { __resolveType: "website/pages/Page.tsx", path: "/" } },
          ifMatch: { home: null },
        },
      },
      { jsonrpc: "2.0", id: 2, method: "changes.list", params: {} },
      { jsonrpc: "2.0", id: 3, method: "cms.draft", params: {} },
    ]);
    expect(res.status).toBe(200);
    expect(res.body[0].error).toBeUndefined();
    expect(Object.keys(res.body[1].result.changes)).toEqual(["home"]);
    const after = await t.call("GET", "acme/drafts/d");
    expect(res.body[2].result).toEqual(after.body);
    expect(res.body[2].result.pointer).not.toBe(before.body.pointer);
  });

  it("refuses params it doesn't know", async () => {
    const t = cmsTestApp();
    await t.call("POST", "acme/drafts", { name: "d" });
    const res = await t.rpc("acme", "d", "cms.draft", { x: 1 });
    expect(res.body.error.code).toBe(-32602);
  });
});

describe("codes for the other failures (§4.3)", () => {
  it("500 malformed for a delivery object this Studio didn't write", async () => {
    const t = cmsTestApp();
    const [r1, r2] = [1, 2].map((n) =>
      newRevisionId(Date.parse("2026-11-01T00:00:00.000Z") + n),
    ) as [string, string];
    for (const id of [r1, r2])
      await seedRelease(t.delivery.store, "acme", id, { a: { id } });
    // An index the valid latest.json's history names: real corruption.
    t.delivery.objects.set(deliveryKeys.revisionIndex("acme", r1), {
      text: "{not json",
      etag: '"x"',
      cacheControl: "",
    });
    const res = await t.call("POST", `acme/releases/${r1}/rollback`, {});
    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      error: `sites/acme/revisions/${r1}/index.json is malformed`,
      code: "malformed",
    });
  });

});

describe("a malformed latest.json is no release yet", () => {
  /** latest.json from before content-addressed revisions (a 40-hex SHA). */
  function malformed(t: ReturnType<typeof cmsTestApp>) {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    t.delivery.objects.set(`sites/acme/revisions/${sha}.json`, {
      text: '{"home":{}}',
      etag: '"sha"',
      cacheControl: "",
    });
    t.delivery.objects.set(deliveryKeys.latest("acme"), {
      text: JSON.stringify({ revision: sha, sequence: 3, blocks: {} }),
      etag: '"old"',
      cacheControl: "",
    });
  }

  /** A save, then cms.index and the draft's pointer token. */
  async function saveAndRead(t: ReturnType<typeof cmsTestApp>) {
    await t.call("POST", "acme/drafts", { name: "d" });
    const saved = await t.rpc("acme", "d", "blocks.apply", {
      set: { home: { __resolveType: "website/pages/Page.tsx", path: "/" } },
      ifMatch: { home: null },
    });
    expect(saved.body.error).toBeUndefined();
    const index = await t.rpc("acme", "d", "cms.index", {});
    const draft = await t.call("GET", "acme/drafts/d");
    return { index: index.body.result, pointer: draft.body.pointer };
  }

  let warn: ReturnType<typeof spyOn>;
  beforeEach(() => {
    warn = spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => warn.mockRestore());

  it("drafts, saves, the index and the token answer as on a fresh site", async () => {
    const t = cmsTestApp();
    malformed(t);
    const fresh = cmsTestApp();
    const over = await saveAndRead(t);
    const clean = await saveAndRead(fresh);
    expect(Object.keys(over.index.entries)).toEqual(["home"]);
    expect(over.index.revision).toBe(clean.index.revision);
    expect(over.pointer.endsWith(`@${over.index.revision}`)).toBe(true);
    expect(warn).toHaveBeenCalledWith(
      "cms: latest.json is malformed; read as no release yet",
      expect.objectContaining({ site: "acme", why: "revision is not an id" }),
    );
  });

  it("releases list none; a publish replaces it as the site's first release", async () => {
    const t = cmsTestApp();
    malformed(t);
    const before = await t.call("GET", "acme/releases");
    expect(before.status).toBe(200);
    expect(before.body).toEqual({
      live: null,
      revisions: [],
      nextCursor: null,
    });
    await saveAndRead(t);
    const published = await t.call("POST", "acme/drafts/d/publish", {});
    expect(published.status).toBe(200);
    expect(published.body).toMatchObject({
      result: "published",
      previous: null,
    });
    const after = await t.call("GET", "acme/releases");
    expect(after.body.live).toBe(published.body.revision);
    expect(after.body.revisions).toEqual([
      expect.objectContaining({
        id: published.body.revision,
        status: "current",
      }),
    ]);
    const latest = JSON.parse(
      t.delivery.objects.get(deliveryKeys.latest("acme"))!.text,
    );
    // Past the malformed object's own sequence (3).
    expect(latest).toMatchObject({
      revision: published.body.revision,
      sequence: 4,
    });
  });
  it("a rollback replaces it: the target is live, recorded as made current", async () => {
    const t = cmsTestApp();
    const target = newRevisionId(Date.parse("2026-11-01T00:00:00.000Z"));
    await seedRelease(
      t.delivery.store,
      "acme",
      target,
      { a: { id: "a" } },
      { message: "Summer sale" },
    );
    malformed(t);
    const res = await t.call("POST", `acme/releases/${target}/rollback`, {});
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ result: "published", previous: null });
    const id = res.body.revision as string;
    const latest = JSON.parse(
      t.delivery.objects.get(deliveryKeys.latest("acme"))!.text,
    );
    // Past both the target's sequence (1) and the malformed object's (3).
    expect(latest).toMatchObject({ revision: id, sequence: 4 });
    const after = await t.call("GET", "acme/releases");
    expect(after.body.live).toBe(id);
    expect(after.body.revisions[0]).toMatchObject({
      id,
      status: "current",
      meta: expect.objectContaining({
        reapplyOf: target,
        previous: null,
        message: "Made current: Summer sale",
      }),
    });
  });

  it("a rollback over it to a malformed target index is still 500 malformed", async () => {
    const t = cmsTestApp();
    const target = newRevisionId(Date.parse("2026-11-01T00:00:00.000Z"));
    await seedRelease(t.delivery.store, "acme", target, { a: { id: "a" } });
    malformed(t);
    t.delivery.objects.set(deliveryKeys.revisionIndex("acme", target), {
      text: "{not json",
      etag: '"x"',
      cacheControl: "",
    });
    const res = await t.call("POST", `acme/releases/${target}/rollback`, {});
    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      error: `sites/acme/revisions/${target}/index.json is malformed`,
      code: "malformed",
    });
  });
});

describe("releases and rollback", () => {
  it("refuses a malformed revision id or cursor", async () => {
    const t = cmsTestApp();
    expect(
      (await t.call("POST", "acme/releases/abc/rollback", {})).body.code,
    ).toBe("revision_not_found");
    expect((await t.call("GET", "acme/releases?cursor=zzz")).status).toBe(400);
  });

  it("an unparseable meta.json is a broken row; a rollback to it is 500 malformed, past it works", async () => {
    const t = cmsTestApp();
    const [r1, r2, r3] = [1, 2, 3].map((n) =>
      newRevisionId(Date.parse("2026-11-01T00:00:00.000Z") + n),
    ) as [string, string, string];
    for (const id of [r1, r2, r3])
      await seedRelease(t.delivery.store, "acme", id, { a: { id } });
    t.delivery.objects.set(deliveryKeys.revisionMeta("acme", r2), {
      text: "{nope",
      etag: '"x"',
      cacheControl: "",
    });
    const res = await t.call("GET", "acme/releases");
    expect(res.status).toBe(200);
    expect(res.body.revisions).toEqual([
      expect.objectContaining({ id: r3, status: "current" }),
      { id: r2, status: "unreadable" },
      expect.objectContaining({ id: r1, status: "listed" }),
    ]);
    const broken = await t.call("POST", `acme/releases/${r2}/rollback`, {});
    expect(broken.status).toBe(500);
    expect(broken.body.code).toBe("malformed");
    const rolled = await t.call("POST", `acme/releases/${r1}/rollback`, {});
    expect(rolled.status).toBe(200);
    expect(rolled.body).toMatchObject({ result: "published", previous: r3 });
  });

  it("409 not_published for a rollback before the site's first publish", async () => {
    const t = cmsTestApp();
    const r1 = newRevisionId(Date.parse("2026-11-01T00:00:00.000Z"));
    await seedRelease(t.delivery.store, "acme", r1, { a: {} });
    t.delivery.objects.delete(deliveryKeys.latest("acme"));
    const res = await t.call("POST", `acme/releases/${r1}/rollback`, {});
    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      error: "The site has no published release yet; publish a draft first",
      code: "not_published",
    });
    expect(t.delivery.objects.has(deliveryKeys.latest("acme"))).toBe(false);
  });

  it("a meta.json GET failing (R2 5xx) is 503 unavailable, not a broken row", async () => {
    const t = cmsTestApp();
    const r1 = newRevisionId(Date.parse("2026-11-01T00:00:00.000Z"));
    await seedRelease(t.delivery.store, "acme", r1, { a: {} });
    const key = deliveryKeys.revisionMeta("acme", r1);
    const get = t.delivery.store.get.bind(t.delivery.store);
    t.delivery.store.get = (async (k: string, options?: unknown) => {
      if (k === key) throw new DeliveryUnavailableError(k, new Error("503"));
      return (get as (k: string, o?: unknown) => ReturnType<typeof get>)(
        k,
        options,
      );
    }) as typeof t.delivery.store.get;
    const res = await t.call("GET", "acme/releases");
    expect(res.status).toBe(503);
    expect(res.body.code).toBe("unavailable");
  });
});


