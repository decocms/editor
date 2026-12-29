// The site's Durable Object (src/cms/site-object.ts) over an in-memory R2 and a real SQLite (bun:sqlite through the
// `SqlStorage` shape): Studio's routes with the drafts index, the lock per draft name, the owner, labels, the site's
// settings (imported once, then the editor's), and the purge.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { draftsTable, migrate, parseLabelPatch, type Sql } from "../../src/cms/drafts-table";
import { CmsSite, CTX_HEADER, hasWrites, lockName, RPC_JOB_HEADER, trustedHosts, type EditorContext } from "../../src/cms/site-object";
import { clearRevisionCache } from "../../src/cms/studio/cms-release";
import { clearSchemaCache } from "../../src/cms/studio/cms-storage";
import { createR2DeliveryStore } from "../../src/cms/r2-store";
import { seedRelease } from "./cms-test-helpers";
import { fakeR2 } from "./fake-r2";

function sqlOf(db: Database): Sql {
  return {
    exec: (query, ...bindings) => ({ toArray: () => db.query(query).all(...(bindings as never[])) as never[] }),
  };
}

const ctx = (over: Partial<EditorContext> = {}): EditorContext => ({
  userId: "usr_ana",
  via: "cli",
  owner: { id: "org_1", slug: "acme-org" },
  projectId: "vir_1",
  seed: { previewServerUrl: "https://preview.acme.com", productionUrl: "https://www.acme.com", fastPreviewInPlace: false },
  settingsWriter: true,
  ...over,
});
const other = { id: "org_2", slug: "other-org" };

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
  const call = async (method: string, path: string, body?: unknown, c: EditorContext = ctx(), siteName = "acme") => {
    const res = await object.fetch(
      new Request(`https://cms-site/${siteName}/${path}`, {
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

  test("a draft's own preview address: the draft routes answer its previewUrl, null resets it to the site's", async () => {
    const t = site();
    await t.call("POST", "drafts", { name: "feature/x" });
    const set = await t.call("PATCH", "drafts/feature%2Fx", { previewServerUrl: "https://pr-928.acme.vercel.app/some/path" });
    expect(set.body).toMatchObject({ name: "feature/x", previewServerUrl: "https://pr-928.acme.vercel.app" });
    const got = await t.call("GET", "drafts/feature%2Fx");
    expect(got.body.previewUrl).toStartWith("https://pr-928.acme.vercel.app/?__draft=");
    expect(got.body.previewServerUrl).toBe("https://pr-928.acme.vercel.app");
    // `cms.draft` in the batch the editor already sends: the same resolved address, no other call.
    const inBatch = await t.rpc("feature/x", "cms.draft");
    expect(inBatch.body.result.previewUrl).toStartWith("https://pr-928.acme.vercel.app/?__draft=");
    expect((await t.call("GET", "drafts")).body.drafts[0].previewServerUrl).toBe("https://pr-928.acme.vercel.app");
    // A label change keeps the address; null resets it.
    expect((await t.call("PATCH", "drafts/feature%2Fx", { label: "PR 928" })).body.previewServerUrl).toBe("https://pr-928.acme.vercel.app");
    expect((await t.call("PATCH", "drafts/feature%2Fx", { previewServerUrl: null })).body.previewServerUrl).toBeNull();
    expect((await t.call("GET", "drafts/feature%2Fx")).body.previewUrl).toStartWith("https://preview.acme.com/?__draft=");
    expect((await t.call("PATCH", "drafts/feature%2Fx", { previewServerUrl: "ftp://x" })).status).toBe(400);
  });

  test("a draft's own schema: schema.get reads only the draft's key, the site and other drafts keep the site's", async () => {
    const t = site();
    await t.r2.bucket.put("sites/acme/schema.json", JSON.stringify({ blocksMajor: 8, v: "main" }));
    await t.call("POST", "drafts", { name: "pr" });
    await t.call("POST", "drafts", { name: "other" });
    expect((await t.call("PUT", "drafts/nope/schema", { v: 1 })).status).toBe(404);
    expect((await t.call("PUT", "drafts/pr/schema", [1])).status).toBe(400);
    const pushed = await t.call("PUT", "drafts/pr/schema", { blocksMajor: 8, v: "pr" });
    expect(pushed.body).toMatchObject({ blocksMajor: 8, draft: "pr" });
    expect(JSON.parse(t.r2.objects.get("sites/acme/schema.json")!.text).v).toBe("main");
    t.r2.log.length = 0;
    const own = await t.rpc("pr", "schema.get");
    expect(own.body.result.schema.v).toBe("pr");
    const schemaReads = t.r2.log.filter((l) => l.startsWith("get") && l.includes("schema"));
    expect(schemaReads).toEqual([expect.stringContaining("sites/acme/draft-schemas/")]);
    t.r2.log.length = 0;
    expect((await t.rpc("other", "schema.get")).body.result.schema.v).toBe("main");
    expect(t.r2.log.filter((l) => l.startsWith("get") && l.includes("schema"))).toEqual(["get sites/acme/schema.json"]);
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

  test("another organization neither writes nor reads the drafts: 409 site_owner_changed", async () => {
    const t = site();
    await t.call("POST", "drafts", { name: "d" });
    const write = await t.call("POST", "drafts", { name: "e" }, ctx({ owner: other }));
    expect(write.status).toBe(409);
    expect(write.body.code).toBe("site_owner_changed");
    for (const path of ["drafts", "drafts/d", "releases", "settings"]) {
      expect((await t.call("GET", path, undefined, ctx({ owner: other }))).status).toBe(409);
    }
    expect((await t.call("GET", "drafts")).body.drafts).toHaveLength(1);
  });

  test("a read does not claim the site; the first write does", async () => {
    const t = site();
    expect((await t.call("GET", "drafts", undefined, ctx({ owner: other }))).status).toBe(200);
    await t.call("POST", "drafts", { name: "d" });
    expect((await t.call("GET", "drafts", undefined, ctx({ owner: other }))).status).toBe(409);
  });

  const owner = (t: ReturnType<typeof site>) => (t.db.query(`SELECT value FROM meta WHERE key = 'owner_org'`).get() as { value: string } | null)?.value;

  test("the first write records a typed owner (id:<org id>) and the project", async () => {
    const t = site();
    await t.call("POST", "drafts", { name: "d" });
    expect(owner(t)).toBe("id:org_1");
    expect(t.db.query(`SELECT value FROM meta WHERE key = 'owner_project'`).get()).toEqual({ value: "vir_1" });
  });

  test("an untyped owner equal to the org id (before typing) is typed on a write", async () => {
    const t = site();
    t.db.query(`INSERT INTO meta (key, value) VALUES ('owner_org', 'org_1')`).run();
    expect((await t.call("GET", "drafts")).status).toBe(200);
    expect(owner(t)).toBe("org_1");
    await t.call("POST", "drafts", { name: "d" });
    expect(owner(t)).toBe("id:org_1");
    expect((await t.call("GET", "drafts", undefined, ctx({ owner: other }))).status).toBe(409);
  });

  test("an owner recorded by slug: reads pass, only a write upgrades it to the id (case-insensitive slug)", async () => {
    for (const legacy of ["acme-org", "slug:acme-org", "Acme-Org"]) {
      const t = site();
      t.db.query(`INSERT INTO meta (key, value) VALUES ('owner_org', ?)`).run(legacy);
      expect((await t.call("GET", "drafts")).status).toBe(200);
      expect(owner(t)).toBe(legacy);
      expect((await t.call("POST", "drafts", { name: "d" })).status).toBe(200);
      expect(owner(t)).toBe("id:org_1");
      // Another org that took that slug after a rename no longer matches.
      expect((await t.call("GET", "drafts", undefined, ctx({ owner: { id: "org_9", slug: "acme-org" } }))).status).toBe(409);
    }
  });

  test("a slug owner is not taken over by another org with that slug: the recorded project must match, and a write needs one", async () => {
    const t = site();
    t.db.query(`INSERT INTO meta (key, value) VALUES ('owner_org', 'slug:acme-org'), ('owner_project', 'vir_1')`).run();
    const renamed = { id: "org_9", slug: "acme-org" };
    expect((await t.call("GET", "drafts", undefined, ctx({ owner: renamed, projectId: "vir_other" }))).status).toBe(409);
    expect((await t.call("POST", "drafts", { name: "d" }, ctx({ owner: renamed, projectId: "vir_other" }))).status).toBe(409);
    expect(owner(t)).toBe("slug:acme-org");
    const t2 = site();
    t2.db.query(`INSERT INTO meta (key, value) VALUES ('owner_org', 'slug:acme-org')`).run();
    expect((await t2.call("POST", "drafts", { name: "d" }, ctx({ projectId: null }))).status).toBe(409);
    expect(owner(t2)).toBe("slug:acme-org");
  });

  test("an id owner never matches by slug", async () => {
    const t = site();
    t.db.query(`INSERT INTO meta (key, value) VALUES ('owner_org', 'id:org_1')`).run();
    expect((await t.call("POST", "drafts", { name: "d" }, ctx({ owner: { id: "org_9", slug: "acme-org" } }))).status).toBe(409);
  });

  test("the object serves one site: a path naming another site is refused", async () => {
    const t = site();
    expect((await t.call("GET", "drafts")).status).toBe(200);
    expect(t.db.query(`SELECT value FROM meta WHERE key = 'site'`).get()).toEqual({ value: "acme" });
    for (const name of ["victim", "ACME", "acme%2F..%2Fvictim"]) expect((await t.call("POST", "drafts", { name: "x" }, ctx(), name)).status).toBe(404);
  });

  test("the internal /rpc job needs its header, a context, this object's site and the context's user", async () => {
    const t = site();
    await t.call("GET", "drafts");
    const job = { site: "acme", name: "d", slug: "s", userId: "usr_ana", via: "cli", origin: null, row: {}, text: "{}" };
    const send = (headers: Record<string, string>, body: unknown = job) => t.object.fetch(new Request("https://cms-site/rpc", { method: "POST", headers, body: JSON.stringify(body) }));
    const c = encodeURIComponent(JSON.stringify(ctx()));
    expect((await send({})).status).toBe(400);
    expect((await send({ [RPC_JOB_HEADER]: "1" })).status).toBe(400);
    expect((await send({ [CTX_HEADER]: c })).status).toBe(404);
    expect((await send({ [CTX_HEADER]: c, [RPC_JOB_HEADER]: "1" }, { ...job, site: "victim" })).status).toBe(400);
    expect((await send({ [CTX_HEADER]: c, [RPC_JOB_HEADER]: "1" }, { ...job, userId: "usr_other" })).status).toBe(400);
  });

  test("a context without an organization id is refused", async () => {
    const t = site();
    expect((await t.call("GET", "drafts", undefined, ctx({ owner: { id: "", slug: "acme-org" } }))).status).toBe(400);
    const raw = await t.object.fetch(new Request("https://cms-site/acme/drafts"));
    expect(raw.status).toBe(400);
  });
});

describe("settings", () => {
  test("imported once from the token, then only PATCH changes them", async () => {
    const t = site();
    const first = await t.call("GET", "settings");
    expect(first.body).toMatchObject({ previewServerUrl: "https://preview.acme.com", productionUrl: "https://www.acme.com", fastPreviewInPlace: false, source: "studio" });
    // A later token with other values (Studio's project changed) does not overwrite them.
    const later = ctx({ seed: { previewServerUrl: "https://elsewhere.example", productionUrl: null, fastPreviewInPlace: true } });
    expect((await t.call("GET", "settings", undefined, later)).body.previewServerUrl).toBe("https://preview.acme.com");
    const changed = await t.call("PATCH", "settings", { previewServerUrl: "new.acme.com/any/path", fastPreviewInPlace: true });
    expect(changed.body).toMatchObject({ previewServerUrl: "https://new.acme.com", productionUrl: "https://www.acme.com", fastPreviewInPlace: true, source: "editor", updatedBy: "usr_ana" });
    // Who changed them is shown only to someone who may change them.
    expect((await t.call("GET", "settings", undefined, ctx({ settingsWriter: false }))).body.updatedBy).toBeUndefined();
    expect((await t.call("GET", "settings")).body.updatedBy).toBe("usr_ana");
    expect((await t.call("GET", "settings")).body.previewServerUrl).toBe("https://new.acme.com");
    // Draft links follow the editor's settings.
    expect((await t.call("POST", "drafts", { name: "d" })).body.previewUrl).toStartWith("https://new.acme.com/?__draft=");
  });

  test("a site with no linked Studio project previews drafts on its preview server too", async () => {
    const t = site();
    const bare = ctx({ projectId: null, seed: null });
    expect((await t.call("PATCH", "settings", { previewServerUrl: "https://preview.acme.com" }, bare)).status).toBe(200);
    expect((await t.call("POST", "drafts", { name: "d" }, bare)).body.previewUrl).toStartWith("https://preview.acme.com/?__draft=");
    expect((await t.call("GET", "drafts/d", undefined, bare)).body.previewUrl).toStartWith("https://preview.acme.com/?__draft=");
  });

  test("an editor setting cleared falls back to Studio's seed, and a set one wins over it", async () => {
    const t = site();
    await t.call("PATCH", "settings", { previewServerUrl: null }); // imported seed, then cleared in the editor
    expect((await t.call("POST", "drafts", { name: "d" })).body.previewUrl).toStartWith("https://preview.acme.com/?__draft=");
    await t.call("PATCH", "settings", { previewServerUrl: "https://editor.acme.com" });
    expect((await t.call("GET", "drafts/d")).body.previewUrl).toStartWith("https://editor.acme.com/?__draft=");
  });

  test("without a seed there are defaults, and nothing is stored until one comes", async () => {
    const t = site();
    expect((await t.call("GET", "settings", undefined, ctx({ seed: null }))).body).toMatchObject({ previewServerUrl: null, source: "default" });
    expect((await t.call("GET", "settings")).body.source).toBe("studio");
  });

  test("PATCH refuses unknown keys, non-http addresses and credentials in the address", async () => {
    const t = site();
    for (const body of [{ siteSlug: "x" }, { previewServerUrl: "javascript:alert(1)" }, { productionUrl: "https://u:p@acme.com" }, { fastPreviewInPlace: "yes" }, {}]) {
      expect((await t.call("PATCH", "settings", body)).status).toBe(400);
    }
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

  test("publish writes previewHosts (the settings' hosts and the live hosts no changed setting added), purges latest.json, and up-to-date purges too", async () => {
    const t = site();
    await t.call("POST", "drafts", { name: "d" });
    await t.rpc("d", "blocks.apply", { set: { header: { t: 1 } }, ifMatch: { header: null } });
    const first = await t.call("POST", "drafts/d/publish", { message: "one" });
    expect(first.body).toMatchObject({ result: "published", previous: null });
    expect(first.body.purge).toBeUndefined();
    expect(purges).toEqual(["https://delivery.decocms.com/sites/acme/latest.json"]);
    const latest = JSON.parse(t.r2.objects.get("sites/acme/latest.json")!.text);
    expect(latest.previewHosts).toEqual(["127.0.0.1", "[::1]", "localhost", "preview.acme.com", "www.acme.com"]);
    // A host Studio wrote into the live release (one this editor's settings never had) is kept.
    const live = JSON.parse(t.r2.objects.get("sites/acme/latest.json")!.text);
    await t.r2.bucket.put("sites/acme/latest.json", JSON.stringify({ ...live, previewHosts: [...live.previewHosts, "acme.deco.site"] }));
    // A production address removed from the settings is not trusted any more by the next publish.
    await t.call("PATCH", "settings", { productionUrl: null });
    await t.rpc("d", "blocks.apply", { set: { header: { t: 2 } }, ifMatch: { header: null } });
    await t.call("POST", "drafts/d/publish", {});
    const hosts = JSON.parse(t.r2.objects.get("sites/acme/latest.json")!.text).previewHosts;
    expect(hosts).not.toContain("www.acme.com");
    expect(hosts).toContain("acme.deco.site");
    expect(hosts).toContain("preview.acme.com");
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

describe("a publish's bucket calls", () => {
  test("a one-block publish: 11 operations (12 with latest.json read again for the hosts, 14 before) on a path 6 calls long (7 with the draft's files read after its index; 11 and the purge before)", async () => {
    const t = site();
    await seedRelease(createR2DeliveryStore(t.r2.bucket, { publicOrigin: null }), "acme", "fe6c5e0d97ff-0193a1f2-6800-7c3e-9d2a-4b8e1f0c7a55", { a: { __resolveType: "x", v: 0 }, b: { __resolveType: "x", v: 0 } });
    await t.call("POST", "drafts", { name: "d" });
    await t.rpc("d", "blocks.apply", { set: { a: { __resolveType: "x", v: 1 } }, ifMatch: { a: null } });
    // Every bucket call and the purge take 50 ms from here on; each call's start and end are kept.
    const calls: Array<{ start: number; end: number }> = [];
    const timed =
      <A extends unknown[], R>(fn: (...a: A) => Promise<R>) =>
      async (...a: A): Promise<R> => {
        const call = { start: performance.now(), end: Infinity };
        calls.push(call);
        await new Promise((r) => setTimeout(r, 50));
        try {
          return await fn(...a);
        } finally {
          call.end = performance.now();
        }
      };
    const b = t.r2.bucket as unknown as Record<"get" | "put", (...a: unknown[]) => Promise<unknown>>;
    for (const m of ["get", "put"] as const) b[m] = timed(b[m]!.bind(b));
    globalThis.fetch = timed(globalThis.fetch) as typeof fetch;
    t.r2.log.length = 0;
    const res = await t.object.fetch(
      new Request("https://cms-site/acme/drafts/d/publish", { method: "POST", headers: { [CTX_HEADER]: encodeURIComponent(JSON.stringify(ctx())), "content-type": "application/json" }, body: "{}" }),
    );
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ result: "published", draftEmptied: true });
    expect(Number(/^(\d+) ops/.exec(res.headers.get("x-do-timing") ?? "")?.[1])).toBe(11);
    expect(purges).toEqual(["https://delivery.decocms.com/sites/acme/latest.json"]);
    // latest.json is the last write before the draft's marker and index.
    const puts = t.r2.log.filter((l) => l.startsWith("put")).map((l) => l.replace(/^put sites\/acme\//, "").replace(/drafts\/[^/]+\//, "drafts/<slug>/").replace(/revisions\/[^/]+\//, "revisions/<id>/"));
    expect(puts.slice(2)).toEqual(["revisions/<id>/meta.json", "latest.json", "drafts/<slug>/a.json", "drafts/<slug>/index.json"]);
    expect(puts.slice(0, 2).sort()).toEqual([expect.stringMatching(/^blocks\//), "revisions/<id>/index.json"]);
    // 9 bucket calls and the purge; the longest chain of calls each started after the one before it ended: 6 (12
    // before, every call in turn).
    const sorted = [...calls].sort((x, y) => x.start - y.start);
    const depth: number[] = [];
    sorted.forEach((c, i) => {
      depth[i] = 1 + Math.max(0, ...sorted.slice(0, i).map((d, j) => (d.end <= c.start ? depth[j]! : 0)));
    });
    expect(calls).toHaveLength(10);
    expect(Math.max(...depth)).toBe(6);
  });
});

describe("a save batch reads the draft once", () => {
  const RELEASE = "fe6c5e0d97ff-0193a1f2-6800-7c3e-9d2a-4b8e1f0c7a55";
  /** A site with a live release of `n` blocks and a draft `d` that holds all of them. */
  async function withDraft(n: number) {
    const t = site();
    const live: Record<string, unknown> = {};
    for (let i = 0; i < n; i++) live[`b${i}`] = { __resolveType: "x", v: 0 };
    await seedRelease(createR2DeliveryStore(t.r2.bucket, { publicOrigin: null }), "acme", RELEASE, live);
    await t.call("POST", "drafts", { name: "d" });
    const versions: Record<string, string | null> = {};
    for (let i = 0; i < n; i++) {
      const r = await t.rpc("d", "blocks.apply", { set: { [`b${i}`]: { __resolveType: "x", v: 1 } }, ifMatch: { [`b${i}`]: null } });
      versions[`b${i}`] = r.body.result.versions[`b${i}`];
    }
    return { ...t, versions };
  }
  /** The editor's save batch (web/editor/cms.ts `save`), with the bucket operations it took (`x-do-timing`). */
  async function save(t: Awaited<ReturnType<typeof withDraft>>, apply: Record<string, unknown>) {
    const res = await t.object.fetch(
      new Request("https://cms-site/acme/drafts/d/rpc", {
        method: "POST",
        headers: { [CTX_HEADER]: encodeURIComponent(JSON.stringify(ctx())), "content-type": "application/json" },
        body: JSON.stringify([
          { jsonrpc: "2.0", id: 1, method: "blocks.apply", params: apply },
          { jsonrpc: "2.0", id: 2, method: "changes.list" },
          { jsonrpc: "2.0", id: 3, method: "cms.draft" },
        ]),
      }),
    );
    const text = await res.text();
    const answers = JSON.parse(text) as Array<{ result?: Record<string, any>; error?: unknown }>;
    expect(answers.map((a) => a.error ?? null)).toEqual([null, null, null]);
    for (const [name, version] of Object.entries((answers[0]!.result!.versions ?? {}) as Record<string, string>)) t.versions[name] = version;
    return { answers, ops: Number(/^(\d+) ops/.exec(res.headers.get("x-do-timing") ?? "")?.[1]) };
  }
  const edit = (t: Awaited<ReturnType<typeof withDraft>>, name: string, v: unknown) => ({ set: { [name]: { __resolveType: "x", v } }, ifMatch: { [name]: t.versions[name] ?? null } });

  test("a one-block draft: 8 operations (15, then 9, before); each more name in the draft adds 2 (4 before)", async () => {
    const counts: number[] = [];
    for (const n of [1, 3, 6]) {
      const t = await withDraft(n);
      const a = await save(t, edit(t, "b0", 2));
      const b = await save(t, edit(t, "b0", 3));
      expect(b.ops).toBe(a.ops);
      counts.push(b.ops);
    }
    expect(counts).toEqual([8, 12, 18]);
  });

  test("changes.list and cms.draft answer what they answer on their own right after the save, save after save", async () => {
    const t = await withDraft(3);
    // Each built when it runs: its guard is the version the previous save answered.
    const steps: Array<() => Record<string, unknown>> = [
      () => edit(t, "b0", 2),
      () => edit(t, "b1", "x".repeat(2000)),
      () => ({ set: { fresh: { __resolveType: "x", v: 1 } }, ifMatch: { fresh: null } }), // new to the draft: its index is written
      () => edit(t, "b0", 3),
      () => ({ delete: ["b2"], ifMatch: { b2: t.versions.b2 } }),
      () => ({ set: { b2: { __resolveType: "x", v: "back" } }, ifMatch: { b2: "tombstone" } }),
    ];
    for (const step of steps) {
      const batch = await save(t, step());
      const changes = await t.rpc("d", "changes.list");
      const draft = await t.rpc("d", "cms.draft");
      expect(JSON.stringify(batch.answers[1]!.result)).toBe(JSON.stringify(changes.body.result));
      expect(JSON.stringify(batch.answers[2]!.result)).toBe(JSON.stringify(draft.body.result));
    }
  });

  test("another writer's change right after the save's write, in the same batch, is in its changes.list and cms.draft", async () => {
    const t = await withDraft(2);
    const keyOf = (name: string) => [...t.r2.objects.keys()].find((k) => k.endsWith(`/${name}.json`) && k.includes("/drafts/"))!;
    const b0 = keyOf("b0");
    const theirs = (key: string, v: string) => JSON.stringify({ ...JSON.parse(t.r2.objects.get(key)!.text), data: { __resolveType: "x", v } });
    // Studio's S3 write (not under the object's lock) lands just after the save's own write of b0, before changes.list.
    const put = t.r2.bucket.put.bind(t.r2.bucket);
    let landed = false;
    t.r2.bucket.put = (async (key: string, value: string, options?: R2PutOptions) => {
      const out = await put(key, value, options);
      if (key === b0 && out && !landed) {
        landed = true;
        await put(b0, theirs(b0, "theirs b0"));
      }
      return out;
    }) as typeof t.r2.bucket.put;
    const batch = await save(t, edit(t, "b0", 2));
    expect(landed).toBe(true);
    expect(JSON.stringify(batch.answers[1]!.result)).toBe(JSON.stringify((await t.rpc("d", "changes.list")).body.result));
    expect(JSON.stringify(batch.answers[2]!.result)).toBe(JSON.stringify((await t.rpc("d", "cms.draft")).body.result));
    // The save answered the version it wrote; the draft now holds theirs, and changes.list says so.
    const blocks = await t.rpc("d", "cms.blocks", { names: ["b0"] });
    expect(blocks.body.result.blocks.b0.v).toBe("theirs b0");
    expect(batch.answers[1]!.result!.changes.b0.version).toBe(blocks.body.result.versions.b0);
    expect(JSON.stringify(batch.answers[1]!.result)).not.toContain(batch.answers[0]!.result!.versions.b0);
  });

  test("another writer's change to the draft between two saves is in the next save's answers", async () => {
    const t = await withDraft(2);
    await save(t, edit(t, "b0", 2));
    const key = [...t.r2.objects.keys()].find((k) => k.endsWith("/b1.json"))!;
    const theirs = { ...JSON.parse(t.r2.objects.get(key)!.text), data: { __resolveType: "x", v: "theirs" } };
    await t.r2.bucket.put(key, JSON.stringify(theirs));
    const batch = await save(t, edit(t, "b0", 3));
    expect(JSON.stringify(batch.answers[1]!.result)).toBe(JSON.stringify((await t.rpc("d", "changes.list")).body.result));
    expect(JSON.stringify(batch.answers[2]!.result)).toBe(JSON.stringify((await t.rpc("d", "cms.draft")).body.result));
    expect(JSON.stringify(batch.answers[1]!.result)).toContain("b1");
  });
});

describe("x-do-timing", () => {
  const timingOf = async (t: ReturnType<typeof site>, body: unknown) => {
    const res = await t.object.fetch(
      new Request("https://cms-site/acme/drafts/d/rpc", { method: "POST", headers: { [CTX_HEADER]: encodeURIComponent(JSON.stringify(ctx())), "content-type": "application/json" }, body: JSON.stringify(body) }),
    );
    const answer = (await res.json()) as Array<{ result?: { versions?: Record<string, string> }; error?: unknown }>;
    expect(answer.map((a) => a.error ?? null)).toEqual([null, null, null]);
    const header = res.headers.get("x-do-timing") ?? "";
    const m = /^(\d+) ops \d+ms run (\d+)ms max \d+ms read (\d+)kb age \d+s reqs (\d+) cache \d+kb ws (\d+) in (\d+)ms wait (\d+)ms body \d+ms sent (\d+)kb$/.exec(header);
    if (!m) throw new Error(`unexpected x-do-timing: ${header}`);
    return {
      ops: Number(m[1]),
      run: Number(m[2]),
      readKb: Number(m[3]),
      reqs: Number(m[4]),
      ws: Number(m[5]),
      in: Number(m[6]),
      wait: Number(m[7]),
      sentKb: Number(m[8]),
      version: answer[0]!.result!.versions!.page!,
    };
  };
  // The editor's autosave batch (web/editor/cms.ts `save`).
  const save = (body: unknown, ifMatch: string | null) => [
    { jsonrpc: "2.0", id: 1, method: "blocks.apply", params: { set: { page: body }, ifMatch: { page: ifMatch } } },
    { jsonrpc: "2.0", id: 2, method: "changes.list" },
    { jsonrpc: "2.0", id: 3, method: "cms.draft" },
  ];

  test("a save of one block: the same operations however many saves came before; the KB read follow the draft's size", async () => {
    const t = site();
    await t.call("POST", "drafts", { name: "d" });
    let version: string | null = null;
    const ops: number[] = [];
    const reqs: number[] = [];
    for (let i = 0; i < 20; i++) {
      const r = await timingOf(t, save({ __resolveType: "page", i }, version));
      version = r.version;
      if (i > 0) ops.push(r.ops); // the first save also adds the name to the draft's index
      reqs.push(r.reqs);
      expect(r.ws).toBe(0);
      expect(r.readKb).toBe(0);
    }
    expect(new Set(ops).size).toBe(1);
    // The instance counts its requests (the draft's creation was the first).
    expect(reqs[0]).toBe(2);
    expect(reqs.at(-1)).toBe(21);
    // A large page: each save reads it whole once (its own read); changes.list revalidates it (304) and cms.draft takes
    // that read.
    const big = await timingOf(t, save({ __resolveType: "page", text: "x".repeat(40 * 1024) }, version));
    const after = await timingOf(t, save({ __resolveType: "page", text: "y".repeat(40 * 1024) }, big.version));
    expect(after.ops).toBe(ops[0]!);
    expect(after.readKb).toBeGreaterThanOrEqual(40);
    expect(after.readKb).toBeLessThan(2 * 40);
    // The request's own body: the page sent.
    expect(after.sentKb).toBe(40);
    expect(after.in).toBeGreaterThanOrEqual(after.run);
  });

  test("what came before the run: a write of a draft waits for the one before it; a read and another draft's write do not", async () => {
    const t = site();
    await t.call("POST", "drafts", { name: "d" });
    await t.call("POST", "drafts", { name: "e" });
    // Each bucket write takes 30 ms, so the first save holds the draft's lock for at least that.
    const put = t.r2.bucket.put.bind(t.r2.bucket);
    t.r2.bucket.put = (async (...args: Parameters<typeof put>) => {
      await new Promise((r) => setTimeout(r, 30));
      return put(...args);
    }) as typeof put;
    const send = (draft: string, body: unknown) =>
      t.object.fetch(
        new Request(`https://cms-site/acme/drafts/${draft}/rpc`, { method: "POST", headers: { [CTX_HEADER]: encodeURIComponent(JSON.stringify(ctx())), "content-type": "application/json" }, body: JSON.stringify(body) }),
      );
    const waitOf = (res: Response) => Number(/\bwait (\d+)ms\b/.exec(res.headers.get("x-do-timing") ?? "")?.[1]);
    const [first, second, other, read] = await Promise.all([
      send("d", save({ __resolveType: "page", i: 1 }, null)),
      send("d", [{ jsonrpc: "2.0", id: 1, method: "blocks.apply", params: { set: { header: { t: 1 } }, ifMatch: { header: null } } }]),
      send("e", save({ __resolveType: "page", i: 1 }, null)),
      send("d", [{ jsonrpc: "2.0", id: 1, method: "cms.index", params: {} }]),
    ]);
    expect(waitOf(first)).toBeLessThan(10);
    expect(waitOf(second)).toBeGreaterThanOrEqual(25);
    expect(waitOf(other)).toBeLessThan(10);
    expect(waitOf(read)).toBeLessThan(10);
  });

  test("an answer with no run (an early refusal, a bad job of a site on hold) has no timing", async () => {
    const t = site();
    // No context: refused before any run, with no timing.
    const refused = await t.object.fetch(new Request("https://cms-site/acme/drafts", { method: "GET" }));
    expect(refused.status).toBe(400);
    expect(refused.headers.get("x-do-timing")).toBeNull();
    // A job that isn't JSON: refused as before (its body is now read as text, then parsed).
    const job = await t.object.fetch(
      new Request("https://cms-site/rpc", { method: "POST", headers: { [CTX_HEADER]: encodeURIComponent(JSON.stringify(ctx())), [RPC_JOB_HEADER]: "1" }, body: "not json" }),
    );
    expect(job.status).toBe(400);
    expect(job.headers.get("x-do-timing")).toBeNull();
  });
});

describe("helpers", () => {
  test("trustedHosts: current settings, plus live hosts that no changed setting added", () => {
    const s = { previewServerUrl: "https://new.acme.com", productionUrl: null };
    expect(trustedHosts(s, ["old.acme.com", "acme.deco.site", "localhost"], ["old.acme.com"])).toEqual(["new.acme.com", "acme.deco.site", "localhost"]);
    // A host set again is trusted again even if it was retired once (retire() removes it; here the setting wins).
    expect(trustedHosts({ previewServerUrl: "https://old.acme.com", productionUrl: null }, [], ["old.acme.com"])).toEqual(["old.acme.com"]);
  });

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
    expect(parseLabelPatch({ previewServerUrl: "pr-1.acme.app/x" })).toEqual({ previewServerUrl: "https://pr-1.acme.app" });
    expect(parseLabelPatch({ previewServerUrl: null })).toEqual({ previewServerUrl: null });
    expect(parseLabelPatch({ previewServerUrl: 3 })).toBeNull();
    expect(parseLabelPatch({ previewServerUrl: "https://dev.acme.example", trustHost: false })).toEqual({ previewServerUrl: "https://dev.acme.example", trustHost: false });
    expect(parseLabelPatch({ trustHost: true })).toEqual({ trustHost: true });
    for (const trustHost of ["false", 0, 1, null, "yes"]) expect(parseLabelPatch({ previewServerUrl: "https://dev.acme.example", trustHost })).toBeNull();
  });

  test("migrate adds the preview and schema columns to an older drafts table", async () => {
    const db = new Database(":memory:");
    db.run(`CREATE TABLE drafts (name TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, created_by TEXT NOT NULL, via TEXT NOT NULL, created_at TEXT NOT NULL, label TEXT, color TEXT)`);
    db.run(`INSERT INTO drafts VALUES ('d', 's', 'u', 'cli', '2026-12-01T00:00:00.000Z', null, null)`);
    const sql = sqlOf(db);
    migrate(sql);
    migrate(sql);
    const table = draftsTable(sql);
    expect(table.setLabel("acme", "d", { previewServerUrl: "https://p.app" })).toMatchObject({ previewServerUrl: "https://p.app", ownSchema: false });
    expect(table.markOwnSchema("acme", "d")?.ownSchema).toBe(true);
    expect(table.draftPreviewHosts()).toEqual(["p.app"]);
    // trust_host came later too: an old row trusts its host.
    expect((await table.get("acme", "d"))?.trustHost).toBe(true);
    expect(table.setLabel("acme", "d", { trustHost: false })?.trustHost).toBe(false);
    expect(table.draftPreviewHosts()).toEqual([]);
  });

  test("the drafts table: newest first, unknown via refused, owner kept", async () => {
    const db = new Database(":memory:");
    const sql = sqlOf(db);
    migrate(sql);
    let n = 0;
    const table = draftsTable(sql, () => new Date(Date.UTC(2026, 11, 4, 0, 0, n++)));
    await table.insertIfAbsent({ site: "acme", name: "a", slug: "s1", createdBy: "u", via: "cli" });
    await table.insertIfAbsent({ site: "acme", name: "b", slug: "s2", createdBy: "u", via: "studio-agent" });
    await table.insertIfAbsent({ site: "acme", name: "e", slug: "s4", createdBy: "u", via: "editor" });
    expect((await table.get("acme", "e"))?.via).toBe("editor");
    await table.delete("acme", "e");
    expect((await table.list("acme")).map((r) => r.name)).toEqual(["b", "a"]);
    await expect(table.insertIfAbsent({ site: "acme", name: "c", slug: "s3", createdBy: "u", via: "x" as never })).rejects.toThrow("invalid via");
    const org1 = { id: "org_1", slug: "one", projectId: "p1" };
    expect(table.checkOwner(org1, false)).toEqual({ ok: true });
    expect(table.checkOwner(org1, true)).toEqual({ ok: true, event: "claimed" });
    expect(table.checkOwner(org1, true)).toEqual({ ok: true });
    expect(table.checkOwner({ id: "org_2", slug: "two", projectId: "p2" }, true).ok).toBe(false);
    expect(table.checkOwner({ id: "org_2", slug: "one", projectId: "p1" }, false).ok).toBe(false);
    expect(await table.delete("acme", "a")).toBe(true);
    expect(await table.delete("acme", "a")).toBe(false);
  });
});

describe("drafts' preview hosts in latest.json", () => {
  const KEY = "sites/acme/latest.json";
  const PR = "pr-1.acme.vercel.app";
  const latest = (t: ReturnType<typeof site>) => JSON.parse(t.r2.objects.get(KEY)!.text);
  const hosts = (t: ReturnType<typeof site>): string[] => latest(t).previewHosts;
  const point = (t: ReturnType<typeof site>, draft: string, host: string | null) => t.call("PATCH", `drafts/${draft}`, { previewServerUrl: host && `https://${host}` });
  const edit = (t: ReturnType<typeof site>, draft: string, v: number) => t.rpc(draft, "blocks.apply", { set: { [`b${v}`]: { t: v } }, ifMatch: { [`b${v}`]: null } });
  /** A site with one release, a draft `pr` (the pull request's) and a draft `d`. */
  async function live() {
    const t = site();
    for (const name of ["pr", "d"]) await t.call("POST", "drafts", { name });
    await edit(t, "d", 1);
    const first = (await t.call("POST", "drafts/d/publish", {})).body.revision as string;
    purges = [];
    return { ...t, first };
  }
  /** What another writer that does not know the drafts (Studio) leaves. */
  const strip = (t: ReturnType<typeof site>) => t.r2.bucket.put(KEY, JSON.stringify({ ...latest(t), sequence: latest(t).sequence + 1, previewHosts: ["localhost", "preview.acme.com"] }));

  test("a new address is in the list at once: same release, a higher sequence (the site ignores an equal one), purged", async () => {
    const t = await live();
    const before = latest(t);
    const res = await point(t, "pr", PR);
    expect(res.body).toMatchObject({ previewServerUrl: `https://${PR}`, previewHosts: { ok: true, state: "written" } });
    expect(latest(t)).toEqual({ ...before, sequence: before.sequence + 1, previewHosts: [...before.previewHosts, PR].sort() });
    expect(purges).toHaveLength(1);
    expect((await t.call("GET", "releases")).body.revisions).toHaveLength(1);
    // The next commit's address replaces it; null and a label change leave nothing behind.
    await point(t, "pr", "pr-2.acme.vercel.app");
    expect(hosts(t)).toContain("pr-2.acme.vercel.app");
    expect(hosts(t)).not.toContain(PR);
    const { sequence } = latest(t);
    expect((await t.call("PATCH", "drafts/pr", { label: "PR" })).body.previewHosts).toBeUndefined();
    expect(latest(t).sequence).toBe(sequence);
    await point(t, "pr", null);
    expect(hosts(t)).toEqual(before.previewHosts);
  });

  test("a publish and a rollback keep the hosts of active drafts, also when another writer removed them", async () => {
    const t = await live();
    await point(t, "pr", PR);
    await edit(t, "d", 2);
    await t.call("POST", "drafts/d/publish", {});
    expect(hosts(t)).toContain(PR);
    await strip(t);
    expect((await t.call("POST", `releases/${t.first}/rollback`, {})).body.result).toBe("published");
    expect(hosts(t)).toContain(PR);
    await strip(t);
    expect((await t.call("POST", "drafts/d/publish", {})).body.result).toBe("up-to-date");
    expect(hosts(t)).toContain(PR);
    await strip(t);
    expect((await point(t, "pr", PR)).body.previewHosts).toEqual({ ok: true, state: "written" });
    expect(hosts(t)).toContain(PR);
  });

  test("a deleted draft's host leaves the list; another draft's, the settings' and a host that was there before stay", async () => {
    const t = await live();
    await t.r2.bucket.put(KEY, JSON.stringify({ ...latest(t), previewHosts: [...hosts(t), "staging.acme.com"] }));
    for (const name of ["pr2", "stg", "web"]) await t.call("POST", "drafts", { name });
    await point(t, "pr", PR);
    await point(t, "pr2", PR);
    await point(t, "stg", "staging.acme.com");
    await point(t, "web", "www.acme.com");
    await t.call("DELETE", "drafts/pr");
    expect(hosts(t)).toContain(PR);
    for (const name of ["pr2", "stg", "web"]) await t.call("DELETE", `drafts/${name}`);
    expect(hosts(t)).toEqual(["127.0.0.1", "[::1]", "localhost", "preview.acme.com", "staging.acme.com", "www.acme.com"]);
    const { sequence } = latest(t);
    await t.call("DELETE", "drafts/d");
    expect(latest(t).sequence).toBe(sequence);
  });

  test("a draft on a host that the settings retired is still trusted", async () => {
    const t = await live();
    await t.call("PATCH", "settings", { productionUrl: "https://new.acme.com" });
    await point(t, "pr", "www.acme.com");
    await edit(t, "d", 2);
    await t.call("POST", "drafts/d/publish", {});
    expect(hosts(t)).toContain("www.acme.com");
  });

  test("an address from before this change is known: its host goes when the draft goes", async () => {
    const t = await live();
    t.db.query(`UPDATE drafts SET preview_url = ? WHERE name = 'pr'`).run(`https://${PR}`);
    t.db.query(`DELETE FROM meta WHERE key = 'draft_hosts'`).run();
    migrate(sqlOf(t.db));
    await t.r2.bucket.put(KEY, JSON.stringify({ ...latest(t), previewHosts: [...hosts(t), PR] }));
    await t.call("DELETE", "drafts/pr");
    expect(hosts(t)).not.toContain(PR);
  });

  test("a publish between the read and the write: the release stays, the host is added to it", async () => {
    const t = await live();
    let raced = false;
    t.r2.beforePut = async (key) => {
      if (key !== KEY || raced) return;
      raced = true;
      await t.r2.bucket.put(KEY, JSON.stringify({ ...latest(t), sequence: latest(t).sequence + 1, blocks: { other: { version: "a".repeat(22) } } }));
    };
    const { sequence } = latest(t);
    expect((await point(t, "pr", PR)).body.previewHosts.ok).toBe(true);
    expect(latest(t)).toMatchObject({ sequence: sequence + 2, blocks: { other: {} } });
    expect(hosts(t)).toContain(PR);
  });

  test("an address set while a publish runs is in the release that the publish writes", async () => {
    const t = await live();
    await edit(t, "d", 2);
    let raced = false;
    t.r2.beforePut = async (key) => {
      if (!key.endsWith("/index.json") || !key.includes("/revisions/") || raced) return;
      raced = true;
      await point(t, "pr", PR);
    };
    expect((await t.call("POST", "drafts/d/publish", {})).body.result).toBe("published");
    expect(raced).toBe(true);
    expect(hosts(t)).toContain(PR);
    expect(Object.keys(latest(t).blocks)).toEqual(["b1", "b2"]);
  });

  test("trustHost false: the address is saved, its host never reaches latest.json, not after a publish, a rollback or another draft's change", async () => {
    const DEV = "abc123.dev.acme.example";
    const t = await live();
    const before = latest(t);
    const res = await t.call("PATCH", "drafts/pr", { previewServerUrl: `https://${DEV}`, trustHost: false });
    expect(res.body).toMatchObject({ previewServerUrl: `https://${DEV}`, trustHost: false, previewHosts: { ok: true, state: "unchanged" } });
    expect(latest(t)).toEqual(before);
    // The draft previews on its own address all the same.
    expect((await t.call("GET", "drafts/pr")).body.previewUrl).toStartWith(`https://${DEV}/`);
    expect((await t.call("GET", "drafts")).body.drafts.find((d: { name: string }) => d.name === "pr")).toMatchObject({ previewServerUrl: `https://${DEV}`, trustHost: false });
    await edit(t, "d", 2);
    expect((await t.call("POST", "drafts/d/publish", {})).body.result).toBe("published");
    expect(hosts(t)).not.toContain(DEV);
    expect((await t.call("POST", `releases/${t.first}/rollback`, {})).body.result).toBe("published");
    expect(hosts(t)).not.toContain(DEV);
    await strip(t);
    expect((await t.call("POST", "drafts/d/publish", {})).body.result).toBe("up-to-date");
    expect(hosts(t)).not.toContain(DEV);
    expect((await point(t, "d", PR)).body.previewHosts).toEqual({ ok: true, state: "written" });
    expect(hosts(t)).toContain(PR);
    expect(hosts(t)).not.toContain(DEV);
    await t.call("POST", "drafts", { name: "x" });
    await t.call("DELETE", "drafts/x");
    expect(hosts(t)).not.toContain(DEV);
    // A label change keeps the flag.
    expect((await t.call("PATCH", "drafts/pr", { label: "Coding" })).body.trustHost).toBe(false);
  });

  test("trustHost false on a draft whose host is listed removes it in the same call; a new address without it, or null, trusts again", async () => {
    const t = await live();
    const before = hosts(t);
    await point(t, "pr", PR);
    expect(hosts(t)).toContain(PR);
    const res = await t.call("PATCH", "drafts/pr", { trustHost: false });
    expect(res.body).toMatchObject({ previewServerUrl: `https://${PR}`, trustHost: false, previewHosts: { ok: true, state: "written" } });
    expect(hosts(t)).toEqual(before);
    // Same address, the flag in the same call: also removed. Trusting it again takes trustHost true.
    await t.call("PATCH", "drafts/pr", { previewServerUrl: `https://${PR}`, trustHost: true });
    expect(hosts(t)).toContain(PR);
    await t.call("PATCH", "drafts/pr", { previewServerUrl: `https://${PR}`, trustHost: false });
    expect(hosts(t)).toEqual(before);
    // The same address sent again without trustHost keeps it untrusted (also with a path, which is cleaned away).
    expect((await t.call("PATCH", "drafts/pr", { previewServerUrl: `https://${PR}/any/path` })).body).toMatchObject({ trustHost: false });
    expect(hosts(t)).toEqual(before);
    // A new address without trustHost: the default (true) again.
    expect((await point(t, "pr", "pr-2.acme.vercel.app")).body).toMatchObject({ trustHost: true, previewHosts: { state: "written" } });
    expect(hosts(t)).toContain("pr-2.acme.vercel.app");
    // null clears the flag too; trustHost alone on a draft without an address changes nothing.
    await t.call("PATCH", "drafts/pr", { trustHost: false });
    expect((await point(t, "pr", null)).body.trustHost).toBe(true);
    expect((await t.call("PATCH", "drafts/pr", { trustHost: false })).body.trustHost).toBe(true);
    expect(hosts(t)).toEqual(before);
  });

  test("trustHost false keeps out only that draft's address: another trusted draft on the same host keeps it listed", async () => {
    const t = await live();
    await point(t, "d", PR);
    await t.call("PATCH", "drafts/pr", { previewServerUrl: `https://${PR}`, trustHost: false });
    expect(hosts(t)).toContain(PR);
    await t.call("DELETE", "drafts/d");
    expect(hosts(t)).not.toContain(PR);
  });

  test("PATCH drafts/:name refuses a trustHost that is not a boolean", async () => {
    const t = await live();
    for (const trustHost of ["false", 0, null]) expect((await t.call("PATCH", "drafts/pr", { previewServerUrl: `https://${PR}`, trustHost })).status).toBe(400);
    expect(hosts(t)).not.toContain(PR);
  });

  test("no release, or one with no list: every host previews, so nothing is written", async () => {
    const t = site();
    await t.call("POST", "drafts", { name: "pr" });
    expect((await point(t, "pr", PR)).body.previewHosts).toEqual({ ok: true, state: "open" });
    expect(t.r2.objects.has(KEY)).toBe(false);
    const u = await live();
    const { previewHosts: _, ...open } = latest(u);
    await u.r2.bucket.put(KEY, JSON.stringify(open));
    expect((await point(u, "pr", PR)).body.previewHosts).toEqual({ ok: true, state: "open" });
    expect(latest(u)).toEqual(open);
  });

  test("no purge configured or a failed write: the address is saved and the answer says that the list is not", async () => {
    const t = site({ purge: false });
    await t.call("POST", "drafts", { name: "pr" });
    expect((await point(t, "pr", PR)).body).toMatchObject({ previewServerUrl: `https://${PR}`, previewHosts: { ok: false } });
    const u = await live();
    purgeFails = true;
    expect((await point(u, "pr", PR)).body.previewHosts.ok).toBe(false);
    purgeFails = false;
    expect((await point(u, "pr", PR)).body.previewHosts).toEqual({ ok: true, state: "unchanged" });
  });

  test("an address is one exact host: no wildcard", async () => {
    const t = await live();
    for (const host of ["*", "*.vercel.app", "pr-*.vercel.app", "*:443", "a..b"]) expect((await point(t, "pr", host)).status).toBe(400);
    expect((await t.call("PATCH", "settings", { previewServerUrl: "https://*.acme.com" })).status).toBe(400);
    expect((await point(t, "pr", "pr-3.acme.vercel.app:8443")).body.previewHosts.ok).toBe(true);
    expect(hosts(t)).toContain("pr-3.acme.vercel.app:8443");
  });
});
