// The editor's save batch (web/editor/cms.ts `save`: `blocks.apply`, `changes.list`, `cms.draft`) through the site object
// over an in-memory R2 whose every operation takes a few milliseconds: what each batch answers (a snapshot taken before
// the reads were put side by side, so old and new answer the same bytes), how many bucket operations it takes, and how
// many of them run one after the other (the rounds: what a save waits on R2, ~50–90 ms each in production).
import { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import type { Sql } from "../../src/cms/drafts-table";
import { createR2DeliveryStore } from "../../src/cms/r2-store";
import { CmsSite, CTX_HEADER, type EditorContext } from "../../src/cms/site-object";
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
/** Each bucket operation's time here: enough that operations sent together overlap. */
const OP_MS = 3;

const realFetch = globalThis.fetch;
beforeEach(() => {
  clearRevisionCache();
  clearSchemaCache();
  setSystemTime(new Date("2026-12-29T12:00:00Z"));
  globalThis.fetch = (async () => new Response("not found", { status: 404 })) as unknown as typeof fetch; // the CDN: read R2
});
afterEach(() => {
  globalThis.fetch = realFetch;
});
afterAll(() => {
  setSystemTime();
});

/**
 * A site with a live release of `b0..b{n-1}` (and `lv`, live only), a draft `d` that holds `b0..b{n-1}`, and a bucket
 * that measures: `ops` the operations since `measure()`, `rounds` the longest chain of them where each began after the
 * one before it ended.
 */
async function withDraft(n: number) {
  const r2 = fakeR2();
  const db = new Database(":memory:");
  const object = new CmsSite({ storage: { sql: sqlOf(db) } } as unknown as DurableObjectState, { DELIVERY: r2.bucket } as never);
  const live: Record<string, unknown> = { lv: { __resolveType: "x", v: "live" } };
  for (let i = 0; i < n; i++) live[`b${i}`] = { __resolveType: "x", v: 0 };
  await seedRelease(createR2DeliveryStore(r2.bucket, { publicOrigin: null }), "acme", RELEASE, live);

  let on = false;
  let ops: string[] = [];
  /** The deepest chain among the operations that already ended. */
  let ended = 0;
  let rounds = 0;
  const bucket = r2.bucket as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  /** Another writer: straight to the bucket, not measured. */
  const theirPut = r2.bucket.put.bind(r2.bucket);
  const theirs = Object.fromEntries(["get", "head", "put", "delete", "list"].map((m) => [m, bucket[m]!.bind(r2.bucket)])) as unknown as R2Bucket;
  for (const method of ["get", "head", "put", "delete", "list"]) {
    const run = bucket[method]!.bind(r2.bucket);
    bucket[method] = async (...args: unknown[]) => {
      if (!on) return run(...args);
      const depth = ended + 1;
      ops.push(`${method} ${String(args[0]).replace(/^sites\/acme\//, "").replace(/drafts\/[^/]+\//, "drafts/<slug>/")}`);
      await new Promise((r) => setTimeout(r, OP_MS));
      try {
        return await run(...args);
      } finally {
        ended = Math.max(ended, depth);
        rounds = Math.max(rounds, depth);
      }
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
    return { status: res.status, timing: res.headers.get("x-do-timing"), body: (await res.json()) as any };
  };
  const created = await send("drafts", "POST", { name: "d" });
  const slug = created.body.slug as string;
  const versions: Record<string, string | null> = {};
  for (let i = 0; i < n; i++) {
    const r = await send("drafts/d/rpc", "POST", { jsonrpc: "2.0", id: 1, method: "blocks.apply", params: { set: { [`b${i}`]: { __resolveType: "x", v: 1 } }, ifMatch: { [`b${i}`]: null } } });
    versions[`b${i}`] = r.body.result.versions[`b${i}`];
  }
  const keyOf = (name: string) => `sites/acme/drafts/${slug}/${name}.json`;
  const indexKey = `sites/acme/drafts/${slug}/index.json`;
  /** Bytes as JSON, with what changes from run to run (the draft's random slug, its row's time) made fixed. */
  const normal = (value: unknown) =>
    JSON.parse(
      JSON.stringify(value)
        .replaceAll(slug, "<slug>")
        .replace(/"createdAt":"[^"]*"/g, '"createdAt":"<t>"')
        .replace(/"createdAt":\d+/g, '"createdAt":"<t>"'),
    );
  const index = await send("drafts/d/rpc", "POST", { jsonrpc: "2.0", id: 1, method: "cms.index", params: {} });
  return {
    r2,
    theirPut,
    /** A publish by someone else: a new live release with `b0` changed. */
    publish: () =>
      seedRelease(createR2DeliveryStore(theirs, { publicOrigin: null }), "acme", RELEASE_2, { ...live, b0: { __resolveType: "x", v: "published" } }),
    /** Live's version of each name. */
    live: Object.fromEntries(Object.entries(index.body.result.entries as Record<string, { version: string }>).map(([k, e]) => [k, e.version])),
    versions,
    keyOf,
    indexKey,
    normal,
    send,
    /** One batch, measured. */
    async batch(calls: unknown[]) {
      on = true;
      ops = [];
      ended = 0;
      rounds = 0;
      try {
        const res = await send("drafts/d/rpc", "POST", calls);
        return { answers: res.body as Array<{ result?: any; error?: any }>, ops: [...ops], rounds, doOps: Number(/^(\d+) ops/.exec(res.timing ?? "")?.[1]) };
      } finally {
        on = false;
      }
    },
  };
}
type Site = Awaited<ReturnType<typeof withDraft>>;

const saveBatch = (apply: Record<string, unknown>) => [
  { jsonrpc: "2.0", id: 1, method: "blocks.apply", params: apply },
  { jsonrpc: "2.0", id: 2, method: "changes.list" },
  { jsonrpc: "2.0", id: 3, method: "cms.draft" },
];
const edit = (t: Site, name: string, v: unknown) => ({ set: { [name]: { __resolveType: "x", v } }, ifMatch: { [name]: t.versions[name] ?? null } });

/** Runs `hook` once, right after the bucket commits the first write of `key` (another writer landing mid-batch). */
function afterWrite(t: Site, key: string, hook: (put: R2Bucket["put"]) => Promise<void>) {
  let done = false;
  const wrapped = t.r2.bucket.put;
  t.r2.bucket.put = (async (k: string, value: string, options?: R2PutOptions) => {
    const out = await wrapped(k, value, options as never);
    if (k === key && out && !done) {
      done = true;
      await hook(t.theirPut);
    }
    return out;
  }) as typeof t.r2.bucket.put;
  return () => done;
}

interface Case {
  name: string;
  draft: number;
  /** The batch's calls (default: the save of `apply`). */
  calls?: (t: Site) => unknown[];
  apply?: (t: Site) => Record<string, unknown>;
  /** Set up before the measured batch (another writer, …); returns a check that it ran. */
  before?: (t: Site) => (() => boolean) | void;
  /** Bucket operations and rounds of the measured batch. */
  ops: number;
  rounds: number;
  /** The same before latest.json, the draft index and its files were read side by side (not checked; for the record). */
  was: { ops: number; rounds: number };
}

const cases: Case[] = [
  { name: "a one-block draft, the block edited again (the usual autosave)", draft: 1, apply: (t) => edit(t, "b0", 2), ops: 6, rounds: 3, was: { ops: 7, rounds: 6 } },
  { name: "a three-block draft, one edited", draft: 3, apply: (t) => edit(t, "b0", 2), ops: 8, rounds: 3, was: { ops: 9, rounds: 6 } },
  { name: "a six-block draft, one edited", draft: 6, apply: (t) => edit(t, "b0", 2), ops: 11, rounds: 3, was: { ops: 12, rounds: 6 } },
  { name: "a six-block draft, two edited", draft: 6, apply: (t) => ({ set: { b0: { __resolveType: "x", v: 2 }, b3: { __resolveType: "x", v: 2 } }, ifMatch: { b0: t.versions.b0, b3: t.versions.b3 } }), ops: 13, rounds: 4, was: { ops: 14, rounds: 7 } },
  { name: "a name new to the draft (its index is written)", draft: 2, apply: () => ({ set: { fresh: { __resolveType: "x", v: 1 } }, ifMatch: { fresh: null } }), ops: 10, rounds: 6, was: { ops: 10, rounds: 7 } },
  { name: "a live block saved into the draft for the first time, with ifLive", draft: 1, apply: (t) => ({ set: { lv: { __resolveType: "x", v: "mine" } }, ifMatch: { lv: null }, ifLive: { lv: t.live.lv } }), ops: 9, rounds: 6, was: { ops: 9, rounds: 7 } },
  { name: "ifLive moved (Conflict with live's copy)", draft: 1, apply: () => ({ set: { lv: { __resolveType: "x", v: "mine" } }, ifMatch: { lv: null }, ifLive: { lv: "an-older-live-version" } }), ops: 7, rounds: 5, was: { ops: 7, rounds: 6 } },
  { name: "a delete (tombstone)", draft: 3, apply: (t) => ({ delete: ["b2"], ifMatch: { b2: t.versions.b2 } }), ops: 8, rounds: 3, was: { ops: 9, rounds: 6 } },
  { name: "a stale guard (Conflict): changes.list and cms.draft still answer", draft: 2, apply: () => ({ set: { b0: { __resolveType: "x", v: 9 } }, ifMatch: { b0: "stale-version" } }), ops: 10, rounds: 3, was: { ops: 10, rounds: 6 } },
  {
    name: "another writer changes a draft file right after the save's write",
    draft: 2,
    apply: (t) => edit(t, "b0", 2),
    before: (t) =>
      afterWrite(t, t.keyOf("b0"), async (put) => {
        const key = t.keyOf("b1");
        await put(key, JSON.stringify({ ...JSON.parse(t.r2.objects.get(key)!.text), data: { __resolveType: "x", v: "theirs" } }));
      }),
    ops: 7,
    rounds: 3,
    was: { ops: 8, rounds: 6 },
  },
  {
    name: "another writer adds a name to the draft right after the save's write (read after the index)",
    draft: 2,
    apply: (t) => edit(t, "b0", 2),
    before: (t) =>
      afterWrite(t, t.keyOf("b0"), async (put) => {
        await put(t.keyOf("theirs"), JSON.stringify({ ...JSON.parse(t.r2.objects.get(t.keyOf("b1"))!.text), data: { __resolveType: "x", v: "new" } }));
        await put(t.indexKey, JSON.stringify({ names: ["b0", "b1", "theirs"] }));
      }),
    ops: 8,
    rounds: 4,
    was: { ops: 9, rounds: 6 },
  },
  {
    name: "another writer drops a name from the draft right after the save's write",
    draft: 3,
    apply: (t) => edit(t, "b0", 2),
    before: (t) =>
      afterWrite(t, t.keyOf("b0"), async (put) => {
        await put(t.indexKey, JSON.stringify({ names: ["b0", "b1"] }));
      }),
    ops: 8,
    rounds: 3,
    was: { ops: 8, rounds: 6 },
  },
  {
    name: "a publish lands right after the save's write: changes.list and cms.draft both see it",
    draft: 2,
    apply: (t) => edit(t, "b0", 2),
    before: (t) =>
      afterWrite(t, t.keyOf("b0"), async () => {
        await t.publish();
      }),
    ops: 7,
    rounds: 3,
    was: { ops: 8, rounds: 6 },
  },
  {
    name: "a batch with no write (the page's first read): no read skipped",
    draft: 3,
    calls: () => [
      { jsonrpc: "2.0", id: 1, method: "cms.index", params: {} },
      { jsonrpc: "2.0", id: 2, method: "changes.list" },
      { jsonrpc: "2.0", id: 3, method: "cms.draft" },
    ],
    ops: 14,
    rounds: 4,
    was: { ops: 14, rounds: 6 },
  },
];

describe("the save batch's answers, bucket operations and rounds", () => {
  for (const c of cases) {
    test(c.name, async () => {
      const t = await withDraft(c.draft);
      // A save before the measured one, as the editor does: the draft's objects as a session leaves them.
      if (c.draft > 0 && !c.calls) {
        const warm = await t.batch(saveBatch(edit(t, "b0", 1.5)));
        t.versions.b0 = warm.answers[0]!.result.versions.b0;
      }
      const ran = c.before?.(t);
      const out = await t.batch(c.calls ? c.calls(t) : saveBatch(c.apply!(t)));
      if (ran) expect(ran()).toBe(true);
      expect(t.normal(out.answers)).toMatchSnapshot();
      expect({ ops: out.ops.length, rounds: out.rounds }).toEqual({ ops: c.ops, rounds: c.rounds });
      // After a write, changes.list and cms.draft answer what they answer on their own right after the batch.
      if (!c.calls) {
        const alone = await t.batch([
          { jsonrpc: "2.0", id: 2, method: "changes.list" },
          { jsonrpc: "2.0", id: 3, method: "cms.draft" },
        ]);
        expect(JSON.stringify(out.answers.slice(1))).toBe(JSON.stringify(alone.answers));
      }
    });
  }
});
