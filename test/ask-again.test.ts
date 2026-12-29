// A read that gets no answer is asked again (web/editor/ask-again.ts): in an MCP host, under the sign-in gate, and with
// fetch on the standalone page. A write never goes out twice.
import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { onlyReads, READ_RPC } from "../src/cms/names";
import { CMS_TOOLS } from "../src/cms/tools";
import { SIGNED_OUT } from "../src/signed-out";
import { againForReads, askAgain, fetchAgain } from "../web/editor/ask-again";
import { CmsClient, CmsError, UNAVAILABLE } from "../web/editor/cms";
import { signInGate } from "../web/sign-in";

const realFetch = globalThis.fetch;
beforeEach(() => void jest.useFakeTimers());
afterEach(() => {
  jest.useRealTimers();
  globalThis.fetch = realFetch;
});

const flush = async () => {
  for (let i = 0; i < 100; i++) await Promise.resolve();
};
const wait = async (ms: number) => {
  await flush();
  jest.advanceTimersByTime(ms);
  await flush();
};
/** What a promise came to so far. A test never waits for one: a promise that hangs would hang the run. */
const watched = <T>(p: Promise<T>) => {
  const s: { value?: T; error?: string } = {};
  p.then(
    (v) => (s.value = v),
    (e: Error) => (s.error = e.message),
  );
  return s;
};
/** Calls that the test answers itself, one by one. */
function pending<T>() {
  const asks: Array<{ signal: AbortSignal; heard: () => void; answer: (a: T) => void; fail: (e: Error) => void }> = [];
  const ask = (signal: AbortSignal, heard: () => void) => new Promise<T>((answer, fail) => asks.push({ signal, heard, answer, fail }));
  return { asks, ask };
}
const never = () => false;

describe("askAgain", () => {
  test("an answer in time: one ask, and nothing is cancelled", async () => {
    const { asks, ask } = pending<string>();
    const got = watched(askAgain(ask, never));
    await wait(9_999);
    asks[0]!.answer("a");
    await flush();
    expect(got).toEqual({ value: "a" });
    await wait(120_000);
    expect(asks).toHaveLength(1);
    expect(asks[0]!.signal.aborted).toBe(false);
  });

  test("no answer: asked again after 10 s, and the first one is cancelled when the second answers", async () => {
    const { asks, ask } = pending<string>();
    const got = watched(askAgain(ask, never));
    await wait(10_000);
    expect(asks).toHaveLength(2);
    asks[1]!.answer("b");
    await flush();
    expect(got).toEqual({ value: "b" });
    expect(asks.map((a) => a.signal.aborted)).toEqual([true, false]);
    await wait(120_000);
    expect(asks).toHaveLength(2);
  });

  test("an answer that is only slow is still taken", async () => {
    const { asks, ask } = pending<string>();
    const got = watched(askAgain(ask, never));
    await wait(10_000);
    asks[0]!.answer("a");
    await flush();
    expect(got).toEqual({ value: "a" });
    expect(asks.map((a) => a.signal.aborted)).toEqual([false, true]);
  });

  test("three asks and no answer: it fails after a minute", async () => {
    const { asks, ask } = pending<string>();
    const got = watched(askAgain(ask, never));
    await wait(10_000);
    await wait(20_000);
    await wait(29_999);
    expect(asks).toHaveLength(3);
    expect(got).toEqual({});
    await wait(1);
    expect(got).toEqual({ error: "No answer" });
    expect(asks.every((a) => a.signal.aborted)).toBe(true);
    await wait(120_000);
    expect(asks).toHaveLength(3);
  });

  test("an ask that fails is made again after a pause, and the third failure is the result", async () => {
    const { asks, ask } = pending<string>();
    const got = watched(askAgain(ask, (a) => a === "503"));
    asks[0]!.fail(new Error("Failed to fetch"));
    await wait(499);
    expect(asks).toHaveLength(1);
    await wait(1);
    asks[1]!.answer("503");
    await wait(1_000);
    expect(asks).toHaveLength(3);
    asks[2]!.answer("503");
    await flush();
    expect(got).toEqual({ value: "503" });
    await wait(120_000);
    expect(asks).toHaveLength(3);
  });

  test("while an earlier ask waits, a failure changes nothing", async () => {
    const { asks, ask } = pending<string>();
    const got = watched(askAgain(ask, never));
    await wait(10_000);
    asks[1]!.fail(new Error("Failed to fetch"));
    await wait(19_999);
    expect(asks).toHaveLength(2);
    asks[0]!.answer("a");
    await flush();
    expect(got).toEqual({ value: "a" });
  });

  test("an answer that arrives in parts is not silence", async () => {
    const { asks, ask } = pending<string>();
    const got = watched(askAgain(ask, never));
    for (let i = 0; i < 20; i++) {
      await wait(9_000);
      asks[0]!.heard();
    }
    expect(asks).toHaveLength(1);
    asks[0]!.answer("a");
    await flush();
    expect(got).toEqual({ value: "a" });
  });
});

describe("which calls only read", () => {
  test("the CMS tools that the server marks read only, and no other", () => {
    for (const [name, def] of Object.entries(CMS_TOOLS)) if (name !== "content_rpc") expect([name, onlyReads(name)]).toEqual([name, def.annotations.readOnlyHint]);
    for (const name of ["open_site_editor", "upload_asset", "create_site", "hosting_call", "not_a_tool"]) expect(onlyReads(name)).toBe(false);
  });

  test("a content batch with one write is a write", () => {
    const calls = [...READ_RPC].map((method) => ({ method }));
    expect(onlyReads("content_rpc", { draft: "d", calls })).toBe(true);
    for (const method of ["blocks.apply", "blocks.rename", "changes.discard", "later.method"]) expect(onlyReads("content_rpc", { draft: "d", calls: [...calls, { method }] })).toBe(false);
    expect(onlyReads("content_rpc", { draft: "d", calls: [] })).toBe(false);
    expect(onlyReads("content_rpc")).toBe(false);
  });
});

describe("in an MCP host", () => {
  type Answer = { isError?: boolean; structuredContent?: any };
  function host() {
    const calls: Array<{ params: { name: string }; options?: { signal?: AbortSignal; timeout?: number }; answer: (a: Answer) => void; fail: (e: Error) => void }> = [];
    const call = againForReads((params, options) => new Promise<Answer>((answer, fail) => calls.push({ params, options, answer, fail })));
    return { calls, call };
  }

  test("a read is asked again, with a limit after its own; a save, a publish and a call with options are not", async () => {
    const { calls, call } = host();
    void call({ name: "get_draft", arguments: { draft: "d" } });
    await wait(10_000);
    expect(calls).toHaveLength(2);
    expect(calls.every((c) => c.options!.timeout! > 60_000)).toBe(true);
    calls[1]!.answer({ structuredContent: {} });
    await flush();
    calls.length = 0;
    void call({ name: "content_rpc", arguments: { draft: "d", calls: [{ method: "blocks.apply" }, { method: "changes.list" }] } });
    void call({ name: "publish", arguments: { draft: "d" } });
    const signal = new AbortController().signal;
    void call({ name: "list_assets", arguments: {} }, { signal });
    await wait(120_000);
    expect(calls.map((c) => c.params.name)).toEqual(["content_rpc", "publish", "list_assets"]);
    expect(calls.map((c) => c.options)).toEqual([undefined, undefined, { signal }]);
  });

  test("a refusal is an answer, with a status or without; an error of the server or of the host is asked again", async () => {
    for (const structuredContent of [{ status: 403, error: "no" }, undefined]) {
      const { calls, call } = host();
      const refused = watched(call({ name: "site_access" }));
      calls[0]!.answer({ isError: true, structuredContent });
      await wait(60_000);
      expect(refused.value).toEqual({ isError: true, structuredContent });
      expect(calls).toHaveLength(1);
    }
    const { calls, call } = host();
    const read = watched(call({ name: "list_drafts" }));
    calls[0]!.answer({ isError: true, structuredContent: { status: 500, code: "internal" } });
    await wait(500);
    calls[1]!.fail(new Error("MCP error -32603"));
    await wait(1_000);
    calls[2]!.answer({ structuredContent: { drafts: [] } });
    await flush();
    expect(read.value).toEqual({ structuredContent: { drafts: [] } });
  });

  test("the time a person takes to sign in is not silence", async () => {
    let signedIn = false;
    const made: string[] = [];
    const answer = (): Answer =>
      signedIn ? { structuredContent: { drafts: [] } } : { isError: true, structuredContent: { status: 401, code: SIGNED_OUT, signIn: { url: "https://editor.test/auth/renew/one", expiresAt: Date.now() + 600_000 } } };
    const gate = signInGate({
      call: againForReads(async (p) => (made.push(p.name), answer())),
      probe: async () => answer(),
      open: async () => true,
    });
    const read = watched(gate.call({ name: "list_drafts" }));
    await flush();
    await gate.signIn();
    for (let i = 0; i < 30; i++) await wait(4_000);
    expect(read).toEqual({});
    expect(made).toEqual(["list_drafts"]);
    signedIn = true;
    await wait(4_000);
    expect(read.value).toEqual({ structuredContent: { drafts: [] } });
    expect(made).toEqual(["list_drafts", "list_drafts"]);
  });
});

describe("with fetch", () => {
  /** The bodies that the test sends itself, in parts. */
  function server(status = 200) {
    const asks: Array<{ url: string; init: RequestInit; body: ReadableStreamDefaultController<Uint8Array> }> = [];
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      const body = new ReadableStream<Uint8Array>({ start: (c) => void asks.push({ url, init, body: c }) });
      init.signal!.addEventListener("abort", () => asks.find((a) => a.init === init)!.body.error(new Error("aborted")));
      return new Response(body, { status, headers: { "server-timing": "total;dur=3" } });
    }) as unknown as typeof fetch;
    return asks;
  }
  const part = (s: string) => new TextEncoder().encode(s);

  test("a body that stops is asked again; the answer keeps its status and headers", async () => {
    const asks = server(404);
    const got = watched(fetchAgain("/api/acme/shop/tools/get_draft", { method: "POST", body: "{}" }));
    await flush();
    asks[0]!.body.enqueue(part('{"a":'));
    await flush();
    await wait(9_999);
    expect(asks).toHaveLength(1);
    await wait(1);
    expect(asks.map((a) => [a.url, a.init.method, a.init.body])).toEqual([0, 1].map(() => ["/api/acme/shop/tools/get_draft", "POST", "{}"]));
    // Chrome holds a second GET of the same address back while the first one waits, unless it goes past the cache.
    expect(asks.map((a) => a.init.cache)).toEqual([undefined, "no-store"]);
    asks[1]!.body.enqueue(part('{"b":1}'));
    asks[1]!.body.close();
    await flush();
    const r = got.value!;
    expect([r.status, r.headers.get("server-timing"), await r.json()]).toEqual([404, "total;dur=3", { b: 1 }]);
    expect(asks.map((a) => a.init.signal!.aborted)).toEqual([true, false]);
  });

  test("a slow body is waited for, however long it takes", async () => {
    const asks = server();
    const got = watched(fetchAgain("/api/me"));
    await flush();
    for (const s of ['{"', "e", "m", "a", "i", "l", '":', "null", "}"]) {
      await wait(9_000);
      asks[0]!.body.enqueue(part(s));
      await flush();
    }
    asks[0]!.body.close();
    await flush();
    expect(await got.value!.json()).toEqual({ email: null });
    expect(asks).toHaveLength(1);
  });

  test("a server error and a lost connection are asked again; 401 is an answer", async () => {
    const answers = [new Response("bad gateway", { status: 502 }), new TypeError("Failed to fetch"), Response.json({ ok: true })];
    let asked = 0;
    globalThis.fetch = (async () => {
      const a = answers[asked++]!;
      if (a instanceof Error) throw a;
      return a;
    }) as unknown as typeof fetch;
    const got = watched(fetchAgain("/api/me"));
    await flush();
    await wait(500);
    await wait(1_000);
    expect(await got.value!.json()).toEqual({ ok: true });
    globalThis.fetch = (async () => (asked++, new Response(null, { status: 401 }))) as unknown as typeof fetch;
    const out = watched(fetchAgain("/api/me"));
    await flush();
    expect([out.value!.status, asked]).toEqual([401, 4]);
  });
});

describe("a storage that did not answer", () => {
  const client = (failures: number) => {
    const sent: string[][] = [];
    const cms = new CmsClient(async (_tool, args) => {
      const calls = args.calls as Array<{ method: string }>;
      sent.push(calls.map((c) => c.method));
      return { status: 200, body: { results: calls.map(() => (sent.length <= failures ? { error: { code: UNAVAILABLE, message: "Storage unavailable" } } : { result: { ok: true } })) } };
    });
    return { cms, sent };
  };

  test("a read goes out again, three times at most", async () => {
    const one = client(1);
    const got = watched(one.cms.rpc("d", [{ method: "cms.index" }, { method: "changes.list" }]));
    await flush();
    await wait(500);
    expect(got.value).toEqual([{ ok: true }, { ok: true }]);
    expect(one.sent).toEqual([1, 2].map(() => ["cms.index", "changes.list"]));
    const all = client(9);
    const failed = watched(all.cms.rpc("d", [{ method: "cms.index" }]));
    await flush();
    await wait(500);
    await wait(1_000);
    expect(failed.value![0]).toBeInstanceOf(CmsError);
    expect(all.sent).toHaveLength(3);
  });

  test("a save does not", async () => {
    const { cms, sent } = client(1);
    const got = watched(cms.rpc("d", [{ method: "blocks.apply" }, { method: "changes.list" }]));
    await flush();
    await wait(60_000);
    expect(got.value![0]).toBeInstanceOf(CmsError);
    expect(sent).toHaveLength(1);
  });
});
