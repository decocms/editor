// Studio's drafts on an owned site (src/cms/studio-drafts.ts): the list is the object's drafts then Studio's it lacks,
// and a draft only Studio lists is taken into the object (adopt) the first time a route on it finds nothing.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { draftsTable, migrate, type DraftIndexRow, type Sql } from "../../src/cms/drafts-table";
import { CmsSite } from "../../src/cms/site-object";
import { mergeDrafts } from "../../src/cms/studio-drafts";
import { clearRevisionCache } from "../../src/cms/studio/cms-release";
import { clearSchemaCache } from "../../src/cms/studio/cms-storage";
import type { CmsDraftRow } from "../../src/cms/studio/shared";
import { cmsCall } from "../../src/studio";
import { claims, fakeStudio, memoryKv, mint, resetTokenCaches, STUDIO } from "../app-token-helpers";
import { fakeR2 } from "./fake-r2";

const sqlOf = (db: Database): Sql => ({ exec: (q, ...b) => ({ toArray: () => db.query(q).all(...(b as never[])) as never[] }) });
const slug = (c: string) => c.repeat(22);
const studioRow = (name: string, s: string, createdAt = "2026-01-01T00:00:00.000Z"): CmsDraftRow => ({ site: "acme", name, slug: s, createdBy: "usr_bia", via: "studio", createdAt });
const ownRow = (name: string, s: string, createdAt = "2026-06-01T00:00:00.000Z"): DraftIndexRow => ({ ...studioRow(name, s, createdAt), via: "cli", label: null, color: null });

describe("mergeDrafts", () => {
  test("the object's drafts, then Studio's it lacks, newest first, with Studio's labels", () => {
    const out = mergeDrafts([ownRow("ana-1", slug("a"))], [studioRow("bia-1", slug("b"))], [], [{ branch: "bia-1", name: "Natal", color: "teal" }]);
    expect(out.map((r) => [r.name, r.label, r.color])).toEqual([
      ["ana-1", null, null],
      ["bia-1", "Natal", "teal"],
    ]);
  });
  test("same name, another slug: the object's wins and Studio's is hidden", () => {
    expect(mergeDrafts([ownRow("x", slug("a"))], [studioRow("x", slug("b"))], [])).toEqual([ownRow("x", slug("a"))]);
  });
  test("same slug, another name: the object's wins", () => {
    expect(mergeDrafts([ownRow("x", slug("a"))], [studioRow("y", slug("a"))], []).map((r) => r.name)).toEqual(["x"]);
  });
  test("a Studio draft here has Studio's name and color until someone names it here", () => {
    const natal = [{ branch: "x", name: "Natal", color: "teal" }];
    const listed = (own: DraftIndexRow, studio: CmsDraftRow) => mergeDrafts([own], [studio], [], natal).map((r) => [r.label, r.color]);
    expect(listed(ownRow("x", slug("a")), studioRow("x", slug("a")))).toEqual([["Natal", "teal"]]);
    expect(listed({ ...ownRow("x", slug("a")), label: "Verão" }, studioRow("x", slug("a")))).toEqual([["Verão", "teal"]]);
    expect(listed(ownRow("x", slug("a")), studioRow("x", slug("b")))).toEqual([[null, null]]);
  });
  test("a slug deleted here is not listed again", () => {
    expect(mergeDrafts([], [studioRow("y", slug("a"))], [slug("a")])).toEqual([]);
  });
});

describe("drafts table adopt", () => {
  const table = () => {
    const db = new Database(":memory:");
    migrate(sqlOf(db));
    return draftsTable(sqlOf(db));
  };
  test("takes Studio's row as it is (its creation time too)", async () => {
    const t = table();
    expect(t.adopt(studioRow("y", slug("a")))).toMatchObject({ name: "y", slug: slug("a"), createdBy: "usr_bia", via: "studio", createdAt: "2026-01-01T00:00:00.000Z" });
    expect((await t.list("acme")).length).toBe(1);
  });
  test("refuses a name or a slug taken here, and a slug deleted here", async () => {
    const t = table();
    t.adopt(studioRow("y", slug("a")));
    expect(t.adopt(studioRow("y", slug("b")))).toBeNull();
    expect(t.adopt(studioRow("z", slug("a")))).toBeNull();
    await t.delete("acme", "y");
    expect(t.dismissed()).toEqual([slug("a")]);
    expect(t.adopt(studioRow("y", slug("a")))).toBeNull();
  });
});

// cmsCall end to end: the real site object over an in-memory R2 and SQLite, Studio faked.
const realFetch = globalThis.fetch;
let studioDrafts: () => Response | Promise<Response>;
let studioProjects: () => unknown[];
let studioCalls: string[];
beforeEach(() => {
  resetTokenCaches();
  clearRevisionCache();
  clearSchemaCache();
  studioCalls = [];
  studioDrafts = () => Response.json({ drafts: [studioRow("bia-old", slug("s"))] });
  studioProjects = () => [];
  globalThis.fetch = fakeStudio(async (url) => {
    studioCalls.push(url);
    if (url === `${STUDIO}/api/cms/acme/drafts`) return studioDrafts();
    if (url === `${STUDIO}/api/acme-org/mcp/self`) return Response.json({ result: { structuredContent: { items: studioProjects() } } });
    if (url.startsWith("https://delivery")) return new Response("not found", { status: 404 });
    return new Response("unexpected", { status: 599 });
  }).fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

function harness() {
  const r2 = fakeR2();
  const db = new Database(":memory:");
  const object = new CmsSite({ storage: { sql: sqlOf(db) } } as unknown as DurableObjectState, { DELIVERY: r2.bucket } as never);
  const env = {
    STUDIO_ORIGIN: STUDIO,
    OAUTH_KV: memoryKv(),
    CMS_EDITOR_SITES: "*",
    DELIVERY: r2.bucket,
    CMS_SITE: { idFromName: (n: string) => n, get: () => ({ fetch: (url: string, init: RequestInit) => object.fetch(new Request(url, init)) }) },
  } as never;
  const call = async (method: string, path: string, body: unknown = null, opts: { perms?: string[]; studio?: boolean } = {}) => {
    const token = await mint(opts.perms ? claims({ sites: { acme: { projectId: "vir_1", perms: opts.perms, settings: null } } }) : claims());
    const res = await cmsCall(env, "acme-org", "acme", { appToken: token }, opts.studio === false ? null : { bearer: "s" }, method, path, "", body === null ? null : JSON.stringify(body));
    return { status: res.status, body: (await res.json().catch(() => null)) as Record<string, any> };
  };
  return { call, db };
}

describe("an owned site with Studio's drafts", () => {
  test("the list has Studio's draft; without a Studio sign-in it has not", async () => {
    const t = harness();
    await t.call("POST", "drafts", { name: "ana-new" });
    const list = await t.call("GET", "drafts");
    expect(list.status).toBe(200);
    expect(list.body.drafts.map((r: any) => r.name).sort()).toEqual(["ana-new", "bia-old"]);
    expect(list.body.dismissed).toBeUndefined();
    expect((await t.call("GET", "drafts", null, { studio: false })).body.drafts.map((r: any) => r.name)).toEqual(["ana-new"]);
  });

  test("Studio's draft has the name and color of its row", async () => {
    const t = harness();
    studioDrafts = () => Response.json({ drafts: [{ ...studioRow("bia-old", slug("s")), label: "Natal", color: "teal" }, { ...studioRow("bia-new", slug("n")), label: null, color: null }] });
    const { drafts } = (await t.call("GET", "drafts")).body;
    expect(drafts.map((r: any) => [r.name, r.label, r.color])).toEqual([
      ["bia-new", null, null],
      ["bia-old", "Natal", "teal"],
    ]);
    expect(studioCalls).toEqual([`${STUDIO}/api/cms/acme/drafts`]);
  });

  test("an older Studio's rows have no name: it comes from the project", async () => {
    const t = harness();
    studioProjects = () => [{ id: "vir_1", metadata: { siteSlug: "acme", releases: [{ branch: "bia-old", name: "Natal", color: "teal" }] } }];
    const { drafts } = (await t.call("GET", "drafts")).body;
    expect(drafts.map((r: any) => [r.name, r.label, r.color])).toEqual([["bia-old", "Natal", "teal"]]);
  });

  test("Studio failing or slow: the object's list alone", async () => {
    const t = harness();
    await t.call("POST", "drafts", { name: "ana-new" });
    studioDrafts = () => new Response("down", { status: 500 });
    expect((await t.call("GET", "drafts")).body.drafts.map((r: any) => r.name)).toEqual(["ana-new"]);
    studioDrafts = () => new Promise(() => {});
    expect((await t.call("GET", "drafts")).body.drafts.map((r: any) => r.name)).toEqual(["ana-new"]);
  }, 10_000);

  test("opening Studio's draft adopts it with Studio's slug; then it is the object's", async () => {
    const t = harness();
    const open = await t.call("GET", "drafts/bia-old");
    expect(open.status).toBe(200);
    expect(open.body).toMatchObject({ name: "bia-old", slug: slug("s") });
    expect(t.db.query("SELECT name, slug FROM drafts").all()).toEqual([{ name: "bia-old", slug: slug("s") }]);
    studioDrafts = () => new Response("down", { status: 500 });
    expect((await t.call("GET", "drafts/bia-old")).status).toBe(200);
  });

  test("a draft opened here keeps the name and color it had in Studio", async () => {
    const t = harness();
    studioDrafts = () => Response.json({ drafts: [{ ...studioRow("bia-old", slug("s")), label: "Natal", color: "teal" }] });
    expect((await t.call("GET", "drafts/bia-old")).status).toBe(200);
    studioDrafts = () => new Response("down", { status: 500 });
    expect((await t.call("GET", "drafts")).body.drafts.map((r: any) => [r.name, r.label, r.color])).toEqual([["bia-old", "Natal", "teal"]]);
  });

  test("writes adopt too: a label, then a delete that keeps it out of the list", async () => {
    const t = harness();
    expect((await t.call("PATCH", "drafts/bia-old", { label: "Natal" })).body).toMatchObject({ name: "bia-old", label: "Natal" });
    expect((await t.call("DELETE", "drafts/bia-old")).status).toBe(200);
    expect((await t.call("GET", "drafts")).body.drafts).toEqual([]);
    expect((await t.call("GET", "drafts/bia-old")).status).toBe(404);
  });

  test("a name Studio does not list stays 404; a name here with another slug wins", async () => {
    const t = harness();
    expect((await t.call("GET", "drafts/nobody")).status).toBe(404);
    const mine = await t.call("POST", "drafts", { name: "bia-old" });
    expect(mine.body.slug).not.toBe(slug("s"));
    const list = await t.call("GET", "drafts");
    expect(list.body.drafts).toEqual([expect.objectContaining({ name: "bia-old", slug: mine.body.slug })]);
  });

  test("without editor:draft.write nothing is adopted", async () => {
    const t = harness();
    expect((await t.call("GET", "drafts/bia-old", null, { perms: ["editor:site.read"] })).status).toBe(404);
    expect(t.db.query("SELECT name FROM drafts").all()).toEqual([]);
  });

  test("the client cannot call adopt", async () => {
    const t = harness();
    expect((await t.call("POST", "drafts/bia-old/adopt", { slug: slug("z"), createdBy: "x", via: "studio", createdAt: "2026-01-01T00:00:00Z" })).status).toBe(404);
    expect(t.db.query("SELECT name FROM drafts").all()).toEqual([]);
  });
});
