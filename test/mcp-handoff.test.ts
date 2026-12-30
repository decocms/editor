// edit_open_draft (src/mcp.ts, src/handoff.ts): a chat inside deco Studio hands a content change to the open editor.
// The tool checks the change and gives it back. It writes nothing and calls nothing, so a hosted chat run, which has
// no app token, can call it.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { claims, JWKS, mint, STUDIO } from "./app-token-helpers";
import { resetJwksCache } from "../src/app-token";

mock.module("../dist-mcp/index.html", () => ({ default: "<html><head></head><body>app</body></html>" }));
const { handleMcp } = await import("../src/mcp");
const { HANDOFF_KIND, HANDOFF_TOOL, READ_TOOL, VISIBLE_CALL_RULE } = await import("../src/handoff");
const { DRAFT_KEY_HEADER, RELAY_HEADER, keyMac } = await import("../src/cms/relay");
const { draftKeyHash } = await import("../src/cms/draft-keys");
/** The key the tab made, and the key the chat gets: signed by the object for the site "docs" (src/cms/relay.ts). */
const RAW = `dk_${"k".repeat(43)}`;
const KEY = `${RAW}.${await keyMac({ SESSION_SECRET: "test-secret" }, "docs", await draftKeyHash(RAW))}`;
const OTHER_SITE_MAC = await keyMac({ SESSION_SECRET: "test-secret" }, "other-site", await draftKeyHash(RAW));

const objectCalls: string[] = [];
const env = { STUDIO_ORIGIN: "https://studio.test", CMS_SITE: { idFromName: (n: string) => n, get: () => ({ fetch: async (url: string) => (objectCalls.push(url), Response.json({})) }) } } as never;
const studioToken = `h.${btoa(JSON.stringify({ sub: "usr_ana", metadata: { organizationSlug: "acme" } })).replace(/=+$/, "")}.s`;
const call = async (args: Record<string, unknown>, headers: Record<string, string> = { "x-studio-token": studioToken }, e: never = env) =>
  (await (
    await handleMcp(
      new Request("https://sites.test/mcp", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: HANDOFF_TOOL, arguments: args } }) }),
      e,
      null,
    )
  ).json()) as any;

const realFetch = globalThis.fetch;
const fetched: string[] = [];
beforeEach(() => {
  objectCalls.length = 0;
  fetched.length = 0;
  globalThis.fetch = (async (u: string) => (fetched.push(String(u)), new Response("no", { status: 599 }))) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const change = { site: "docs", draft: "ana-bta0bjsm", summary: "Home title: Summer sale", changes: [{ block: "home", path: "/sections/0/props/title", value: "Summer sale" }] };

describe(HANDOFF_TOOL, () => {
  test("is listed with the editor's UI, so Studio mounts the app (an empty card) for the call", async () => {
    const out = (await (await handleMcp(new Request("https://sites.test/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) }), env, null)).json()) as any;
    const t = out.result.tools.find((x: any) => x.name === HANDOFF_TOOL);
    expect(t._meta.ui.resourceUri).toBe("ui://sites/editor");
    expect(t.annotations.destructiveHint).toBe(false);
    expect(t.inputSchema.required).toEqual(["site", "draft", "summary", "changes"]);
    // A section's fields sit on it: the example path has no `props` (models copied it, and the first change was refused).
    expect(t.description).toContain('"/sections/0/title", no `props`');
    expect(t.description).not.toContain("/props/");
  });

  test("with only Studio's generic token (a hosted chat run: no app token), gives the change back and writes nothing", async () => {
    const out = await call(change);
    expect(out.result.isError).toBe(false);
    const h = out.result.structuredContent;
    expect(h).toMatchObject({ kind: HANDOFF_KIND, org: "acme", site: "docs", draft: "ana-bta0bjsm", summary: "Home title: Summer sale", changes: change.changes });
    expect(h.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(typeof h.issuedAt).toBe("number");
    expect(out.result.content[0].text).toContain("no card shows the result");
    expect(out.result.content[0].text).toContain("do not publish");
    expect(objectCalls).toEqual([]);
    expect(fetched).toEqual([]);
  });

  // A call from a terminal pipe (no card renders) reaches this server the same way as a chat call: Studio's proxy sends
  // the same headers and no sign of the host. So the answer never claims a delivery, whatever the path.
  test("never claims the change was handed over or saved: it says nothing is applied yet, and where the outcome comes", async () => {
    const out = await call(change);
    const text: string = out.result.content[0].text;
    expect(text.startsWith("Not applied yet: this call changed nothing.")).toBe(true);
    expect(text).not.toContain("Handed to");
    expect(text).toContain("applied only if the deco Editor's card for this call shows in the deco Studio chat");
    expect(text).toContain("Do not tell the person that it is saved or done.");
    // The outcome line names the summary as the card writes it (web/handoff.ts outcomeLine), so the model can match it.
    expect(text).toContain('"The last change handed from the chat ("Home title: Summer sale") …"');
    expect(text).toContain("If that line does not come, nothing was applied: tell the person so.");
    expect(text).toContain(VISIBLE_CALL_RULE);
  });

  test("the same honest answer through an OAuth grant (a client outside Studio, or a terminal)", async () => {
    const withGrant = (await (
      await handleMcp(
        new Request("https://sites.test/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: HANDOFF_TOOL, arguments: { ...change, org: "acme" } } }) }),
        env,
        { bearer: "oauth-token" },
      )
    ).json()) as any;
    expect(withGrant.result.isError).toBe(false);
    expect(withGrant.result.content[0].text.startsWith("Not applied yet")).toBe(true);
  });

  test("its description and the server's instructions say: a call the chat shows, never a terminal pipe, never 'saved' on the answer alone", async () => {
    const list = (await (await handleMcp(new Request("https://sites.test/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) }), env, null)).json()) as any;
    const t = list.result.tools.find((x: any) => x.name === HANDOFF_TOOL);
    expect(t.description).toContain("this call applies nothing by itself");
    expect(t.description).toContain("Never call it in a pipe (`| head`, `| jq`)");
    const init = (await (await handleMcp(new Request("https://sites.test/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }) }), env, null)).json()) as any;
    expect(init.result.instructions).toContain("never in a terminal pipe, a redirect or a script");
    expect(init.result.instructions).toContain("Never tell the person a change is saved or done until the tool's answer or the editor's App Context says it was saved");
  });

  test("each call has its own id", async () => {
    const [a, b] = await Promise.all([call(change), call(change)]);
    expect(a.result.structuredContent.id).not.toBe(b.result.structuredContent.id);
  });

  test("refuses what does not fit, with a message for the model", async () => {
    const bad = async (over: Record<string, unknown>) => (await call({ ...change, ...over })).error?.message as string | undefined;
    expect(await bad({ draft: "../x" })).toContain("draft");
    expect(await bad({ summary: "  " })).toContain("summary");
    expect(await bad({ changes: [] })).toContain("at least one");
    expect(await bad({ changes: Array.from({ length: 21 }, () => change.changes[0]) })).toContain("At most 20");
    expect(await bad({ changes: [{ block: "home", path: "sections/0", value: 1 }] })).toContain("JSON Pointer");
    expect(await bad({ changes: [{ block: "home", path: "/x" }] })).toContain("value is required");
    expect(await bad({ changes: [{ block: "new", path: "", value: "text" }] })).toContain("must be an object");
    expect(await bad({ changes: [{ block: "home", path: "/x", value: "y".repeat(300 * 1024) }] })).toContain("larger than");
    expect(await bad({ site: "Not A Slug" })).toContain("slugs");
  });

  test("needs some credential, as every tool", async () => {
    const out = await call(change, {});
    expect(out.result.isError).toBe(true);
  });
});

describe(READ_TOOL, () => {
  const callRead = async (args: Record<string, unknown>) =>
    (await (
      await handleMcp(
        new Request("https://sites.test/mcp", { method: "POST", headers: { "content-type": "application/json", "x-studio-token": studioToken }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: READ_TOOL, arguments: args } }) }),
        env,
        null,
      )
    ).json()) as any;

  test("is listed read-only with the editor's UI, so Studio mounts the (empty) card that asks the open editor", async () => {
    const out = (await (await handleMcp(new Request("https://sites.test/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) }), env, null)).json()) as any;
    const t = out.result.tools.find((x: any) => x.name === READ_TOOL);
    expect(t._meta.ui.resourceUri).toBe("ui://sites/editor");
    expect(t.annotations.readOnlyHint).toBe(true);
    expect(t.inputSchema.required).toEqual(["site", "draft", "blocks"]);
    expect(t.description).toContain("Use it instead of `content_rpc` or `get_draft`");
  });

  test("with only Studio's generic token (a chat run), gives the read back and reads nothing", async () => {
    const out = await callRead({ site: "docs", draft: "ana-bta0bjsm", blocks: ["pages-home"] });
    expect(out.result.isError).toBe(false);
    expect(out.result.structuredContent).toMatchObject({ kind: HANDOFF_KIND, org: "acme", site: "docs", draft: "ana-bta0bjsm", changes: [], read: ["pages-home"] });
    expect(out.result.content[0].text).toContain("The bodies come in the App Context");
    expect(out.result.content[0].text.startsWith("Not read yet: this call read nothing.")).toBe(true);
    expect(out.result.content[0].text).toContain("if nothing comes, nothing was read");
    expect(out.result.content[0].text).toContain(VISIBLE_CALL_RULE);
    expect(objectCalls).toEqual([]);
    expect(fetched).toEqual([]);
  });

  test("refuses what does not fit", async () => {
    expect((await callRead({ site: "docs", draft: "ana-bta0bjsm", blocks: [] })).error?.message).toContain("at least one");
    expect((await callRead({ site: "Not A Slug", draft: "ana-bta0bjsm", blocks: ["x"] })).error?.message).toContain("slugs");
  });
});

// Option C: the site's channel (src/cms/relay.ts). A call reaches the person's open editor only with a proof: a CMS
// credential (an app token, a grant) or the draft key that the person's own open editor put in the App Context. Studio's
// generic token is never a proof.
describe("through the site's channel", () => {
  type Sent = { url: string; headers: Headers; body: any };
  const sent: Sent[] = [];
  let answer: () => Response = () => Response.json({ delivered: false, reason: "no-editor" });
  const channel = {
    STUDIO_ORIGIN: STUDIO,
    SESSION_SECRET: "test-secret",
    CMS_EDITOR_SITES: "*",
    DELIVERY: {},
    CMS_SITE: {
      idFromName: (n: string) => n,
      get: () => ({
        fetch: async (url: string, init: RequestInit) => {
          sent.push({ url, headers: new Headers(init.headers), body: JSON.parse(String(init.body)) });
          return answer();
        },
      }),
    },
  } as never;
  const callIn = async (name: string, args: Record<string, unknown>, headers: Record<string, string>) =>
    (await (
      await handleMcp(new Request("https://sites.test/mcp", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }), channel, null)
    ).json()) as any;
  const withKey = { ...change, org: "acme", draftKey: KEY };
  beforeEach(() => {
    sent.length = 0;
    answer = () => Response.json({ delivered: false, reason: "no-editor" });
    resetJwksCache();
    globalThis.fetch = (async (u: string) => (String(u) === `${STUDIO}/api/auth/jwks` ? Response.json(JWKS) : (fetched.push(String(u)), new Response("no", { status: 599 })))) as typeof fetch;
  });

  test("Studio's generic token alone is no proof: nothing goes to the channel, the card may still hand it over", async () => {
    const out = await call(change, { "x-studio-token": studioToken }, channel);
    expect(sent).toEqual([]);
    expect(fetched).toEqual([]);
    expect(out.result.isError).toBe(false);
    expect(out.result.content[0].text.startsWith("Not applied yet")).toBe(true);
    expect(out.result.structuredContent.relay).toEqual({ delivered: false, reason: "no-identity" });
  });

  test("with the draft key: the object checks it (no person is sent), and the answer is what the editor did", async () => {
    answer = () => Response.json({ delivered: true, outcome: { status: "saved", draft: "ana-bta0bjsm", blocks: ["home"], versions: { home: "v2" } } });
    const out = await call(withKey, { "x-studio-token": studioToken }, channel);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe("https://cms-site/docs/relay");
    expect(sent[0]!.headers.get(RELAY_HEADER)).toBe("1");
    expect(sent[0]!.headers.get(DRAFT_KEY_HEADER)).toBe(RAW);
    // Nothing of Studio's token goes along: no context, no user id from it.
    expect(sent[0]!.headers.get("x-editor-ctx")).toBeNull();
    expect(JSON.stringify(sent[0]!.body)).not.toContain(RAW);
    expect(out.result.isError).toBe(false);
    expect(out.result.content[0].text).toContain("Saved in the draft `ana-bta0bjsm`");
    expect(out.result.content[0].text).toContain('"home" (version v2)');
    // The key is never in the answer (the chat's card and the chat's history get it).
    expect(JSON.stringify(out.result)).not.toContain(KEY);
    expect(out.result.structuredContent.relay).toEqual({ delivered: true, outcome: { status: "saved", draft: "ana-bta0bjsm", blocks: ["home"], versions: { home: "v2" } } });
  });

  test("a key the object refuses (wrong, ended, off, another draft): not an error, and the card may still hand it over", async () => {
    answer = () => Response.json({ delivered: false, reason: "key-refused" });
    const out = await call(withKey, { "x-studio-token": studioToken }, channel);
    expect(out.result.isError).toBe(false);
    expect(out.result.content[0].text.startsWith("Not applied yet")).toBe(true);
    expect(out.result.content[0].text).toContain("The draft key of this call was not accepted");
    expect(out.result.content[0].text).toContain("do NOT send it again now");
  });

  test("a forged key, or one signed for another site, never reaches (wakes, creates) the site's object: the card road", async () => {
    const forged = `${RAW}.${"A".repeat(43)}`;
    const other = `${RAW}.${OTHER_SITE_MAC}`;
    for (const draftKey of [forged, other, `dk_${"z".repeat(43)}.${KEY.split(".")[1]}`]) {
      const out = await call({ ...withKey, draftKey }, { "x-studio-token": studioToken }, channel);
      expect(out.result.isError).toBe(false);
      expect(out.result.content[0].text.startsWith("Not applied yet")).toBe(true);
      expect(out.result.structuredContent.relay).toEqual({ delivered: false, reason: "key-refused" });
    }
    expect(sent).toEqual([]);
  });

  test("an unsigned key (the tab's raw key) is no key: nothing is sent", async () => {
    const out = await call({ ...withKey, draftKey: RAW }, { "x-studio-token": studioToken }, channel);
    expect(sent).toEqual([]);
    expect(out.result.structuredContent.relay).toEqual({ delivered: false, reason: "no-identity" });
  });

  test("a malformed key is no key: nothing is sent", async () => {
    const out = await call({ ...withKey, draftKey: "dk_short" }, { "x-studio-token": studioToken }, channel);
    expect(sent).toEqual([]);
    expect(out.result.structuredContent.relay).toEqual({ delivered: false, reason: "no-identity" });
  });

  test("not known, lost, a refusal and a conflict: honest, never 'saved'", async () => {
    answer = () => Response.json({ delivered: true, outcome: null });
    let out = await call(withKey, { "x-studio-token": studioToken }, channel);
    expect(out.result.isError).toBe(true);
    expect(out.result.content[0].text).toContain("NOT known whether the change was saved");
    answer = () => new Response("boom", { status: 500 });
    out = await call(withKey, { "x-studio-token": studioToken }, channel);
    expect(out.result.isError).toBe(true);
    expect(out.result.structuredContent.relay).toEqual({ delivered: true, outcome: null, lost: true });
    answer = () => Response.json({ delivered: true, outcome: { status: "refused", reason: "unsaved-edits", detail: "home" } });
    out = await call(withKey, { "x-studio-token": studioToken }, channel);
    expect(out.result.isError).toBe(true);
    expect(out.result.content[0].text).toContain("NOT applied, nothing changed");
    answer = () => Response.json({ delivered: true, outcome: { status: "conflict", draft: "ana-bta0bjsm", blocks: ["home"], saved: [] } });
    out = await call(withKey, { "x-studio-token": studioToken }, channel);
    expect(out.result.content[0].text).toContain('NOT saved yet: "home"');
    answer = () => Response.json({ error: "Too many", code: "too_many" }, { status: 429 });
    out = await call(withKey, { "x-studio-token": studioToken }, channel);
    expect(out.result.isError).toBe(true);
    expect(out.result.structuredContent.status).toBe(429);
  });

  test("an app token still works with no key: the verified person goes to the object; a key beside it is not used", async () => {
    answer = () => Response.json({ delivered: true, outcome: { status: "saved", draft: "ana-bta0bjsm", blocks: ["home"] } });
    const token = await mint(claims({ org: { id: "org_1", slug: "acme-org" } }));
    const out = await callIn(HANDOFF_TOOL, { ...change, site: "acme", org: "acme-org", draftKey: KEY }, { "x-deco-app-token": token });
    expect(out.result.isError).toBe(false);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.headers.get(DRAFT_KEY_HEADER)).toBeNull();
    expect(JSON.parse(decodeURIComponent(sent[0]!.headers.get("x-editor-ctx")!))).toMatchObject({ userId: "usr_ana", owner: { id: "org_1", slug: "acme-org" }, projectId: "vir_1" });
  });

  test("an app token that may only read: a change is refused before the object; a read goes", async () => {
    const viewer = await mint(claims({ sites: { acme: { projectId: "vir_1", perms: ["editor:site.read"] } } }));
    const refused = await callIn(HANDOFF_TOOL, { ...change, site: "acme", org: "acme-org" }, { "x-deco-app-token": viewer });
    expect(refused.result.isError).toBe(true);
    expect(sent).toEqual([]);
    answer = () => Response.json({ delivered: true, outcome: { status: "read", draft: "ana-bta0bjsm", blocks: { home: { title: "Hi" } } } });
    const read = await callIn(READ_TOOL, { site: "acme", org: "acme-org", draft: "ana-bta0bjsm", blocks: ["home"] }, { "x-deco-app-token": viewer });
    expect(read.result.isError).toBe(false);
    expect(read.result.content[0].text).toContain('{"title":"Hi"}');
    // The bodies are in the text only.
    expect(read.result.structuredContent.relay.outcome.blocks).toEqual({});
  });
});
