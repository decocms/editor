// The tab's end of the watch channel (web/editor/watch.ts): a new ticket for every socket, the wait between tries, and
// silence where there is no channel.
import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { WATCH_PROTOCOL, WATCH_RENEW } from "../src/cms/watch-messages";
import { CmsError } from "../web/editor/cms";
import { RENEW_BEFORE_MS, RENEW_RETRY_MS, watchOf } from "../web/editor/watch";
import { RELAY_WAIT_MS } from "../src/handoff";
import { useDom } from "./dom";

useDom();

class FakeSocket {
  static all: FakeSocket[] = [];
  readyState = 1;
  sent: string[] = [];
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  constructor(
    readonly url: string,
    readonly protocols: string[],
  ) {
    FakeSocket.all.push(this);
  }
  send(m: string) {
    this.sent.push(m);
  }
  close() {
    this.readyState = 3;
  }
  say = (m: object) => this.onmessage?.({ data: JSON.stringify(m) });
  end = (code = 1006) => this.onclose?.({ code });
}
const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};
/** Past the longest wait between two tries. */
const wait = async (ms = 60_000) => {
  jest.advanceTimersByTime(ms);
  await flush();
};

let close: (() => void) | undefined;
let log: string[];
let asked: number;
beforeEach(() => {
  jest.useFakeTimers();
  FakeSocket.all = [];
  log = [];
  asked = 0;
});
afterEach(() => {
  close?.();
  close = undefined;
  jest.useRealTimers();
});
async function start(ticket: () => Promise<{ ticket: string }> = async () => ({ ticket: `t${++asked}` })) {
  close = watchOf("https://editor.test", "acme-org", "acme", ticket, FakeSocket as never)!({ onOpen: (you) => log.push(`open ${you}`), onChange: (c) => log.push(c.t) }).close;
  await flush();
}

test("the ticket goes in the subprotocol, never in the address", async () => {
  await start();
  expect(FakeSocket.all[0]!.url).toBe("wss://editor.test/api/acme-org/acme/watch");
  expect(FakeSocket.all[0]!.protocols).toEqual([WATCH_PROTOCOL, "ticket.t1"]);
});

test("a page with no origin of its own (srcdoc) has no channel", () => {
  expect(watchOf("null", "o", "s", async () => ({ ticket: "" }), FakeSocket as never)).toBeNull();
});

test("a draft's new schema and preview address reach the editor; an unknown message does not", async () => {
  await start();
  FakeSocket.all[0]!.say({ t: "hello", you: "usr_ana" });
  FakeSocket.all[0]!.say({ t: "schema", draft: "pr", by: "x", at: 1 });
  FakeSocket.all[0]!.say({ t: "preview", draft: "pr", previewServerUrl: null, by: "x", at: 1 });
  FakeSocket.all[0]!.say({ t: "other", draft: "pr" });
  expect(log).toEqual(["open usr_ana", "schema", "preview"]);
});

test("a lost connection comes back with a new ticket and opens again; then it compares (onOpen)", async () => {
  await start();
  FakeSocket.all[0]!.say({ t: "hello", you: "usr_ana" });
  FakeSocket.all[0]!.say({ t: "released", draft: null, by: "x", at: 1 });
  FakeSocket.all[0]!.end();
  await flush();
  expect(FakeSocket.all).toHaveLength(1); // not at once
  await wait(1_000);
  expect(FakeSocket.all[1]!.protocols[1]).toBe("ticket.t2");
  FakeSocket.all[1]!.say({ t: "hello", you: "usr_ana" });
  expect(log).toEqual(["open usr_ana", "released", "open usr_ana"]);
});

test("a ticket whose time is over is renewed at once", async () => {
  await start();
  FakeSocket.all[0]!.say({ t: "hello", you: "usr_ana" });
  FakeSocket.all[0]!.end(WATCH_RENEW);
  await flush();
  expect(FakeSocket.all).toHaveLength(2);
});

test("it stops trying after some failures, until the network comes back", async () => {
  await start();
  for (let i = 0; i < 30; i++) {
    FakeSocket.all.at(-1)!.end();
    await wait();
  }
  const tries = FakeSocket.all.length;
  expect(tries).toBe(9);
  dispatchEvent(new Event("online"));
  await flush();
  expect(FakeSocket.all).toHaveLength(tries + 1);
});

test("refused (no access, a site on Studio's routes, no storage): not asked again", async () => {
  for (const e of [new CmsError("", 403), new CmsError("", 409, "site_not_on_editor"), new CmsError("", 503, "storage_unconfigured")]) {
    let n = 0;
    await start(async () => {
      n++;
      throw e;
    });
    await wait();
    dispatchEvent(new Event("online"));
    await wait();
    expect(n).toBe(1);
    close?.();
  }
  expect(FakeSocket.all).toHaveLength(0);
});

test("no answer to a ping: the connection is dead, and it connects again", async () => {
  await start();
  const ws = FakeSocket.all[0]!;
  ws.say({ t: "hello", you: "usr_ana" });
  await wait(45_000);
  expect(ws.sent).toEqual(["ping"]);
  ws.onmessage?.({ data: "pong" });
  await wait(45_000);
  expect(ws.sent).toHaveLength(2);
  await wait(45_000);
  expect(ws.readyState).toBe(3);
  await wait(1_000);
  expect(FakeSocket.all).toHaveLength(2);
});

describe("a tab that takes an agent's changes (src/cms/relay.ts)", () => {
  const nowS = () => Math.floor(Date.now() / 1000);
  /** Time passes; each open socket answers its pings (the object's runtime does). */
  const live = async (ms: number) => {
    for (let left = ms; left > 0; left -= 10_000) {
      await wait(Math.min(10_000, left));
      for (const ws of FakeSocket.all) if (ws.readyState === 1 && ws.sent.at(-1) === "ping") ws.onmessage?.({ data: "pong" });
    }
  };
  async function startFresh(fresh: { on: boolean }, life = 300) {
    const relays: string[] = [];
    const w = watchOf("https://editor.test", "acme-org", "acme", async () => ({ ticket: `t${++asked}`, until: nowS() + life }), FakeSocket as never)!({
      onOpen: (you) => log.push(`open ${you}`),
      onChange: (c) => log.push(c.t),
      onRelay: (m) => relays.push(m.id),
      fresh: () => fresh.on,
    });
    close = w.close;
    await flush();
    return { w, relays };
  }

  test("an idle tab opens its next socket before its ticket ends, and closes the old one only once the new one is open", async () => {
    const { w } = await startFresh({ on: true });
    const first = FakeSocket.all[0]!;
    first.say({ t: "hello", you: "usr_ana" });
    await live(300_000 - RENEW_BEFORE_MS - 1_000);
    expect(FakeSocket.all).toHaveLength(1);
    await live(2_000);
    expect(FakeSocket.all).toHaveLength(2);
    const second = FakeSocket.all[1]!;
    expect(first.readyState).toBe(1);
    second.say({ t: "hello", you: "usr_ana" });
    expect(first.readyState).toBe(3);
    // The new socket said where the tab is before the old one went; the old one said it takes no changes.
    expect(first.sent.at(-1)).toBe(JSON.stringify({ t: "here", draft: null, page: null, section: null, idle: 0 }));
    // Answers go on the new socket; nothing reconnects after the old one closed.
    w.reply("r0", "x");
    expect(second.sent).toContain("x");
    await live(5_000);
    expect(FakeSocket.all).toHaveLength(2);
    expect(log).toEqual(["open usr_ana", "open usr_ana"]);
  });

  test("a tab that takes no changes keeps the old way: no renewal before the end", async () => {
    await startFresh({ on: false });
    FakeSocket.all[0]!.say({ t: "hello", you: "usr_ana" });
    await live(300_000);
    expect(FakeSocket.all).toHaveLength(1);
  });

  test("the same token again (no later end): it tries again later, and keeps the open socket", async () => {
    let n = 0;
    const until = nowS() + 300;
    close = watchOf("https://editor.test", "acme-org", "acme", async () => ({ ticket: `t${++n}`, until: n < 3 ? until : until + 300 }), FakeSocket as never)!({ onOpen: () => {}, onChange: () => {}, fresh: () => true }).close;
    await flush();
    FakeSocket.all[0]!.say({ t: "hello", you: "usr_ana" });
    await live(300_000 - RENEW_BEFORE_MS + 1_000);
    expect(n).toBe(2);
    expect(FakeSocket.all).toHaveLength(1);
    await live(RENEW_RETRY_MS);
    expect(n).toBe(3);
    expect(FakeSocket.all).toHaveLength(2);
  });

  test("a relayed change reaches the editor, which answers on the socket", async () => {
    const { w, relays } = await startFresh({ on: true });
    const ws = FakeSocket.all[0]!;
    ws.say({ t: "hello", you: "usr_ana" });
    ws.say({ t: "relay", id: "r1", handoff: {} });
    expect(relays).toEqual(["r1"]);
    w.reply("r1", '{"t":"relayed"}');
    expect(ws.sent).toEqual(['{"t":"relayed"}']);
  });

  test("review #342 P3 'a change in progress during a socket renewal is reported as not confirmed': the old socket stays open until it answers, and the answer goes on it", async () => {
    const { w, relays } = await startFresh({ on: true });
    const first = FakeSocket.all[0]!;
    first.say({ t: "hello", you: "usr_ana" });
    // A change arrives on the old socket; the editor is still saving it when the new socket says hello.
    first.say({ t: "relay", id: "r1", handoff: {} });
    await live(300_000 - RENEW_BEFORE_MS + 1_000);
    const second = FakeSocket.all[1]!;
    second.say({ t: "hello", you: "usr_ana" });
    expect(first.readyState).toBe(1);
    // A change that the object sent to the old socket meanwhile is still heard.
    first.onmessage?.({ data: JSON.stringify({ t: "relay", id: "r2", handoff: {} }) });
    expect(relays).toEqual(["r1", "r2"]);
    w.reply("r1", "answer-1");
    expect(first.sent).toContain("answer-1");
    expect(second.sent).not.toContain("answer-1");
    expect(first.readyState).toBe(1);
    w.reply("r2", "answer-2");
    expect(first.sent).toContain("answer-2");
    expect(first.readyState).toBe(3);
  });

  test("an old socket whose change is never answered closes after RELAY_WAIT_MS", async () => {
    await startFresh({ on: true });
    const first = FakeSocket.all[0]!;
    first.say({ t: "hello", you: "usr_ana" });
    first.say({ t: "relay", id: "r1", handoff: {} });
    await live(300_000 - RENEW_BEFORE_MS + 1_000);
    FakeSocket.all[1]!.say({ t: "hello", you: "usr_ana" });
    expect(first.readyState).toBe(1);
    await wait(RELAY_WAIT_MS);
    expect(first.readyState).toBe(3);
  });

  test("the object's MAC of the tab's key reaches the editor", async () => {
    const keys: string[] = [];
    close = watchOf("https://editor.test", "acme-org", "acme", async () => ({ ticket: "t1" }), FakeSocket as never)!({ onOpen: () => {}, onChange: () => {}, onKey: (m) => keys.push(m.mac) }).close;
    await flush();
    FakeSocket.all[0]!.say({ t: "hello", you: "usr_ana" });
    FakeSocket.all[0]!.say({ t: "key", hash: "a".repeat(64), mac: "m" });
    expect(keys).toEqual(["m"]);
  });
});
