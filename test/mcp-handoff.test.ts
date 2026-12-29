// edit_open_draft (src/mcp.ts, src/handoff.ts): a chat inside deco Studio hands a content change to the open editor.
// The tool checks the change and gives it back. It writes nothing and calls nothing, so a hosted chat run, which has
// no app token, can call it.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";

mock.module("../dist-mcp/index.html", () => ({ default: "<html><head></head><body>app</body></html>" }));
const { handleMcp } = await import("../src/mcp");
const { HANDOFF_KIND, HANDOFF_TOOL, READ_TOOL } = await import("../src/handoff");

const objectCalls: string[] = [];
const env = { STUDIO_ORIGIN: "https://studio.test", CMS_SITE: { idFromName: (n: string) => n, get: () => ({ fetch: async (url: string) => (objectCalls.push(url), Response.json({})) }) } } as never;
const studioToken = `h.${btoa(JSON.stringify({ sub: "usr_ana", metadata: { organizationSlug: "acme" } })).replace(/=+$/, "")}.s`;
const call = async (args: Record<string, unknown>, headers: Record<string, string> = { "x-studio-token": studioToken }) =>
  (await (
    await handleMcp(
      new Request("https://sites.test/mcp", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: HANDOFF_TOOL, arguments: args } }) }),
      env,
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
    expect(out.result.content[0].text).toContain("no card in the chat shows the result");
    expect(out.result.content[0].text).toContain("Tell the person in your own words what you sent and to which draft, and do not say it is saved yet");
    expect(out.result.content[0].text).toContain("do not publish");
    expect(objectCalls).toEqual([]);
    expect(fetched).toEqual([]);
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
    expect(objectCalls).toEqual([]);
    expect(fetched).toEqual([]);
  });

  test("refuses what does not fit", async () => {
    expect((await callRead({ site: "docs", draft: "ana-bta0bjsm", blocks: [] })).error?.message).toContain("at least one");
    expect((await callRead({ site: "Not A Slug", draft: "ana-bta0bjsm", blocks: ["x"] })).error?.message).toContain("slugs");
  });
});
