// The editor's RUM: POST /rum (src/rum.ts) checks, bounds and writes the flows to D1; the loop's p50 / p95 query; and
// the page's batcher (web/editor/rum.ts).
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { handleRum, pruneRum, readCapped, recordRum, rumQuantiles, rumRows, scheduledRum, underMemoryRate, underRate, type RumRow } from "../src/rum";
import { RUM_BODY_MAX, RUM_KEEP_DAYS, RumReport } from "../src/rum-schema";
import { beaconSend, rumBatcher, rumSessionId, startEditorRum } from "../web/editor/rum";
import { reportEditorFlow, setEditorFlowSink } from "../web/editor/perf";

/** A D1 over bun:sqlite with the real migration: prepare/bind/all/run/batch. */
function d1() {
  const db = new Database(":memory:");
  db.exec(readFileSync(new URL("../migrations/0001_rum_editor_flow.sql", import.meta.url), "utf8"));
  const stmt = (sql: string, args: unknown[] = []) => ({
    bind: (...a: unknown[]) => stmt(sql, a),
    all: async <T>() => ({ results: db.query(sql).all(...(args as never[])) as T[] }),
    run: async () => ({ success: true, meta: { changes: db.query(sql).run(...(args as never[])).changes } }),
  });
  return {
    db,
    rows: () => db.query("SELECT * FROM rum_editor_flow ORDER BY id").all() as Array<RumRow & { id: number }>,
    api: {
      prepare: (sql: string) => stmt(sql),
      batch: async (list: Array<{ run(): Promise<unknown> }>) => {
        db.exec("BEGIN");
        try {
          for (const x of list) await x.run();
          db.exec("COMMIT");
        } catch (e) {
          db.exec("ROLLBACK");
          throw e;
        }
        return [];
      },
    } as unknown as D1Database,
  };
}

const ORIGIN = "https://editor.test";
const event = (over: Record<string, unknown> = {}) => ({ flow: "save", outcome: "ok", duration_ms: 412.4, ago_ms: 1000, props: { backend: "v8_hosted", blocks: 1, rounds: 1 }, ...over });
const report = (over: Record<string, unknown> = {}) => ({ v: 1, sid: "AbCdEfGh12345678", build: "2a4ae1c", org: "demo-storefront", site: "demo-storefront", events: [event()], ...over });
let ip = 0;
const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request(`${ORIGIN}/rum`, {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { origin: ORIGIN, "content-type": "text/plain", "cf-connecting-ip": `10.0.0.${++ip}`, ...headers },
  });
/** Runs handleRum and waits for its background write. */
async function send(req: Request, env: Parameters<typeof handleRum>[1], now = 1_800_000_000_000) {
  const waits: Promise<unknown>[] = [];
  const res = await handleRum(req, env, { waitUntil: (p) => void waits.push(p) }, now);
  await Promise.all(waits);
  return res;
}

describe("POST /rum", () => {
  test("a valid report: 204 and one row per event, with the Worker's time", async () => {
    const db = d1();
    const res = await send(post(report({ events: [event(), event({ flow: "publish", props: { mode: "hosted", published: false } })] })), { RUM: db.api });
    expect(res.status).toBe(204);
    const rows = db.rows();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ ts: 1_800_000_000_000 - 1000, sid: "AbCdEfGh12345678", org: "demo-storefront", site: "demo-storefront", build: "2a4ae1c", flow: "save", outcome: "ok", duration_ms: 412 });
    expect(JSON.parse(rows[0]!.props)).toEqual({ backend: "v8_hosted", blocks: 1, rounds: 1 });
    expect(JSON.parse(rows[1]!.props)).toEqual({ mode: "hosted", published: false });
  });

  test("another origin, or none: 403, nothing written", async () => {
    const db = d1();
    expect((await send(post(report(), { origin: "https://evil.test" }), { RUM: db.api })).status).toBe(403);
    const none = post(report());
    none.headers.delete("origin");
    expect((await send(none, { RUM: db.api })).status).toBe(403);
    expect(db.rows()).toHaveLength(0);
  });

  test("too large: 413, by its Content-Length before any read, or by its bytes", async () => {
    const db = d1();
    expect((await send(post(report(), { "content-length": String(RUM_BODY_MAX + 1) }), { RUM: db.api })).status).toBe(413);
    expect((await send(post(`${JSON.stringify(report())}${" ".repeat(RUM_BODY_MAX)}`), { RUM: db.api })).status).toBe(413);
    expect(db.rows()).toHaveLength(0);
  });

  test("the limit is in bytes: 6 000 three-byte characters (18 KB) are refused, though under 16 K characters", async () => {
    const body = JSON.stringify(report({ events: [event({ props: { backend: "€".repeat(6000) } })] }));
    expect(body.length).toBeLessThan(RUM_BODY_MAX);
    expect(new TextEncoder().encode(body).byteLength).toBeGreaterThan(RUM_BODY_MAX);
    expect((await send(post(body), { RUM: d1().api })).status).toBe(413);
  });

  test("without Content-Length, the stream is cut at the limit and not read to its end", async () => {
    let pulled = 0;
    const chunk = new Uint8Array(4096).fill(32);
    const stream = new ReadableStream<Uint8Array>({
      pull(c) {
        pulled++;
        if (pulled > 1000) return c.close(); // 4 MB, never reached
        c.enqueue(chunk);
      },
    });
    const req = new Request(`${ORIGIN}/rum`, { method: "POST", body: stream, headers: { origin: ORIGIN }, duplex: "half" } as RequestInit);
    expect(req.headers.get("content-length")).toBeNull();
    expect(await readCapped(req)).toBeNull();
    expect(pulled).toBeLessThan(10);
  });

  test("not a report: 400", async () => {
    const env = { RUM: d1().api };
    expect((await send(post("{not json"), env)).status).toBe(400);
    expect((await send(post(report({ v: 2 })), env)).status).toBe(400);
    expect((await send(post(report({ sid: "ana@example.com" })), env)).status).toBe(400);
    expect((await send(post(report({ build: "a b" })), env)).status).toBe(400);
    expect((await send(post(report({ site: "https://x.test/p" })), env)).status).toBe(400);
    expect((await send(post(report({ events: [] })), env)).status).toBe(400);
    expect((await send(post(report({ events: Array.from({ length: 21 }, () => event()) })), env)).status).toBe(400);
  });

  test("without the Rate Limiting binding: the isolate's memory, 10 a minute per address", async () => {
    const env = { RUM: d1().api };
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) statuses.push((await send(post(report(), { "cf-connecting-ip": "10.9.9.9" }), env)).status);
    expect(statuses.slice(0, 10).every((s) => s === 204)).toBe(true);
    expect(statuses.slice(10)).toEqual([429, 429]);
    expect(underMemoryRate("10.9.9.9", 1_800_000_000_000 + 61_000)).toBe(true); // the next minute
  });

  test("with the binding: it decides, keyed by the client address", async () => {
    const keys: string[] = [];
    const RUM_LIMIT = { limit: async ({ key }: { key: string }) => (keys.push(key), { success: keys.length <= 1 }) };
    const env = { RUM: d1().api, RUM_LIMIT };
    expect((await send(post(report(), { "cf-connecting-ip": "10.1.1.1" }), env)).status).toBe(204);
    expect((await send(post(report(), { "cf-connecting-ip": "10.1.1.1" }), env)).status).toBe(429);
    expect(keys).toEqual(["rum:10.1.1.1", "rum:10.1.1.1"]);
  });

  test("a binding that fails falls back to the memory limit", async () => {
    const RUM_LIMIT = { limit: async () => Promise.reject(new Error("down")) };
    expect(await underRate({ RUM_LIMIT }, "10.2.2.2")).toBe(true);
  });

  test("a Preview without D1: 204, nothing to write", async () => {
    expect((await send(post(report()), {})).status).toBe(204);
  });
});

describe("what is kept of an event (no PII)", () => {
  const rowsOf = (events: unknown[]) => rumRows(RumReport.parse(report({ events })), 1_800_000_000_000);

  test("an event with an unknown flow or outcome, or a duration out of 0..1 h, is dropped; the others stay", () => {
    const rows = rowsOf([event({ flow: "boot" }), event({ outcome: "maybe" }), event({ duration_ms: -1 }), event({ duration_ms: 3_600_001 }), event({ duration_ms: "12" }), event()]);
    expect(rows).toHaveLength(1);
  });

  test("unknown props and texts that could carry content are dropped", () => {
    const [row] = rowsOf([
      event({
        outcome: "error",
        email: "ana@example.com",
        props: {
          backend: "v8_hosted",
          email: "ana@example.com",
          message: "block home failed",
          error_kind: "Error: ana@example.com",
          error_code: "https://site.example/p?x=1",
          source: "somewhere-else",
          user_id: "usr_123",
          blocks: "1",
          error_status: 409,
        },
      }),
    ]);
    expect(JSON.parse(row!.props)).toEqual({ backend: "v8_hosted", error_status: 409 });
    expect(JSON.stringify(row)).not.toContain("ana@example.com");
    expect(JSON.stringify(row)).not.toContain("usr_123");
  });

  test("an event that waited more than 1 h (a tab asleep) is kept, with its time; a day is the most", () => {
    const now = 1_800_000_000_000;
    const rows = rumRows(RumReport.parse(report({ events: [event({ ago_ms: 3 * 3_600_000 }), event({ ago_ms: 86_400_001 })] })), now);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.ts).toBe(now - 3 * 3_600_000);
  });

  test("a CMS error's kind and JSON-RPC code stay", () => {
    const [row] = rowsOf([event({ outcome: "error", props: { error_kind: "CmsError", error_code: -32002, error_status: 200 } })]);
    expect(JSON.parse(row!.props)).toEqual({ error_kind: "CmsError", error_code: -32002, error_status: 200 });
  });
});

test("the server's share of a save stays (perf.ts saveTiming)", () => {
  const [row] = rumRows(RumReport.parse(report({ events: [event({ flow: "save", props: { server_ms: 470, do_ms: 420, do_run_ms: 180 } })] })), 1_800_000_000_000);
  expect(JSON.parse(row!.props)).toEqual({ server_ms: 470, do_ms: 420, do_run_ms: 180 });
});

test("a save's conflict props stay (perf.ts saveConflictProps); an unknown reason or timing word is dropped", () => {
  const props = { rounds: 2, rebase_reason: "draft_emptied", first_round_ms: 900, rebase_ms: 2100, reconcile_read_ms: 300, server_timing: "present", last_server_ms: 470, last_do_ms: 420, last_do_run_ms: 180, last_do_ops: 7, last_do_r2_ms: 140, last_do_wait_ms: 3 };
  const [row] = rumRows(RumReport.parse(report({ events: [event({ flow: "save", props })] })), 1_800_000_000_000);
  expect(JSON.parse(row!.props)).toEqual(props);
  const [bad] = rumRows(RumReport.parse(report({ events: [event({ flow: "save", props: { rebase_reason: "someone", server_timing: "maybe", rebase_ms: -1, last_do_ops: 1.5 } })] })), 1_800_000_000_000);
  expect(JSON.parse(bad!.props)).toEqual({});
});

test("content_change's save calls stay (perf.ts contentChangeTracker)", () => {
  const props = { kind: "edit", writes: 3, saves: 7, save_ms: 10850, save_busy_ms: 8100, save_wait_ms: 2400, preview_ms: 900 };
  const [row] = rumRows(RumReport.parse(report({ events: [event({ flow: "content_change", props })] })), 1_800_000_000_000);
  expect(JSON.parse(row!.props)).toEqual(props);
  const [bad] = rumRows(RumReport.parse(report({ events: [event({ flow: "content_change", props: { saves: -1, save_busy_ms: -5, save_wait_ms: "1" } })] })), 1_800_000_000_000);
  expect(JSON.parse(bad!.props)).toEqual({});
});

test("section_open's wait for saved blocks stays (perf.ts reportSectionOpen)", () => {
  const props = { source: "list", waited_blocks: 2, blocks_failed: 0, blocks_outcome: "ok", final_ms: 840 };
  const [row] = rumRows(RumReport.parse(report({ events: [event({ flow: "section_open", props })] })), 1_800_000_000_000);
  expect(JSON.parse(row!.props)).toEqual(props);
  const [bad] = rumRows(RumReport.parse(report({ events: [event({ flow: "section_open", props: { waited_blocks: -1, blocks_outcome: "needs_input" } })] })), 1_800_000_000_000);
  expect(JSON.parse(bad!.props)).toEqual({});
});

describe("the loop's query", () => {
  test("p50 / p95 of ok flows by build, and the count of the others, in the window", async () => {
    const db = d1();
    const at = 1_800_000_000_000;
    const rows: RumRow[] = [];
    const row = (flow: string, build: string, duration_ms: number, outcome = "ok", ts = at): RumRow => ({ ts, sid: "s", org: "o", site: "s", build, flow, outcome, duration_ms, props: "{}" });
    for (let i = 1; i <= 100; i++) rows.push(row("save", "b1", i * 10));
    rows.push(row("save", "b1", 99_999, "error"));
    for (const d of [100, 200, 300]) rows.push(row("save", "b2", d));
    rows.push(row("publish", "b1", 1, "needs_input"));
    rows.push(row("save", "b1", 5, "ok", at - 10 * 86_400_000)); // out of the window
    await recordRum(db.api, rows);
    const q = await rumQuantiles(db.api, at - 86_400_000, at + 1);
    expect(q).toEqual([
      { flow: "publish", build: "b1", total: 1, not_ok: 1, ok: 0, p50: null, p95: null },
      { flow: "save", build: "b1", total: 101, not_ok: 1, ok: 100, p50: 500, p95: 950 },
      { flow: "save", build: "b2", total: 3, not_ok: 0, ok: 3, p50: 200, p95: 300 },
    ]);
  });

  test("a failed insert does not throw", async () => {
    const bad = { prepare: () => ({ bind: () => ({}) }), batch: async () => Promise.reject(new Error("D1 down")) } as unknown as D1Database;
    const err = console.error;
    console.error = () => {};
    try {
      await expect(recordRum(bad, rumRows(RumReport.parse(report()), 1))).resolves.toBeUndefined();
    } finally {
      console.error = err;
    }
  });
});

describe("the daily prune", () => {
  const DAY = 86_400_000;
  const now = 1_800_000_000_000;
  const cutoff = now - RUM_KEEP_DAYS * DAY;
  const row = (ts: number): RumRow => ({ ts, sid: "s", org: "o", site: "s", build: "b", flow: "save", outcome: "ok", duration_ms: 1, props: "{}" });

  test("deletes the old rows, keeps the recent ones and the one at the exact limit", async () => {
    const db = d1();
    await recordRum(db.api, [row(cutoff - 1), row(cutoff - 10 * DAY), row(cutoff), row(cutoff + 1), row(now)]);
    expect(await pruneRum(db.api, now)).toBe(2);
    expect(db.rows().map((r) => r.ts)).toEqual([cutoff, cutoff + 1, now]);
  });

  test("a backlog goes in several batches, at most the cap per run", async () => {
    const db = d1();
    await recordRum(db.api, [...Array.from({ length: 25 }, (_, i) => row(cutoff - 1 - i)), row(now)]);
    const sqls: string[] = [];
    const spy = { prepare: (sql: string) => (sqls.push(sql), db.api.prepare(sql)) } as unknown as D1Database;
    expect(await pruneRum(spy, now, { batch: 10, maxBatches: 2 })).toBe(20); // capped: 2 batches of 10
    expect(db.rows()).toHaveLength(6);
    expect(await pruneRum(db.api, now, { batch: 10, maxBatches: 2 })).toBe(5); // the next run ends it
    expect(db.rows().map((r) => r.ts)).toEqual([now]);
  });

  test("a failed DELETE throws, so the cron run fails", async () => {
    const bad = { prepare: () => ({ bind: () => ({ run: async () => Promise.reject(new Error("D1 timeout")) }) }) } as unknown as D1Database;
    await expect(scheduledRum({ RUM: bad }, now)).rejects.toThrow("D1 timeout");
  });

  test("no RUM binding (a Preview): the cron does nothing", async () => {
    expect(await scheduledRum({}, now)).toBe(0);
  });
});

describe("the page's batcher", () => {
  afterEach(() => setEditorFlowSink(null));
  const flow = (n: number) => ({ flow: "save", outcome: "ok", duration_ms: n, editor: "v8", backend: "v8_hosted" });
  function make(flushAt = 3) {
    const sent: Array<{ url: string; body: Record<string, unknown> }> = [];
    let t = 1000;
    const b = rumBatcher({ url: `${ORIGIN}/rum`, build: "2a4ae1c", sid: "AbCdEfGh12345678", flushAt, now: () => t, send: (url, body) => sent.push({ url, body: JSON.parse(body) }) });
    return { b, sent, tick: (ms: number) => (t += ms) };
  }

  test("a report goes every N events, with the site, build and session, and how long ago each ended", () => {
    const { b, sent, tick } = make(3);
    b.setSite("demo-storefront", "demo-storefront");
    b.push(flow(1));
    tick(500);
    b.push(flow(2));
    expect(sent).toHaveLength(0);
    b.push(flow(3));
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe(`${ORIGIN}/rum`);
    expect(sent[0]!.body).toMatchObject({ v: 1, sid: "AbCdEfGh12345678", build: "2a4ae1c", org: "demo-storefront", site: "demo-storefront" });
    const events = sent[0]!.body.events as Array<Record<string, unknown>>;
    expect(events.map((e) => e.ago_ms)).toEqual([500, 0, 0]);
    expect(events[0]).toEqual({ flow: "save", outcome: "ok", duration_ms: 1, ago_ms: 500, props: { backend: "v8_hosted" } });
    // Every report the Worker would take.
    expect(RumReport.safeParse(sent[0]!.body).success).toBe(true);
  });

  test("a new site sends the events of the old one first", () => {
    const { b, sent } = make(10);
    b.setSite("org-a", "site-a");
    b.push(flow(1));
    b.setSite("org-a", "site-a");
    expect(sent).toHaveLength(0);
    b.setSite("org-b", "site-b");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toMatchObject({ org: "org-a", site: "site-a" });
  });

  test("a slug the Worker would refuse goes as null", () => {
    const { b, sent } = make(1);
    b.setSite("ana@example.com", "a b");
    b.push(flow(1));
    expect(sent[0]!.body).toMatchObject({ org: null, site: null });
  });

  test("a large flush is split into reports the Worker takes", () => {
    const { b, sent } = make(1000);
    for (let i = 0; i < 45; i++) b.push(flow(i));
    b.flush();
    expect(sent.map((s) => (s.body.events as unknown[]).length)).toEqual([20, 20, 5]);
    for (const s of sent) expect(JSON.stringify(s.body).length).toBeLessThan(RUM_BODY_MAX);
    b.flush();
    expect(sent).toHaveLength(3);
  });

  test("a report also goes RUM_FLUSH_MS after the oldest waiting event: a tab left open loses none", async () => {
    const sent: string[] = [];
    const b = rumBatcher({ url: "u", build: "b", flushAt: 10, flushMs: 20, send: (_u, body) => sent.push(body) });
    b.push(flow(1));
    b.push(flow(2));
    expect(sent).toHaveLength(0);
    await new Promise((r) => setTimeout(r, 40));
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0]!).events).toHaveLength(2);
    await new Promise((r) => setTimeout(r, 40));
    expect(sent).toHaveLength(1); // nothing waiting, no empty report
  });

  test("a send that throws does not break the editor", () => {
    const b = rumBatcher({ url: "x", build: "b", flushAt: 1, send: () => {
      throw new Error("no network");
    } });
    expect(() => b.push(flow(1))).not.toThrow();
  });

  test("the beacon, or a fetch with keepalive when it is refused", async () => {
    const calls: Array<[string, RequestInit]> = [];
    const doFetch = (async (url: string, init: RequestInit) => (calls.push([url, init]), new Response(null, { status: 204 }))) as unknown as typeof fetch;
    beaconSend({ sendBeacon: () => true }, doFetch)("u", "b");
    expect(calls).toHaveLength(0);
    beaconSend({ sendBeacon: () => false }, doFetch)("u", "b");
    beaconSend(undefined, doFetch)("u", "b");
    expect(calls).toHaveLength(2);
    expect(calls[0]![1]).toMatchObject({ method: "POST", body: "b", keepalive: true, credentials: "omit" });
  });

  test("startEditorRum: perf.ts's events go out at pagehide and when the page is hidden", () => {
    const listeners: Record<string, () => void> = {};
    const doc = { visibilityState: "visible" as DocumentVisibilityState, addEventListener: (n: string, f: () => void) => void (listeners[`doc:${n}`] = f) };
    const win = { document: doc, addEventListener: (n: string, f: () => void) => void (listeners[`win:${n}`] = f) };
    const bodies: string[] = [];
    const rum = startEditorRum(ORIGIN, win as never, (url, body) => {
      expect(url).toBe(`${ORIGIN}/rum`);
      bodies.push(body);
    })!;
    rum.setSite("demo-storefront", "demo-storefront");
    reportEditorFlow("section_open", "ok", performance.now(), { source: "list", backend: "v8_hosted" });
    listeners["doc:visibilitychange"]!();
    expect(bodies).toHaveLength(0); // still visible
    doc.visibilityState = "hidden";
    listeners["doc:visibilitychange"]!();
    expect(bodies).toHaveLength(1);
    reportEditorFlow("save", "ok", performance.now(), { backend: "v8_hosted" });
    listeners["win:pagehide"]!();
    expect(bodies).toHaveLength(2);
    expect(JSON.parse(bodies[1]!).events[0].flow).toBe("save");
  });

  test("no editor origin (an opaque srcdoc page): nothing starts", () => {
    expect(startEditorRum(null)).toBeNull();
  });

  test("the session id is random and fits the schema", () => {
    const a = rumSessionId();
    expect(a).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(rumSessionId()).not.toBe(a);
  });
});
