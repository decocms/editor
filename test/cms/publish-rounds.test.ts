// A publish (`POST drafts/:name/publish`, web/editor/store.tsx `publish`) through the site object over an in-memory R2
// whose every operation takes a few milliseconds, as save-rounds.test.ts measures the save: what the publish answers
// and leaves in the bucket (a snapshot taken with the code before the publish's reads were changed, so old and new
// answer the same bytes), how many bucket operations it takes, and how many of them run one after the other (the
// rounds; the purge of latest.json at the CDN counts in the chain, not in the operations). Then a failure at each of
// its bucket steps: before the commit live is unchanged, after it live is the whole release, and latest.json never
// names an object that is missing.
import { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import type { Sql } from "../../src/cms/drafts-table";
import { createR2DeliveryStore } from "../../src/cms/r2-store";
import { CmsSite, CTX_HEADER, type EditorContext } from "../../src/cms/site-object";
import { forgetDraftNames } from "../../src/cms/studio/cms-drafts";
import { clearRevisionCache } from "../../src/cms/studio/cms-release";
import { clearSchemaCache } from "../../src/cms/studio/cms-storage";
import { seedRelease } from "./cms-test-helpers";
import { fakeR2 } from "./fake-r2";

const sqlOf = (db: Database): Sql => ({
  exec: (query, ...bindings) => ({ toArray: () => db.query(query).all(...(bindings as never[])) as never[] }),
});
const ctx: EditorContext = {
  userId: "usr_ana",
  via: "cli",
  owner: { id: "org_1", slug: "acme-org" },
  projectId: "vir_1",
  seed: { previewServerUrl: "https://preview.acme.com", productionUrl: "https://www.acme.com", fastPreviewInPlace: false },
  settingsWriter: true,
};
const RELEASE = "fe6c5e0d97ff-0193a1f2-6800-7c3e-9d2a-4b8e1f0c7a55";
const RELEASE_2 = "fe6c5e0d97fe-0193a1f2-6801-7c3e-9d2a-4b8e1f0c7a56";
const REVISION_RE = /[0-9a-f]{12}-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
/** Each bucket operation's time here (and the purge's): enough that operations sent together overlap. */
const OP_MS = 3;
const LATEST = "sites/acme/latest.json";

/** The measured chain, shared by the bucket and the purge (a fetch). */
const chain = { on: false, ops: [] as string[], ended: 0, rounds: 0 };
const measured = async <T>(label: string, run: () => Promise<T>): Promise<T> => {
  if (!chain.on) return run();
  const depth = chain.ended + 1;
  chain.ops.push(label);
  await new Promise((r) => setTimeout(r, OP_MS));
  try {
    return await run();
  } finally {
    chain.ended = Math.max(chain.ended, depth);
    chain.rounds = Math.max(chain.rounds, depth);
  }
};

const realFetch = globalThis.fetch;
beforeEach(() => {
  clearRevisionCache();
  clearSchemaCache();
  forgetDraftNames();
  setSystemTime(new Date("2026-12-29T12:00:00Z"));
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (String(input).startsWith("https://api.cloudflare.com/")) return measured("purge", async () => Response.json({ success: true }));
    return new Response("not found", { status: 404 }); // the CDN: read R2
  }) as unknown as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});
afterAll(() => {
  setSystemTime();
});

/**
 * A site with a live release of `b0..b{n-1}` (and `lv`, live only) and a draft `d` that holds `b0..b{n-1}`, edited in
 * this object as the editor does (each save a batch `blocks.apply`, `changes.list`, `cms.draft`).
 */
async function withDraft(n: number) {
  const r2 = fakeR2();
  const db = new Database(":memory:");
  const object = new CmsSite(
    { storage: { sql: sqlOf(db) } } as unknown as DurableObjectState,
    { DELIVERY: r2.bucket, CF_PURGE_API_TOKEN: "t", CF_DELIVERY_ZONE_ID: "z" } as never,
  );
  const live: Record<string, unknown> = { lv: { __resolveType: "x", v: "live" } };
  for (let i = 0; i < n; i++) live[`b${i}`] = { __resolveType: "x", v: 0 };
  await seedRelease(createR2DeliveryStore(r2.bucket, { publicOrigin: null }), "acme", RELEASE, live);

  const bucket = r2.bucket as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  /** Another writer: straight to the bucket, not measured, no failure injected. */
  const theirs = Object.fromEntries(["get", "head", "put", "delete", "list"].map((m) => [m, bucket[m]!.bind(r2.bucket)])) as unknown as R2Bucket;
  /** A bucket failure for this object's operations whose `<method> <key>` matches. */
  let failing: RegExp | null = null;
  let injected = 0;
  for (const method of ["get", "head", "put", "delete", "list"]) {
    const run = bucket[method]!.bind(r2.bucket);
    bucket[method] = (...args: unknown[]) => {
      const op = `${method} ${String(args[0])}`;
      return measured(op.replace("sites/acme/", "").replace(/drafts\/[^/]+\//, "drafts/<slug>/").replace(REVISION_RE, "<id>"), async () => {
        if (failing?.test(op)) {
          injected++;
          throw new Error(`injected: ${op}`);
        }
        return run(...args);
      });
    };
  }

  const send = async (path: string, method: string, body?: unknown) => {
    const res = await object.fetch(
      new Request(`https://cms-site/acme/${path}`, {
        method,
        headers: { [CTX_HEADER]: encodeURIComponent(JSON.stringify(ctx)), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      }),
    );
    return { status: res.status, body: (await res.json()) as any };
  };
  const slugs: Record<string, string> = {};
  const versions: Record<string, Record<string, string | null>> = {};
  /** Creates (once) and saves into draft `draft` as the editor does. */
  const save = async (draft: string, set: Record<string, unknown>, deletes: string[] = []) => {
    if (!slugs[draft]) slugs[draft] = (await send("drafts", "POST", { name: draft })).body.slug;
    const v = (versions[draft] ??= {});
    const names = [...Object.keys(set), ...deletes];
    const r = await send(`drafts/${draft}/rpc`, "POST", [
      { jsonrpc: "2.0", id: 1, method: "blocks.apply", params: { set, ...(deletes.length ? { delete: deletes } : {}), ifMatch: Object.fromEntries(names.map((k) => [k, v[k] ?? null])) } },
      { jsonrpc: "2.0", id: 2, method: "changes.list" },
      { jsonrpc: "2.0", id: 3, method: "cms.draft" },
    ]);
    if (r.body[0].error) throw new Error(JSON.stringify(r.body[0].error));
    Object.assign(v, r.body[0].result.versions);
  };
  const keyOf = (draft: string, name: string) => `sites/acme/drafts/${slugs[draft]}/${name}.json`;
  const indexKey = (draft: string) => `sites/acme/drafts/${slugs[draft]}/index.json`;
  /** Bytes as JSON with what changes from run to run made fixed: slugs, and new revision ids in order of appearance. */
  const normal = (value: unknown) => {
    let text = JSON.stringify(value);
    for (const [draft, slug] of Object.entries(slugs)) text = text.replaceAll(slug, `<slug ${draft}>`);
    const ids = new Map<string, string>([
      [RELEASE, "<release 1>"],
      [RELEASE_2, "<release 2>"],
    ]);
    text = text.replace(REVISION_RE, (id) => {
      if (!ids.has(id)) ids.set(id, `<new ${ids.size - 1}>`);
      return ids.get(id)!;
    });
    return JSON.parse(text.replace(/"createdAt":"[^"]*"/g, '"createdAt":"<t>"').replace(/"createdAt":\d+/g, '"createdAt":"<t>"'));
  };
  const latestText = () => r2.objects.get(LATEST)?.text ?? null;
  /** latest.json names only objects that are there: its revision's index.json and meta.json, every block it names. */
  const liveComplete = () => {
    const latest = JSON.parse(latestText()!);
    const missing: string[] = [];
    for (const key of [`sites/acme/revisions/${latest.revision}/index.json`, `sites/acme/revisions/${latest.revision}/meta.json`]) if (!r2.objects.has(key)) missing.push(key);
    for (const entry of Object.values(latest.blocks as Record<string, { version: string }>)) {
      if (entry.version && !r2.objects.has(`sites/acme/blocks/${entry.version}.json`)) missing.push(entry.version);
    }
    return missing;
  };
  /** What the draft holds after: its changes, as the editor's list reads them. */
  const changes = async (draft: string) => {
    const r = await send(`drafts/${draft}/rpc`, "POST", { jsonrpc: "2.0", id: 1, method: "changes.list" });
    return Object.fromEntries(Object.entries(r.body.result.changes as Record<string, { operation?: string; data?: unknown }>).map(([k, c]) => [k, c.operation ?? c]));
  };
  return {
    r2,
    theirs,
    send,
    save,
    slugs,
    keyOf,
    indexKey,
    normal,
    latestText,
    liveComplete,
    changes,
    /** Fails this object's bucket operations that match `re` (null: none); returns how many failed. */
    fail(re: RegExp | null) {
      failing = re;
      const n = injected;
      injected = 0;
      return n;
    },
    /** A publish by someone else: a new live release with `b0` changed (or `changed`). */
    publishTheirs: (changed: Record<string, unknown> = { b0: { __resolveType: "x", v: "published" } }) =>
      seedRelease(createR2DeliveryStore(theirs, { publicOrigin: null }), "acme", RELEASE_2, { ...live, ...changed }),
    /** One publish of `draft`, measured. */
    async publish(draft = "d") {
      chain.on = true;
      chain.ops = [];
      chain.ended = 0;
      chain.rounds = 0;
      try {
        const res = await send(`drafts/${draft}/publish`, "POST", { message: "ship it" });
        return { ...res, ops: chain.ops.filter((o) => o !== "purge"), sequence: [...chain.ops], rounds: chain.rounds };
      } finally {
        chain.on = false;
      }
    },
  };
}
type Site = Awaited<ReturnType<typeof withDraft>>;

/** Runs `hook` once, right after the bucket commits the first write of `key` (another writer landing mid-publish). */
function afterWrite(t: Site, key: string, hook: () => Promise<void>) {
  let done = false;
  const wrapped = t.r2.bucket.put;
  t.r2.bucket.put = (async (k: string, value: string, options?: R2PutOptions) => {
    const out = await wrapped(k, value, options as never);
    if (k === key && out && !done) {
      done = true;
      await hook();
    }
    return out;
  }) as typeof t.r2.bucket.put;
  return () => done;
}

const v = (x: unknown) => ({ __resolveType: "x", v: x });
const editAll = async (t: Site, n: number) => {
  for (let i = 0; i < n; i++) await t.save("d", { [`b${i}`]: v(i + 1) });
};

interface Case {
  name: string;
  draft: number;
  /** After the draft is saved, before the measured publish; returns a check that it ran. */
  setup?: (t: Site) => Promise<(() => boolean) | void>;
  ops: number;
  rounds: number;
  /** The same with the code before the draft's files were read with its index (not checked; for the record). */
  was: { ops: number; rounds: number };
  /** The setup removed objects live names (a damaged bucket): not checked whole. */
  damaged?: true;
}

const cases: Case[] = [
  { name: "a one-block draft", draft: 1, setup: (t) => editAll(t, 1), ops: 9, rounds: 6, was: { ops: 10, rounds: 7 } },
  { name: "a three-block draft", draft: 3, setup: (t) => editAll(t, 3), ops: 15, rounds: 6, was: { ops: 16, rounds: 7 } },
  { name: "a six-block draft", draft: 6, setup: (t) => editAll(t, 6), ops: 24, rounds: 6, was: { ops: 25, rounds: 7 } },
  {
    name: "a set, a delete (tombstone) and a name new to live",
    draft: 3,
    setup: async (t) => {
      await t.save("d", { b0: v(1) });
      await t.save("d", {}, ["b2"]);
      await t.save("d", { fresh: v("new") });
    },
    ops: 14,
    rounds: 6,
    was: { ops: 15, rounds: 7 },
  },
  {
    name: "cold: the object never saw the draft's index (restarted): the files are read after it, as before",
    draft: 3,
    setup: async (t) => {
      await editAll(t, 3);
      forgetDraftNames();
    },
    ops: 15,
    rounds: 7,
    was: { ops: 16, rounds: 7 },
  },
  {
    name: "another writer added a name to the draft since this object read its index: read after it",
    draft: 2,
    setup: async (t) => {
      await editAll(t, 2);
      await t.theirs.put(t.keyOf("d", "theirs"), JSON.stringify({ ...JSON.parse(t.r2.objects.get(t.keyOf("d", "b0"))!.text), data: v("new"), base: null }));
      await t.theirs.put(t.indexKey("d"), JSON.stringify({ names: ["b0", "b1", "theirs"] }));
    },
    ops: 15,
    rounds: 7,
    was: { ops: 16, rounds: 7 },
  },
  {
    name: "another writer dropped a name from the draft since this object read its index: its file is not published",
    draft: 3,
    setup: async (t) => {
      await editAll(t, 3);
      await t.theirs.put(t.indexKey("d"), JSON.stringify({ names: ["b0", "b1"] }));
    },
    ops: 13,
    rounds: 6,
    was: { ops: 13, rounds: 7 },
  },
  {
    name: "live changed a block the draft also changed: publish_conflict, nothing written",
    draft: 2,
    setup: async (t) => {
      await editAll(t, 2);
      await t.publishTheirs();
    },
    ops: 7,
    rounds: 2,
    was: { ops: 7, rounds: 5 },
  },
  {
    name: "live changed three blocks the draft also changed: each conflict with its bodies",
    draft: 3,
    setup: async (t) => {
      await editAll(t, 3);
      await t.publishTheirs({ b0: v("t0"), b1: v("t1"), b2: v("t2") });
    },
    ops: 10,
    rounds: 2,
    was: { ops: 10, rounds: 7 },
  },
  {
    name: "live changed two blocks whose bodies are missing: the first one's error, as read in order",
    draft: 2,
    setup: async (t) => {
      await editAll(t, 2);
      await t.publishTheirs({ b0: v("t0"), b1: v("t1") });
      const latest = JSON.parse(t.latestText()!);
      for (const name of ["b0", "b1"]) t.r2.objects.delete(`sites/acme/blocks/${latest.blocks[name].version}.json`);
    },
    damaged: true,
    ops: 8,
    rounds: 2,
    was: { ops: 6, rounds: 4 },
  },
  {
    name: "the draft equals live: up-to-date",
    draft: 2,
    setup: async (t) => {
      await t.save("d", { b0: v(0) });
    },
    ops: 6,
    rounds: 5,
    was: { ops: 6, rounds: 6 },
  },
  {
    name: "a save lands on a draft file right after the commit: its marker is refused, it stays in the draft",
    draft: 2,
    setup: async (t) => {
      await editAll(t, 2);
      return afterWrite(t, LATEST, async () => {
        const key = t.keyOf("d", "b1");
        await t.theirs.put(key, JSON.stringify({ ...JSON.parse(t.r2.objects.get(key)!.text), data: v("later") }));
      });
    },
    ops: 12,
    rounds: 6,
    was: { ops: 13, rounds: 7 },
  },
];

describe("a publish's answer, what it leaves, its bucket operations and rounds", () => {
  for (const c of cases) {
    test(c.name, async () => {
      const t = await withDraft(c.draft);
      const ran = await c.setup?.(t);
      const out = await t.publish();
      if (ran) expect(ran()).toBe(true);
      expect(t.normal({ status: out.status, answer: out.body, latest: JSON.parse(t.latestText()!), draft: await t.changes("d") })).toMatchSnapshot();
      if (!c.damaged) expect(t.liveComplete()).toEqual([]);
      expect({ ops: out.ops.length, rounds: out.rounds }).toEqual({ ops: c.ops, rounds: c.rounds });
    });
  }

  test("a race lost to another publish: retried over the new live", async () => {
    const t = await withDraft(2);
    await t.save("d", { b1: v(1) });
    let raced = false;
    const wrapped = t.r2.bucket.put;
    t.r2.bucket.put = (async (k: string, value: string, options?: R2PutOptions) => {
      if (k.endsWith("/meta.json") && !raced) {
        raced = true;
        await t.publishTheirs();
      }
      return wrapped(k, value, options as never);
    }) as typeof t.r2.bucket.put;
    const out = await t.publish();
    expect(raced).toBe(true);
    expect(t.normal({ status: out.status, answer: out.body, latest: JSON.parse(t.latestText()!), draft: await t.changes("d") })).toMatchSnapshot();
    expect(t.liveComplete()).toEqual([]);
  });

  test("two drafts published at once: both land, one after the other", async () => {
    const t = await withDraft(3);
    await t.save("d", { b0: v("d") });
    await t.save("e", { b1: v("e") });
    const [a, b] = await Promise.all([t.send("drafts/d/publish", "POST", { message: "d" }), t.send("drafts/e/publish", "POST", { message: "e" })]);
    expect([a.status, b.status, a.body.result, b.body.result]).toEqual([200, 200, "published", "published"]);
    const latest = JSON.parse(t.latestText()!);
    expect([a.body.revision, b.body.revision]).toContain(latest.revision);
    expect(latest.sequence).toBe(3);
    expect(t.normal({ d: await t.changes("d"), e: await t.changes("e"), b0: latest.blocks.b0, b1: latest.blocks.b1 })).toMatchSnapshot();
    expect(t.liveComplete()).toEqual([]);
  });

  test("one draft published twice at once: one publishes, the other is up-to-date", async () => {
    const t = await withDraft(2);
    await editAll(t, 2);
    const both = await Promise.all([t.send("drafts/d/publish", "POST", {}), t.send("drafts/d/publish", "POST", {})]);
    expect(both.map((r) => r.body.result).sort()).toEqual(["published", "up-to-date"]);
    expect(t.liveComplete()).toEqual([]);
    expect(await t.changes("d")).toEqual({});
  });
});

/** Each bucket step of a publish, failing: `committed` when latest.json was already written. */
const steps: Array<{ step: string; op: RegExp; committed: boolean }> = [
  { step: "read latest.json", op: /^get sites\/acme\/latest\.json$/, committed: false },
  { step: "read the draft index", op: /^get .*\/drafts\/[^/]+\/index\.json$/, committed: false },
  { step: "read a draft file", op: /^get .*\/drafts\/[^/]+\/b1\.json$/, committed: false },
  { step: "write a block object", op: /^put .*\/blocks\//, committed: false },
  { step: "write the revision's index.json", op: /^put .*\/revisions\/[^/]+\/index\.json$/, committed: false },
  { step: "write the revision's meta.json", op: /^put .*\/meta\.json$/, committed: false },
  { step: "write latest.json", op: /^put sites\/acme\/latest\.json$/, committed: false },
  { step: "write a draft marker", op: /^put .*\/drafts\/[^/]+\/b1\.json$/, committed: true },
  { step: "write the draft index", op: /^put .*\/drafts\/[^/]+\/index\.json$/, committed: true },
];

describe("a failure at each step: live unchanged before the commit, whole after it", () => {
  for (const s of steps) {
    test(s.step, async () => {
      const t = await withDraft(3);
      await editAll(t, 3);
      const before = t.latestText();
      t.fail(s.op);
      const out = await t.publish();
      expect(t.fail(null)).toBeGreaterThan(0);
      if (!s.committed) expect(t.latestText()).toBe(before);
      else expect(t.latestText()).not.toBe(before);
      expect(t.liveComplete()).toEqual([]);
      expect(t.normal({ status: out.status, answer: out.body, latest: JSON.parse(t.latestText()!), draft: await t.changes("d") })).toMatchSnapshot();
      // Publishing again after the failure finishes the job (or finds nothing new).
      const again = await t.publish();
      expect(again.status).toBe(200);
      expect(await t.changes("d")).toEqual({});
      expect(t.liveComplete()).toEqual([]);
    });
  }
});
