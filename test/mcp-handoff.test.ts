// edit_open_draft and read_open_draft (src/mcp.ts, src/cms/relay.ts, src/handoff.ts): an agent hands a content change
// (or a read) to the deco Editor that the same person has open. The tool verifies who calls, sends the change through
// the site's object to that person's editor, and answers what really happened. It writes and reads no draft itself.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { claims, JWKS, mint, STUDIO } from "./app-token-helpers";
import { resetExchangeCache, resetJwksCache } from "../src/app-token";

mock.module("../dist-mcp/index.html", () => ({ default: "<html><head></head><body>app</body></html>" }));
const { handleMcp } = await import("../src/mcp");
const { HANDOFF_KIND, HANDOFF_TOOL, READ_TOOL } = await import("../src/handoff");
const { RELAY_HEADER, resetRelayCallers } = await import("../src/cms/relay");

type Sent = { url: string; headers: Headers; body: any };
const objectCalls: Sent[] = [];
/** What the site's object answers the relay. */
let objectAnswer: () => Response = () => Response.json({ delivered: false, reason: "no-editor" });
const objectNs = {
  idFromName: (n: string) => n,
  get: () => ({
    fetch: async (url: string, init: RequestInit) => {
      objectCalls.push({ url, headers: new Headers(init.headers), body: JSON.parse(String(init.body)) });
      return objectAnswer();
    },
  }),
};
const env = { STUDIO_ORIGIN: STUDIO, CMS_EDITOR_SITES: "*", DELIVERY: {}, CMS_SITE: objectNs } as never;
/** A preview, or a site still on Studio's routes: no channel. */
const noChannel = { STUDIO_ORIGIN: STUDIO, CMS_SITE: objectNs } as never;

const b64 = (v: unknown) => btoa(JSON.stringify(v)).replace(/=+$/, "");
const studioTokenOf = (over: Record<string, unknown> = {}, meta: Record<string, unknown> = {}) =>
  `h.${b64({ sub: "usr_ana", exp: Math.floor(Date.now() / 1000) + 300, metadata: { organizationSlug: "acme", organizationId: "org_1", connectionId: "editor_org_1", ...meta }, ...over })}.s`;
const studioToken = studioTokenOf();

const rpc = (name: string, args: Record<string, unknown>) => JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
const callAs = async (name: string, args: Record<string, unknown>, headers: Record<string, string> = { "x-studio-token": studioToken }, e: never = env) =>
  (await (await handleMcp(new Request("https://sites.test/mcp", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: rpc(name, args) }), e, null)).json()) as any;
const call = (args: Record<string, unknown>, headers?: Record<string, string>, e?: never) => callAs(HANDOFF_TOOL, args, headers, e);

const realFetch = globalThis.fetch;
const fetched: Array<{ url: string; auth: string | null }> = [];
/** Studio's answer to the projects list (`COLLECTION_VIRTUAL_MCP_LIST`) as the token's person. */
let studioProjects: () => Response = () =>
  Response.json({ jsonrpc: "2.0", id: 1, result: { structuredContent: { items: [{ id: "vir_docs", title: "Docs", organization_id: "org_1", metadata: { siteSlug: "docs" } }] } } });
beforeEach(() => {
  objectCalls.length = 0;
  fetched.length = 0;
  resetRelayCallers();
  resetJwksCache();
  resetExchangeCache();
  objectAnswer = () => Response.json({ delivered: false, reason: "no-editor" });
  studioProjects = () => Response.json({ jsonrpc: "2.0", id: 1, result: { structuredContent: { items: [{ id: "vir_docs", title: "Docs", organization_id: "org_1", metadata: { siteSlug: "docs" } }] } } });
  globalThis.fetch = (async (u: string, init?: RequestInit) => {
    const url = String(u);
    fetched.push({ url, auth: new Headers(init?.headers).get("authorization") });
    if (url === `${STUDIO}/api/acme/mcp/self`) return studioProjects();
    if (url === `${STUDIO}/api/auth/jwks`) return Response.json(JWKS);
    return new Response("no", { status: 599 });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const change = { site: "docs", draft: "ana-bta0bjsm", summary: "Home title: Summer sale", changes: [{ block: "home", path: "/sections/0/title", value: "Summer sale" }] };
const saved = (versions: Record<string, string> = { home: "v2" }) => () => Response.json({ delivered: true, outcome: { status: "saved", draft: "ana-bta0bjsm", blocks: ["home"], versions } });

describe(HANDOFF_TOOL, () => {
  test("is listed with the editor's UI (Studio still mounts the card), and says it works from any caller", async () => {
    const out = (await (await handleMcp(new Request("https://sites.test/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) }), env, null)).json()) as any;
    const t = out.result.tools.find((x: any) => x.name === HANDOFF_TOOL);
    expect(t._meta.ui.resourceUri).toBe("ui://sites/editor");
    expect(t.annotations.destructiveHint).toBe(false);
    expect(t.inputSchema.required).toEqual(["site", "draft", "summary", "changes"]);
    expect(t.description).toContain('"/sections/0/title", no `props`');
    expect(t.description).not.toContain("/props/");
    expect(t.description).toContain("from a terminal");
    expect(t.description).not.toContain("Inside deco Studio");
    // Only the editor inside Studio (the MCP app) takes relayed changes, not the standalone app.
    expect(t.description).toContain("inside deco Studio, next to the chat");
    expect(t.description).not.toContain("in deco Studio or editor.decocms.com");
    expect(t.description).toContain("never say it is saved unless the answer says so");
  });

  test("the person's open editor saved it: the answer says so, with the draft and the new version", async () => {
    objectAnswer = saved();
    const out = await call(change);
    expect(out.result.isError).toBe(false);
    expect(out.result.content[0].text).toContain("Saved in the draft `ana-bta0bjsm`");
    expect(out.result.content[0].text).toContain('"home" (version v2)');
    expect(out.result.structuredContent).toMatchObject({ kind: HANDOFF_KIND, org: "acme", site: "docs", draft: "ana-bta0bjsm", relay: { delivered: true, outcome: { status: "saved" } } });
    // The object got the change and who sends it, as Studio confirmed it: the user and org of the verified token.
    expect(objectCalls).toHaveLength(1);
    expect(objectCalls[0]!.url).toBe("https://cms-site/docs/relay");
    expect(objectCalls[0]!.headers.get(RELAY_HEADER)).toBe("1");
    expect(JSON.parse(decodeURIComponent(objectCalls[0]!.headers.get("x-editor-ctx")!))).toMatchObject({ userId: "usr_ana", owner: { id: "org_1", slug: "acme" }, projectId: "vir_docs" });
    expect(objectCalls[0]!.body).toMatchObject({ kind: HANDOFF_KIND, draft: "ana-bta0bjsm", changes: change.changes });
    // Studio verified the token (it signs it with a secret this Worker does not have).
    expect(fetched).toEqual([{ url: `${STUDIO}/api/acme/mcp/self`, auth: `Bearer ${studioToken}` }]);
  });

  test("Studio's answer is kept for a minute: a second change asks Studio nothing", async () => {
    objectAnswer = saved();
    await call(change);
    await call(change);
    expect(fetched).toHaveLength(1);
    expect(objectCalls).toHaveLength(2);
  });

  test("a conflict that waits for the person, a refusal and no answer in time: isError, and never 'saved'", async () => {
    objectAnswer = () => Response.json({ delivered: true, outcome: { status: "conflict", draft: "ana-bta0bjsm", blocks: ["home"] } });
    let out = await call(change);
    expect(out.result.isError).toBe(true);
    expect(out.result.content[0].text).toContain("NOT saved yet");
    expect(out.result.content[0].text).toContain("which version to keep");

    objectAnswer = () => Response.json({ delivered: true, outcome: { status: "refused", reason: "unsaved-edits", detail: "home" } });
    out = await call(change);
    expect(out.result.isError).toBe(true);
    expect(out.result.content[0].text).toContain("NOT applied, nothing changed");
    expect(out.result.content[0].text).toContain("not saved yet; ask again when the editor has saved them");

    objectAnswer = () => Response.json({ delivered: true, outcome: { status: "refused", reason: "invalid", detail: 'home: No field "x"' } });
    out = await call(change);
    expect(out.result.content[0].text).toContain("it does not fit the draft");

    objectAnswer = () => Response.json({ delivered: true, outcome: null });
    out = await call(change);
    expect(out.result.isError).toBe(true);
    expect(out.result.content[0].text).toContain("NOT known whether the change was saved");
    expect(out.result.content[0].text).toContain("do not tell the person it is saved");
    for (const t of [out.result.content[0].text]) expect(t).not.toContain("Saved in");
  });

  test("no editor of the person is open: isError, nothing changed, and what to do (also from a terminal)", async () => {
    const out = await call(change);
    expect(out.result.isError).toBe(true);
    const text = out.result.content[0].text as string;
    expect(text).toContain("NOT applied, nothing changed");
    expect(text).toContain("no deco Editor of this site is open for this person");
    expect(text).toContain("never writes the draft by itself");
    expect(text).toContain("Ask the person to open the site's deco Editor in deco Studio, next to the chat, on the draft `ana-bta0bjsm`");
    expect(text).toContain("the editor on editor.decocms.com does not take these changes");
    expect(text).toContain("A call from a terminal or a script has no card");
    expect(text).not.toContain("Handed");
    // The card of a chat may still try (the editor may have no channel): the change is in the answer.
    expect(out.result.structuredContent).toMatchObject({ kind: HANDOFF_KIND, changes: change.changes, relay: { delivered: false, reason: "no-editor" } });
  });

  test("the person's editor is on another draft, or the person may only view: why, and nothing changed", async () => {
    objectAnswer = () => Response.json({ delivered: false, reason: "other-draft", openDraft: "ana-other" });
    let out = await call(change);
    expect(out.result.isError).toBe(true);
    expect(out.result.content[0].text).toContain('has another draft open ("ana-other")');
    expect(out.result.content[0].text).not.toContain("card");
    objectAnswer = () => Response.json({ delivered: false, reason: "read-only" });
    out = await call(change);
    expect(out.result.content[0].text).toContain("may only view this site");
  });

  test("without the site's channel here (a preview): no editor, and nobody is asked anything", async () => {
    const out = await call(change, undefined, noChannel);
    expect(out.result.isError).toBe(true);
    expect(out.result.structuredContent.relay).toEqual({ delivered: false, reason: "no-editor" });
    expect(objectCalls).toEqual([]);
    expect(fetched).toEqual([]);
  });

  test("Studio does not confirm a chat run's token (refused, or no answer): nothing reaches the site's object; the card may still try", async () => {
    for (const status of [401, 403, 500]) {
      resetRelayCallers();
      studioProjects = () => new Response("no", { status });
      const out = await call(change);
      expect(out.result.isError).toBe(true);
      expect(out.result.content[0].text).toContain("NOT applied, nothing changed");
      expect(out.result.content[0].text).toContain("could not confirm who is calling");
      expect(out.result.content[0].text).toContain("the chat's card of this call may still hand it over");
      expect(out.result.structuredContent).toMatchObject({ kind: HANDOFF_KIND, relay: { delivered: false, reason: "unverified" } });
    }
    expect(objectCalls).toEqual([]);
  });

  test("a token of another org, a site that the person cannot see, a token with no person: nothing reaches the object", async () => {
    const unverified = (out: any) => expect(out.result.structuredContent.relay).toEqual({ delivered: false, reason: "unverified" });
    unverified(await call({ ...change, org: "other-org" }));
    studioProjects = () => Response.json({ jsonrpc: "2.0", id: 1, result: { structuredContent: { items: [{ id: "vir_x", organization_id: "org_1", metadata: { siteSlug: "another" } }] } } });
    unverified(await call(change));
    // The projects are of another org than the token says.
    studioProjects = () => Response.json({ jsonrpc: "2.0", id: 1, result: { structuredContent: { items: [{ id: "vir_docs", organization_id: "org_9", metadata: { siteSlug: "docs" } }] } } });
    unverified(await call(change));
    unverified(await call(change, { "x-studio-token": studioTokenOf({ sub: undefined }) }));
    expect(objectCalls).toEqual([]);
  });

  test("with an app token: the person is the token's, and a change needs editor:draft.write", async () => {
    objectAnswer = saved();
    const token = await mint(claims({ org: { id: "org_1", slug: "acme-org" } }));
    const out = await call({ ...change, site: "acme", org: "acme-org" }, { "x-deco-app-token": token });
    expect(out.result.isError).toBe(false);
    expect(JSON.parse(decodeURIComponent(objectCalls[0]!.headers.get("x-editor-ctx")!))).toMatchObject({ userId: "usr_ana", owner: { id: "org_1", slug: "acme-org" }, projectId: "vir_1" });

    const viewer = await mint(claims({ sites: { acme: { projectId: "vir_1", perms: ["editor:site.read"] } } }));
    const refused = await call({ ...change, site: "acme", org: "acme-org" }, { "x-deco-app-token": viewer });
    expect(refused.result.isError).toBe(true);
    expect(refused.result.structuredContent.status).toBe(403);
    expect(objectCalls).toHaveLength(1);
    // A read needs only editor:site.read.
    objectAnswer = () => Response.json({ delivered: true, outcome: { status: "read", draft: "ana-bta0bjsm", blocks: { home: { title: "Hi" } } } });
    const read = await callAs(READ_TOOL, { site: "acme", org: "acme-org", draft: "ana-bta0bjsm", blocks: ["home"] }, { "x-deco-app-token": viewer });
    expect(read.result.isError).toBe(false);
  });

  test("too many changes at once: the object's refusal reaches the model", async () => {
    objectAnswer = () => Response.json({ error: "Too many changes sent to the editor at once. Wait a minute, then send one change at a time.", code: "too_many" }, { status: 429 });
    const out = await call(change);
    expect(out.result.isError).toBe(true);
    expect(out.result.content[0].text).toContain("Too many changes");
  });

  test("the site's object fails, perhaps after it sent the change: NOT known, and the card does not hand it over again", async () => {
    const { cardMayDeliver } = await import("../src/handoff");
    for (const fail of [() => new Response("boom", { status: 500 }), () => Response.json({ delivered: "?" }), () => { throw new Error("object reset"); }]) {
      objectAnswer = fail as () => Response;
      const out = await call(change);
      expect(out.result.isError).toBe(true);
      expect(out.result.content[0].text).toContain("it is NOT known whether the change was saved");
      expect(out.result.content[0].text).toContain("do not tell the person it is saved");
      expect(out.result.structuredContent.relay).toEqual({ delivered: true, outcome: null, lost: true });
      expect(cardMayDeliver(out.result.structuredContent.relay)).toBe(false);
    }
  });

  test("the site's object refused before it sent anything (an answer with a code): nothing changed, and the card may still try", async () => {
    objectAnswer = () => Response.json({ error: "This site's drafts belong to another organization.", code: "site_owner_changed" }, { status: 409 });
    const out = await call(change);
    expect(out.result.isError).toBe(true);
    expect(out.result.content[0].text).toContain("NOT applied, nothing changed");
    expect(out.result.structuredContent.relay).toEqual({ delivered: false, reason: "unavailable" });
  });

  test("a Studio token minted for another MCP connection (a replay) is refused before Studio and the object", async () => {
    for (const connectionId of ["conn_thirdparty", "editor_org_9", undefined]) {
      const out = await call(change, { "x-studio-token": studioTokenOf({}, { connectionId }) });
      expect(out.result.isError).toBe(true);
      expect(out.result.structuredContent.status).toBe(401);
      expect(out.result.content[0].text).toContain("another connection");
    }
    expect(fetched).toEqual([]);
    expect(objectCalls).toEqual([]);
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
    expect(objectCalls).toEqual([]);
  });

  test("needs some credential, as every tool", async () => {
    const out = await call(change, {});
    expect(out.result.isError).toBe(true);
  });
});

describe(READ_TOOL, () => {
  const read = { site: "docs", draft: "ana-bta0bjsm", blocks: ["pages-home"] };

  test("is listed read-only with the editor's UI, and says it works from any caller", async () => {
    const out = (await (await handleMcp(new Request("https://sites.test/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) }), env, null)).json()) as any;
    const t = out.result.tools.find((x: any) => x.name === READ_TOOL);
    expect(t._meta.ui.resourceUri).toBe("ui://sites/editor");
    expect(t.annotations.readOnlyHint).toBe(true);
    expect(t.inputSchema.required).toEqual(["site", "draft", "blocks"]);
    expect(t.description).toContain("Use it instead of `content_rpc` or `get_draft`");
    expect(t.description).toContain("from a terminal");
  });

  test("the person's open editor read the blocks: the bodies are in the answer (once: not in structuredContent)", async () => {
    objectAnswer = () => Response.json({ delivered: true, outcome: { status: "read", draft: "ana-bta0bjsm", blocks: { "pages-home": { __resolveType: "page", title: "Summer" }, gone: null } } });
    const out = await callAs(READ_TOOL, { ...read, blocks: ["pages-home", "gone"] });
    expect(out.result.isError).toBe(false);
    expect(out.result.content[0].text).toContain('{"__resolveType":"page","title":"Summer"}');
    expect(out.result.content[0].text).toContain('"gone": not in this draft.');
    expect(out.result.structuredContent.relay).toEqual({ delivered: true, outcome: { status: "read", draft: "ana-bta0bjsm", blocks: {} } });
    expect(objectCalls[0]!.body).toMatchObject({ read: ["pages-home", "gone"], changes: [] });
  });

  test("no editor of the person open: isError, nothing read, and what to do", async () => {
    const out = await callAs(READ_TOOL, read);
    expect(out.result.isError).toBe(true);
    expect(out.result.content[0].text).toContain("NOT read");
    expect(out.result.content[0].text).toContain("Do not read the draft another way");
  });

  test("refuses what does not fit", async () => {
    expect((await callAs(READ_TOOL, { ...read, blocks: [] })).error?.message).toContain("at least one");
    expect((await callAs(READ_TOOL, { ...read, site: "Not A Slug" })).error?.message).toContain("slugs");
  });
});
