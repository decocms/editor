// The site's Durable Object (src/cms/site-object.ts) over an in-memory R2 and a real SQLite (bun:sqlite through the
// `SqlStorage` shape): Studio's routes with the drafts index, the lock per draft name, the owner, labels, and the purge.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { draftsTable, migrate, parseLabelPatch, type Sql } from "../../src/cms/drafts-table";
import { CmsSite, CTX_HEADER, hasWrites, lockName, type EditorContext } from "../../src/cms/site-object";
import { clearRevisionCache } from "../../src/cms/studio/cms-release";
import { clearSchemaCache } from "../../src/cms/studio/cms-storage";
import { fakeR2 } from "./fake-r2";

function sqlOf(db: Database): Sql {
  return {
    exec: (query, ...bindings) => ({ toArray: () => db.query(query).all(...(bindings as never[])) as never[] }),
  };
}

const ctx = (over: Partial<EditorContext> = {}): EditorContext => ({
  userId: "usr_ana",
  via: "cli",
  owner: "org_1",
  project: { id: "vir_1", metadata: { previewServerUrl: "https://preview.acme.com" } },
  domains: ["www.acme.com"],
  ...over,
});

let purges: string[] = [];
let purgeFails = false;
const realFetch = globalThis.fetch;
beforeEach(() => {
  clearRevisionCache();
  clearSchemaCache();
  purges = [];
  purgeFails = false;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("https://api.cloudflare.com/")) {
      purges.push(JSON.parse(String(init?.body)).files[0]);
      return purgeFails ? Response.json({ success: false }, { status: 500 }) : Response.json({ success: true });
    }
    return new Response("not found", { status: 404 }); // the delivery CDN: read R2 instead
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

function site(env: { purge?: boolean } = { purge: true }) {
  const r2 = fakeR2();
  const db = new Database(":memory:");
  const object = new CmsSite(
    { storage: { sql: sqlOf(db) } } as unknown as DurableObjectState,
    { DELIVERY: r2.bucket, ...(env.purge ? { CF_PURGE_API_TOKEN: "t", CF_DELIVERY_ZONE_ID: "z" } : {}) } as never,
  );
  const call = async (method: string, path: string, body?: unknown, c: EditorContext = ctx()) => {
    const res = await object.fetch(
      new Request(`https://cms-site/acme/${path}`, {
        method,
        headers: { [CTX_HEADER]: encodeURIComponent(JSON.stringify(c)), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      }),
    );
    return { status: res.status, body: (await res.json().catch(() => null)) as Record<string, any> };
  };
  const rpc = (draft: string, method: string, params: unknown = {}) => call("POST", `drafts/${encodeURIComponent(draft)}/rpc`, { jsonrpc: "2.0", id: 1, method, params });
  return { r2, db, object, call, rpc };
}

describe("drafts index", () => {
  test("create, list (with label and color), rename, delete", async () => {
    const t = site();
    const created = await t.call("POST", "drafts", { name: "ana-aa11bb22" });
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({ name: "ana-aa11bb22", createdBy: "usr_ana", via: "cli", created: true });
    expect(created.body.previewUrl).toStartWith("https://preview.acme.com/?__draft=");
    const again = await t.call("POST", "drafts", { name: "ana-aa11bb22" });
    expect(again.body).toMatchObject({ slug: created.body.slug, created: false });
    const renamed = await t.call("PATCH", "drafts/ana-aa11bb22", { label: "Black Friday", color: "teal" });
    expect(renamed.body).toMatchObject({ name: "ana-aa11bb22", label: "Black Friday", color: "teal" });
    expect((await t.call("PATCH", "drafts/ana-aa11bb22", { color: "green" })).status).toBe(400);
    expect((await t.call("PATCH", "drafts/nope", { label: "x" })).status).toBe(404);
    const list = await t.call("GET", "drafts");
    expect(list.body.drafts).toEqual([expect.objectContaining({ name: "ana-aa11bb22", slug: created.body.slug, label: "Black Friday", color: "teal" })]);
    expect((await t.call("DELETE", "drafts/ana-aa11bb22")).status).toBe(200);
    expect((await t.call("GET", "drafts")).body.drafts).toEqual([]);
  });

  test("two creates of one name at once get one row and one slug", async () => {
    const t = site();
    const [a, b] = await Promise.all([t.call("POST", "drafts", { name: "d" }), t.call("POST", "drafts", { name: "d" })]);
    expect(a.body.slug).toBe(b.body.slug);
    expect([a.body.created, b.body.created].sort()).toEqual([false, true]);
  });

  test("a create and a delete of one name run one after the other", async () => {
    const t = site();
    await t.call("POST", "drafts", { name: "d" });
    const [del, made] = await Promise.all([t.call("DELETE", "drafts/d"), t.call("POST", "drafts", { name: "d" })]);
    expect(del.status).toBe(200);
    expect(made.body.created).toBe(true);
    const rows = (await t.call("GET", "drafts")).body.drafts;
    expect(rows).toHaveLength(1);
    expect(rows[0].slug).toBe(made.body.slug);
  });

  test("another organization does not get the drafts: 409 site_owner_changed on a write", async () => {
    const t = site();
    await t.call("POST", "drafts", { name: "d" });
    const other = await t.call("POST", "drafts", { name: "e" }, ctx({ owner: "org_2" }));
    expect(other.status).toBe(409);
    expect(other.body.code).toBe("site_owner_changed");
    expect((await t.call("GET", "drafts")).body.drafts).toHaveLength(1);
  });
});

describe("publish and rollback", () => {
  test("refused with 503 hosted_delivery_unconfigured before any write when the purge is not configured", async () => {
    const t = site({ purge: false });
    await t.call("POST", "drafts", { name: "d" });
    await t.rpc("d", "blocks.apply", { set: { header: { t: 1 } }, ifMatch: { header: null } });
    const puts = t.r2.log.filter((l) => l.startsWith("put")).length;
    const res = await t.call("POST", "drafts/d/publish", {});
    expect(res.status).toBe(503);
    expect(res.body.code).toBe("hosted_delivery_unconfigured");
    expect(t.r2.log.filter((l) => l.startsWith("put")).length).toBe(puts);
    expect((await t.call("POST", "releases/x/rollback", {})).status).toBe(503);
  });

  test("publish writes previewHosts (union of the live hosts and the domains), purges latest.json, and up-to-date purges too", async () => {
    const t = site();
    await t.call("POST", "drafts", { name: "d" });
    await t.rpc("d", "blocks.apply", { set: { header: { t: 1 } }, ifMatch: { header: null } });
    const first = await t.call("POST", "drafts/d/publish", { message: "one" });
    expect(first.body).toMatchObject({ result: "published", previous: null });
    expect(first.body.purge).toBeUndefined();
    expect(purges).toEqual(["https://delivery.decocms.com/sites/acme/latest.json"]);
    const latest = JSON.parse(t.r2.objects.get("sites/acme/latest.json")!.text);
    expect(latest.previewHosts).toEqual(["127.0.0.1", "[::1]", "localhost", "preview.acme.com", "www.acme.com"]);
    // The next publish without the domains keeps every host the live release already has.
    await t.rpc("d", "blocks.apply", { set: { header: { t: 2 } }, ifMatch: { header: null } });
    await t.call("POST", "drafts/d/publish", {}, ctx({ domains: null }));
    expect(JSON.parse(t.r2.objects.get("sites/acme/latest.json")!.text).previewHosts).toContain("www.acme.com");
    purges = [];
    const same = await t.call("POST", "drafts/d/publish", {});
    expect(same.body.result).toBe("up-to-date");
    expect(purges).toHaveLength(1);
    // Rollback to the first release, recorded as the person, and purged.
    purges = [];
    const rolled = await t.call("POST", `releases/${first.body.revision}/rollback`, {});
    expect(rolled.body).toMatchObject({ result: "published" });
    expect(purges).toHaveLength(1);
  });

  test("a failed purge is in the answer (purge.ok false); the release is live anyway", async () => {
    const t = site();
    await t.call("POST", "drafts", { name: "d" });
    await t.rpc("d", "blocks.apply", { set: { header: { t: 1 } }, ifMatch: { header: null } });
    purgeFails = true;
    const res = await t.call("POST", "drafts/d/publish", {});
    expect(res.status).toBe(200);
    expect(res.body.result).toBe("published");
    expect(res.body.purge).toMatchObject({ ok: false });
    expect(purges).toHaveLength(2); // one attempt and one retry
  });

  test("two publishes of one draft at once: one publishes, the other finds nothing new", async () => {
    const t = site();
    await t.call("POST", "drafts", { name: "d" });
    await t.rpc("d", "blocks.apply", { set: { header: { t: 1 } }, ifMatch: { header: null } });
    const [a, b] = await Promise.all([t.call("POST", "drafts/d/publish", {}), t.call("POST", "drafts/d/publish", {})]);
    expect([a.body.result, b.body.result].sort()).toEqual(["published", "up-to-date"]);
  });

  test("a save during a publish waits for it, then lands in the emptied draft", async () => {
    const t = site();
    await t.call("POST", "drafts", { name: "d" });
    await t.rpc("d", "blocks.apply", { set: { header: { t: 1 } }, ifMatch: { header: null } });
    const [pub, save] = await Promise.all([t.call("POST", "drafts/d/publish", {}), t.rpc("d", "blocks.apply", { set: { footer: { t: 1 } }, ifMatch: { footer: null } })]);
    expect(pub.body.result).toBe("published");
    expect(save.body.error).toBeUndefined();
    const changes = await t.rpc("d", "changes.list");
    expect(Object.keys(changes.body.result.changes)).toEqual(["footer"]);
  });
});

describe("read-ahead", () => {
  test("a batch of pure reads runs without context and claims no owner; anything else is refused", async () => {
    const t = site();
    const ahead = (path: string, body: unknown) =>
      t.object.fetch(new Request(`https://cms-site/acme/${path}`, { method: "POST", headers: { "x-editor-read-ahead": "1", "content-type": "application/json" }, body: JSON.stringify(body) }));
    // No draft yet: the route's own 404.
    expect((await ahead("drafts/d/rpc", [{ jsonrpc: "2.0", id: 1, method: "cms.index" }])).status).toBe(404);
    await t.call("POST", "drafts", { name: "d" }, ctx({ owner: "org_1" }));
    const ok = await ahead("drafts/d/rpc", [{ jsonrpc: "2.0", id: 1, method: "cms.index" }, { jsonrpc: "2.0", id: 2, method: "changes.list" }]);
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as Array<{ result?: unknown }>).every((a) => a.result)).toBe(true);
    expect((await ahead("drafts/d/rpc", { jsonrpc: "2.0", id: 1, method: "blocks.apply", params: {} })).status).toBe(400);
    expect((await ahead("drafts/d/rpc", [{ jsonrpc: "2.0", id: 1, method: "cms.draft" }])).status).toBe(400);
    expect((await ahead("drafts/d/publish", [{ jsonrpc: "2.0", id: 1, method: "cms.index" }])).status).toBe(400);
    // Reads by GET: the list, a draft (no link: the Worker builds it), releases. A GET of anything else is refused.
    const get = (path: string) => t.object.fetch(new Request(`https://cms-site/acme/${path}`, { headers: { "x-editor-read-ahead": "1" } }));
    expect(((await (await get("drafts")).json()) as { drafts: Array<{ name: string }> }).drafts.map((d) => d.name)).toEqual(["d"]);
    const draft = (await (await get("drafts/d")).json()) as { name: string; previewUrl: string | null };
    expect(draft.name).toBe("d");
    expect(draft.previewUrl).toBeNull();
    expect((await get("releases")).status).toBe(200);
    expect((await get("drafts/d/rpc")).status).toBe(400);
    // The owner recorded by the real write is still org_1.
    expect((await t.call("POST", "drafts", { name: "e" }, ctx({ owner: "org_2" }))).status).toBe(409);
  });
});

describe("helpers", () => {
  test("lockName: writes of one draft share a queue; reads and read-only batches do not wait", () => {
    expect(lockName("POST", "/acme/drafts", '{"name":"d"}')).toBe("d");
    expect(lockName("DELETE", "/acme/drafts/a%2Fb", null)).toBe("a/b");
    expect(lockName("PATCH", "/acme/drafts/d", "{}")).toBe("d");
    expect(lockName("POST", "/acme/drafts/d/publish", "{}")).toBe("d");
    expect(lockName("POST", "/acme/drafts/d/rpc", '{"method":"blocks.apply"}')).toBe("d");
    expect(lockName("POST", "/acme/drafts/d/rpc", '[{"method":"cms.index"}]')).toBeNull();
    expect(lockName("GET", "/acme/drafts/d", null)).toBeNull();
    expect(lockName("POST", "/acme/releases/r/rollback", "{}")).toBeNull();
    expect(hasWrites('[{"method":"changes.discard"}]')).toBe(true);
  });

  test("parseLabelPatch takes a label (1-80) and/or a palette color, nothing else", () => {
    expect(parseLabelPatch({ label: " X " })).toEqual({ label: "X" });
    expect(parseLabelPatch({ color: "blue" })).toEqual({ color: "blue" });
    expect(parseLabelPatch({ label: "" })).toBeNull();
    expect(parseLabelPatch({ label: "x".repeat(81) })).toBeNull();
    expect(parseLabelPatch({ label: "x", via: "studio" })).toBeNull();
    expect(parseLabelPatch({})).toBeNull();
  });

  test("the drafts table: newest first, unknown via refused, owner kept", async () => {
    const db = new Database(":memory:");
    const sql = sqlOf(db);
    migrate(sql);
    let n = 0;
    const table = draftsTable(sql, () => new Date(Date.UTC(2026, 11, 4, 0, 0, n++)));
    await table.insertIfAbsent({ site: "acme", name: "a", slug: "s1", createdBy: "u", via: "cli" });
    await table.insertIfAbsent({ site: "acme", name: "b", slug: "s2", createdBy: "u", via: "studio-agent" });
    expect((await table.list("acme")).map((r) => r.name)).toEqual(["b", "a"]);
    await expect(table.insertIfAbsent({ site: "acme", name: "c", slug: "s3", createdBy: "u", via: "x" as never })).rejects.toThrow("invalid via");
    expect(table.claimOwner("org_1")).toBe(true);
    expect(table.claimOwner("org_1")).toBe(true);
    expect(table.claimOwner("org_2")).toBe(false);
    expect(await table.delete("acme", "a")).toBe(true);
    expect(await table.delete("acme", "a")).toBe(false);
  });
});
