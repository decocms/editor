// The MCP app's saves and publishes straight to the Worker (web/direct-tools.ts): only on the Worker's own origin, only
// with a ticket already in hand (asked in the background through the proxy), and any failure goes through the proxy.
import { describe, expect, test } from "bun:test";
import { directOrigin, directTools, MAX_FAILURES, REFRESH_BEFORE_MS, RETRY_TICKET_MS } from "../web/direct-tools";

const ORIGIN = "https://editor.test";
const tick = () => new Promise((r) => setTimeout(r, 0));
const ok = (body: unknown, headers: Record<string, string> = {}) => Response.json({ content: [], structuredContent: body, isError: false }, { headers });
const err = (status: number, code: string) => Response.json({ content: [{ type: "text", text: code }], structuredContent: { status, code, error: code }, isError: true }, { status });

function setup(o: { origin?: string | null; ticket?: () => Promise<unknown>; fetch?: (url: string, init: RequestInit) => Promise<Response> } = {}) {
  let now = 1_000_000;
  const calls = { proxy: [] as string[], ticket: 0, fetch: [] as Array<{ url: string; init: RequestInit }> };
  const t = directTools({
    origin: o.origin === undefined ? ORIGIN : o.origin,
    now: () => now,
    proxy: (org, site) => async (tool, args) => {
      calls.proxy.push(`${org}/${site}/${tool}:${JSON.stringify(args)}`);
      return { status: 200, body: { via: "proxy" }, timing: null };
    },
    ticket: async () => {
      calls.ticket++;
      return (o.ticket?.() ?? Promise.resolve({ structuredContent: { ticket: "T1", expiresAt: new Date(now + 300_000).toISOString() } })) as never;
    },
    fetch: (async (url: string, init: RequestInit) => {
      calls.fetch.push({ url, init });
      return o.fetch ? o.fetch(url, init) : ok({ via: "direct" }, { "server-timing": "total;dur=5" });
    }) as never,
  });
  const cms = t.cms("acme-org", "acme");
  return { cms, calls, advance: (ms: number) => (now += ms) };
}

describe("directOrigin", () => {
  test("only the page served from the Worker's own origin", () => {
    expect(directOrigin(ORIGIN, ORIGIN)).toBe(ORIGIN);
    expect(directOrigin("null", ORIGIN)).toBeNull(); // srcdoc
    expect(directOrigin("https://x.apps.decocms.com", ORIGIN)).toBeNull(); // another host's sandbox
    expect(directOrigin(ORIGIN, null)).toBeNull();
  });
});

describe("the direct path", () => {
  test("the first call goes through the proxy while the ticket is asked; the next save goes straight, with the ticket in a header", async () => {
    const { cms, calls } = setup();
    expect(await cms("content_rpc", { draft: "d1", calls: [] })).toMatchObject({ body: { via: "proxy" } });
    expect(calls.ticket).toBe(1);
    await tick();
    const r = await cms("content_rpc", { draft: "d1", calls: [] });
    expect(r).toMatchObject({ status: 200, body: { via: "direct" }, timing: "total;dur=5", transport: "direct" });
    expect(calls.fetch).toHaveLength(1);
    const { url, init } = calls.fetch[0]!;
    expect(url).toBe(`${ORIGIN}/api/acme-org/acme/tools/content_rpc`);
    expect(new Headers(init.headers).get("x-deco-editor-ticket")).toBe("T1");
    expect(init.credentials).toBe("omit");
    expect(url).not.toContain("T1");
    // The tool's own arguments, without org and site (the path names them).
    expect(JSON.parse(String(init.body))).toEqual({ draft: "d1", calls: [] });
  });

  test("publish goes straight too; every other tool through the proxy", async () => {
    const { cms, calls } = setup();
    await cms("list_drafts", {});
    await tick();
    await cms("publish", { draft: "d1", message: "m" });
    await cms("list_drafts", {});
    await cms("rollback", { revision: "r", message: "m" });
    expect(calls.fetch.map((f) => f.url.split("/").pop())).toEqual(["publish"]);
    expect(calls.proxy.map((p) => p.split(":")[0])).toEqual(["acme-org/acme/list_drafts", "acme-org/acme/list_drafts", "acme-org/acme/rollback"]);
  });

  test("a page not on the Worker's origin never asks for a ticket", async () => {
    const { cms, calls } = setup({ origin: null });
    await cms("content_rpc", {});
    await tick();
    await cms("content_rpc", {});
    expect(calls.ticket).toBe(0);
    expect(calls.fetch).toHaveLength(0);
  });

  test("a refused ticket (another host, a site on hold) stops the asking for the site", async () => {
    const { cms, calls } = setup({ ticket: async () => ({ isError: true, structuredContent: { status: 403, code: "direct_ticket_studio_only" } }) });
    await cms("content_rpc", {});
    await tick();
    await cms("content_rpc", {});
    await cms("content_rpc", {});
    expect(calls.ticket).toBe(1);
    expect(calls.fetch).toHaveLength(0);
  });

  test("a ticket not given (Studio slow, a sign-in needed) is asked again only after a pause", async () => {
    const { cms, calls, advance } = setup({ ticket: async () => ({ isError: true, structuredContent: { status: 401, code: "signed_out" } }) });
    await cms("content_rpc", {});
    await tick();
    await cms("content_rpc", {});
    await cms("content_rpc", {});
    expect(calls.ticket).toBe(1);
    advance(RETRY_TICKET_MS);
    await cms("content_rpc", {});
    expect(calls.ticket).toBe(2);
    expect(calls.fetch).toHaveLength(0);
  });

  test("the ticket is asked again a minute before it ends, and not used in its last seconds", async () => {
    const { cms, calls, advance } = setup();
    await cms("content_rpc", {});
    await tick();
    advance(300_000 - REFRESH_BEFORE_MS + 1);
    await cms("content_rpc", {});
    expect(calls.ticket).toBe(2);
    expect(calls.fetch).toHaveLength(1);
    await tick();
    advance(200_000); // the new ticket is good: used
    await cms("content_rpc", {});
    expect(calls.fetch).toHaveLength(2);
    advance(97_000); // 3 s left: the proxy
    await cms("content_rpc", {});
    expect(calls.fetch).toHaveLength(2);
    expect(calls.proxy.at(-1)).toContain("content_rpc");
  });
});

describe("the fallback", () => {
  const afterTicket = async (fetchImpl: (url: string, init: RequestInit) => Promise<Response>) => {
    const s = setup({ fetch: fetchImpl });
    await s.cms("content_rpc", {});
    await tick();
    s.calls.proxy.length = 0;
    return s;
  };

  test("a network failure: the proxy", async () => {
    const { cms, calls } = await afterTicket(async () => {
      throw new TypeError("Failed to fetch");
    });
    expect(await cms("content_rpc", {})).toMatchObject({ body: { via: "proxy" } });
    expect(calls.proxy).toHaveLength(1);
  });

  test("an answer that is not a tool result (an error page, bad_origin): the proxy", async () => {
    const { cms, calls } = await afterTicket(async () => new Response("<html>502</html>", { status: 502 }));
    expect(await cms("content_rpc", {})).toMatchObject({ body: { via: "proxy" } });
    const s2 = await afterTicket(async () => Response.json({ error: "bad_origin" }, { status: 403 }));
    expect(await s2.cms("publish", {})).toMatchObject({ body: { via: "proxy" } });
    expect(calls.proxy).toHaveLength(1);
  });

  test("a refused or old ticket: the proxy, and a new ticket is asked", async () => {
    const { cms, calls } = await afterTicket(async () => err(401, "ticket_invalid"));
    expect(await cms("content_rpc", {})).toMatchObject({ body: { via: "proxy" } });
    await cms("content_rpc", {});
    expect(calls.ticket).toBe(2);
  });

  test("a draft only Studio's table lists: the proxy takes it in", async () => {
    const { cms, calls } = await afterTicket(async () => err(404, "draft_not_found"));
    expect(await cms("content_rpc", { draft: "old" })).toMatchObject({ body: { via: "proxy" } });
    expect(calls.proxy).toHaveLength(1);
  });

  test("the CMS's own answers are kept: a conflict, a refusal of permission, a wrong argument", async () => {
    for (const [status, code] of [
      [409, "publish_conflict"],
      [403, "forbidden"],
      [400, "invalid_arguments"],
      [500, "internal"],
    ] as const) {
      const { cms, calls } = await afterTicket(async () => err(status, code));
      expect(await cms("publish", {})).toMatchObject({ status, body: { code }, transport: "direct" });
      expect(calls.proxy).toHaveLength(0);
    }
  });

  test(`after ${MAX_FAILURES} failures in a row the page uses only the proxy`, async () => {
    const { cms, calls } = await afterTicket(async () => {
      throw new TypeError("blocked by CSP");
    });
    for (let i = 0; i < MAX_FAILURES + 2; i++) await cms("content_rpc", {});
    expect(calls.fetch).toHaveLength(MAX_FAILURES);
    expect(calls.proxy).toHaveLength(MAX_FAILURES + 2);
  });

  test("a success resets the count", async () => {
    let n = 0;
    const { cms, calls } = await afterTicket(async () => {
      if (++n % 2) throw new TypeError("flaky");
      return ok({ via: "direct" });
    });
    for (let i = 0; i < 10; i++) await cms("content_rpc", {});
    expect(calls.fetch).toHaveLength(10);
  });
});
