// A tool call of the MCP app that needs a new sign-in (web/sign-in.tsx): it waits, then goes through by itself.
import { describe, expect, test } from "bun:test";
import { SIGNED_OUT } from "../src/signed-out";
import { signInGate } from "../web/sign-in";

const out = (id: string, expiresAt: number) => ({ isError: true, structuredContent: { status: 401, code: SIGNED_OUT, error: "ended", signIn: { url: `https://editor.test/auth/renew/${id}`, expiresAt } } });
const settle = () => new Promise((r) => setTimeout(r, 0));

function setup() {
  const s = { signedIn: false, now: 1_000_000, made: [] as string[], opened: [] as string[], link: "one", sleeping: [] as Array<() => void> };
  const answer = (name: string) => (s.signedIn ? { isError: false, structuredContent: { name } } : out(s.link, s.now + 600_000));
  const gate = signInGate({
    call: async (p: { name: string }, _o?: { signal?: AbortSignal }) => (s.made.push(p.name), answer(p.name)) as { isError: boolean; structuredContent: any },
    probe: async () => answer("probe"),
    open: async (url) => (s.opened.push(url), true),
    now: () => s.now,
    sleep: (ms) => new Promise<void>((r) => s.sleeping.push(() => ((s.now += ms), r()))),
  });
  const tick = async () => {
    for (const w of s.sleeping.splice(0)) w();
    await settle();
  };
  return { s, gate, tick };
}

describe("the sign-in gate", () => {
  test("refused calls wait, and are made again after the sign-in, with no reconnect", async () => {
    const { s, gate, tick } = setup();
    const both = Promise.all([gate.call({ name: "content_rpc" }), gate.call({ name: "list_sites" })]);
    await settle();
    expect(gate.state()).toMatchObject({ needed: true, waiting: false });
    await gate.signIn();
    expect(s.opened).toEqual(["https://editor.test/auth/renew/one"]);
    await tick();
    expect(gate.state()).toMatchObject({ needed: true, waiting: true });
    s.signedIn = true;
    await tick();
    expect((await both).map((r) => r.structuredContent.name)).toEqual(["content_rpc", "list_sites"]);
    expect(gate.state().needed).toBe(false);
    expect(s.made).toEqual(["content_rpc", "list_sites", "content_rpc", "list_sites"]);
  });

  test("coming back to the tab asks at once", async () => {
    const { s, gate } = setup();
    const r = gate.call({ name: "publish" });
    await settle();
    await gate.signIn();
    s.signedIn = true;
    gate.back();
    expect((await r).isError).toBe(false);
  });

  test("a link that is about to end is replaced before it opens", async () => {
    const { s, gate } = setup();
    void gate.call({ name: "publish" });
    await settle();
    s.now += 9.5 * 60_000;
    s.link = "two";
    await gate.signIn();
    expect(s.opened).toEqual(["https://editor.test/auth/renew/two"]);
  });

  test("another location still has the old login just after: the call tries again without asking", async () => {
    const { s, gate, tick } = setup();
    void gate.call({ name: "a" });
    await settle();
    await gate.signIn();
    s.signedIn = true;
    gate.back();
    await settle();
    s.signedIn = false;
    const r = gate.call({ name: "b" });
    await settle();
    expect(gate.state().needed).toBe(false);
    s.signedIn = true;
    await tick();
    expect((await r).structuredContent.name).toBe("b");
  });

  test("other errors and answers pass as they are", async () => {
    const error = { isError: true, structuredContent: { status: 409, code: "conflict" } };
    const gate = signInGate({ call: async () => error, probe: async () => error, open: async () => true });
    expect(await gate.call({})).toBe(error);
    expect(gate.state().needed).toBe(false);
  });
});
