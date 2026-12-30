// Signing in again for an MCP grant (src/renew.ts), from the refused tool call to the working one.
import { afterEach, beforeEach, describe, expect, mock, setSystemTime, test } from "bun:test";
import { memoryKv } from "./app-token-helpers";
import { fakeLoginStudio } from "./studio-login-helpers";

mock.module("../dist-mcp/index.html", () => ({ default: "<html><head></head><body>app</body></html>" }));
const { Hono } = await import("hono");
const { auth, freshSession } = await import("../src/auth");
const { renew, signInLink, maskEmail } = await import("../src/renew");
const { handleMcp } = await import("../src/mcp");
const { signInOf } = await import("../src/signed-out");
mock.module("cloudflare:workers", () => ({ WorkerEntrypoint: class {} }));
const { connect } = await import("../src/connect");

const ORIGIN = "https://editor.test";
const ANA = "ana@acme.example.com";
const BIA = "bia@acme.example.com";
const grant = { sid: "grant-sid", email: ANA };
const app = new Hono().route("/auth", auth as never).route("/auth", renew as never);
let env: { OAUTH_KV: ReturnType<typeof memoryKv> };
let studio: ReturnType<typeof fakeLoginStudio>;
const realFetch = globalThis.fetch;
beforeEach(() => {
  env = { STUDIO_ORIGIN: "https://studio.test", OAUTH_KV: memoryKv(), SESSION_SECRET: "x" } as never;
  env.OAUTH_KV.map.set(`studio-client:${ORIGIN}`, "client");
  studio = fakeLoginStudio({ get now() { return Date.now(); } });
  globalThis.fetch = studio.fetch;
});
afterEach(() => {
  setSystemTime();
  globalThis.fetch = realFetch;
});

const req = (path: string, cookie = "", init: RequestInit & { headers?: Record<string, string> } = {}) =>
  app.request(new Request(new URL(path, ORIGIN), { ...init, headers: { ...init.headers, ...(cookie ? { cookie } : {}) } }), undefined, env as never);
/** Follows /auth/studio/start as `email`; the session cookie and where it leads. */
const signIn = async (start: string, email: string) => {
  const s = await req(start);
  const to = new URL(s.headers.get("location")!);
  const back = await req(`/auth/studio/callback?code=${email}&state=${to.searchParams.get("state")}`, s.headers.get("set-cookie")!.split(";")[0]!);
  return { cookie: back.headers.getSetCookie().find((c) => c.startsWith("sites_session="))!.split(";")[0]!, next: back.headers.get("location")!, prompt: to.searchParams.get("prompt") };
};
const confirm = (url: string, cookie: string, decision = "renew", headers: Record<string, string> = { origin: ORIGIN }) =>
  req(url, cookie, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...headers }, body: `decision=${decision}` });
const link = () => signInLink(env as never, ORIGIN, grant);
const grantSession = () => freshSession(env as never, ORIGIN, grant.sid);

describe("the way back from the sign-in", () => {
  test("the whole address comes back through the cookie: its query and its #", async () => {
    for (const at of ["/acme/shop/content?block=a*b%2Fc&path=/x,y:z#top", "/acme/shop/content?block=100%25", `/acme/shop/content?block=${"a".repeat(3000)}`])
      expect((await signIn(`/auth/studio/start?next=${encodeURIComponent(at)}`, ANA)).next).toBe(at);
  });
  test("an address that is too long, or with the cookie's separator, does not stop the sign-in", async () => {
    const start = `/auth/studio/start?next=${encodeURIComponent(`/acme/shop/content?block=${"é".repeat(20)}${"%2F".repeat(2000)}`)}`;
    expect((await req(start)).headers.get("set-cookie")!.split(";")[0]!.length).toBeLessThan(4096);
    expect((await signIn(`/auth/studio/start?next=${encodeURIComponent("/acme/shop/content?block=a|b")}`, ANA)).next).toBe("/acme/shop/content?block=a%7Cb");
    expect((await signIn(`/auth/studio/start?next=${encodeURIComponent("//evil.example")}`, ANA)).next).toBe("/");
  });
});

describe("the sign-in link of a grant", () => {
  test("sign in, confirm, and the grant works; the link holds no token, session id or email", async () => {
    const { url } = await link();
    expect(url).not.toContain(grant.sid);
    expect(url).not.toContain("ana");
    const first = await req(url);
    expect(first.status).toBe(302);
    const { cookie, next } = await signIn(first.headers.get("location")!, ANA);
    expect(new URL(next, ORIGIN).href).toBe(url);
    const page = await req(next, cookie);
    const html = await page.text();
    expect(page.status).toBe(200);
    expect(html).toContain(ANA);
    for (const secret of [grant.sid, "a1", "r1"]) expect(html).not.toMatch(new RegExp(`\\b${secret}\\b`));
    expect(page.headers.get("x-frame-options")).toBe("DENY");
    expect(page.headers.get("cache-control")).toBe("no-store");
    // `no-referrer` would make the browser post `Origin: null`, which this page refuses.
    expect(page.headers.get("referrer-policy")).toBe("same-origin");
    // Reading the page renews nothing.
    expect(await grantSession()).toBeNull();
    expect((await confirm(url, cookie)).status).toBe(200);
    expect(studio.alive((await grantSession())!.accessToken)).toBe(true);
  });

  test("a used link is refused, and does not renew", async () => {
    const { url } = await link();
    const { cookie } = await signIn("/auth/studio/start", ANA);
    await confirm(url, cookie);
    env.OAUTH_KV.map.delete(`session:${grant.sid}`);
    expect((await confirm(url, cookie)).status).toBe(410);
    expect((await req(url, cookie)).status).toBe(410);
    expect(await grantSession()).toBeNull();
    expect((await link()).url).not.toBe(url);
  });

  test("an old link is refused, also when KV still has it", async () => {
    const { url } = await link();
    const { cookie } = await signIn("/auth/studio/start", ANA);
    setSystemTime(new Date(Date.now() + 10 * 60_000 + 1));
    expect((await req(url, cookie)).status).toBe(410);
    expect((await confirm(url, cookie)).status).toBe(410);
    expect(await grantSession()).toBeNull();
  });

  test("another account is refused with a clear page; the link still works for the right one", async () => {
    const { url } = await link();
    const bia = await signIn("/auth/studio/start", BIA);
    const page = await req(url, bia.cookie);
    expect(page.status).toBe(403);
    const html = await page.text();
    expect(html).toContain("This is a different account");
    expect(html).toContain(BIA);
    expect(html).toContain(maskEmail(ANA));
    expect(html).not.toContain(ANA);
    expect((await confirm(url, bia.cookie)).status).toBe(403);
    expect(await grantSession()).toBeNull();
    // "Use another account" signs this browser out and makes Studio ask who signs in.
    const other = await confirm(url, bia.cookie, "switch");
    const ana = await signIn(other.headers.get("location")!, ANA);
    expect(ana.prompt).toBe("login");
    expect((await confirm(ana.next, ana.cookie)).status).toBe(200);
    expect((await grantSession())!.email).toBe(ANA);
  });

  test("only this page confirms, and only with a live login", async () => {
    const { url } = await link();
    const { cookie } = await signIn("/auth/studio/start", ANA);
    expect((await confirm(url, cookie, "renew", { origin: "https://assets.decocms.com" })).status).toBe(403);
    expect((await confirm(url, cookie, "renew", {})).status).toBe(403);
    expect((await confirm(url, cookie, "renew", { origin: ORIGIN, "sec-fetch-site": "same-site" })).status).toBe(403);
    expect((await confirm(url, cookie, "nonsense")).status).toBe(400);
    // The cookie looks good here, but Studio ended the login: sign in, never a grant that is dead from the start.
    studio.endAll(ANA);
    for (const r of [await req(url, cookie), await confirm(url, cookie)]) expect(r.headers.get("location")).toStartWith("/auth/studio/start?");
    studio.state.mode = "down";
    expect((await req(url, cookie)).status).toBe(503);
    expect(await grantSession()).toBeNull();
  });

  test("a made-up link is refused; Portuguese when the browser asks for it", async () => {
    const r = await req(`/auth/renew/${"x".repeat(43)}`, "", { headers: { "accept-language": "pt-BR,pt;q=0.9" } });
    expect(r.status).toBe(410);
    expect(await r.text()).toContain("Este link não vale mais");
    expect((await req("/auth/renew/short")).status).toBe(410);
  });
});

test("connecting never makes a grant from a login that Studio ended: it signs in first", async () => {
  const { cookie } = await signIn("/auth/studio/start", ANA);
  const made: unknown[] = [];
  const oauth = {
    parseAuthRequest: async () => ({ clientId: "c", redirectUri: "https://host.example.com/cb", scope: ["sites"], state: "s" }),
    lookupClient: async () => ({ clientName: "Host" }),
    completeAuthorization: async (o: { props: unknown }) => (made.push(o.props), { redirectTo: "https://host.example.com/cb?code=1" }),
  };
  const authorize = (method: "GET" | "POST") =>
    connect.request(new Request(`${ORIGIN}/authorize?client_id=c`, { method, headers: { cookie, origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" }, ...(method === "POST" ? { body: "decision=approve&q=%3Fclient_id%3Dc" } : {}) }), undefined, { ...env, OAUTH_PROVIDER: oauth } as never);
  expect((await authorize("GET")).status).toBe(200);
  studio.endAll(ANA);
  for (const method of ["GET", "POST"] as const) expect((await authorize(method)).headers.get("location")).toStartWith("/auth/studio/start?next=");
  studio.state.mode = "down";
  expect((await authorize("POST")).status).toBe(503);
  expect(made).toEqual([]);
});

describe("tool calls of a signed-out grant", () => {
  const call = (name: string, args: unknown, g: { bearer: string } | null, none: Parameters<typeof handleMcp>[3], headers: Record<string, string> = {}) =>
    handleMcp(new Request(`${ORIGIN}/mcp`, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }), env as never, g, none).then(async (r) => ((await r.json()) as { result: any }).result);
  const none = () => ({ signIn: link, silent: false });

  test("a code and a link for the app, a text with the link for an agent; a burst gives one link", async () => {
    const [a, b] = [await call("list_organizations", {}, null, none()), await call("list_drafts", { org: "acme", site: "docs" }, null, none())];
    expect(a.isError).toBe(true);
    expect(a.structuredContent).toMatchObject({ status: 401, code: "signed_out" });
    const signIn = signInOf(a)!;
    expect(a.content[0].text).toContain(signIn.url);
    expect(signInOf(b)!.url).toBe(signIn.url);
    expect(JSON.stringify([a, b])).not.toContain(grant.sid);
  });

  test("Studio refuses a token that looked good: signed out too, for Studio's tools and the CMS's", async () => {
    globalThis.fetch = (async () => Response.json({ error: "no" }, { status: 401 })) as never;
    for (const [name, args] of [["list_organizations", {}], ["list_drafts", { org: "acme", site: "docs" }], ["open_site_editor", { org: "acme", site: "docs" }]] as const)
      expect(signInOf(await call(name, args, { bearer: "ended" }, none()))?.url).toContain("/auth/renew/");
  });

  test("a 401 with another cause, while Studio still accepts the login, asks for no sign-in", async () => {
    globalThis.fetch = (async (u: string) => (String(u).endsWith("/userinfo") ? Response.json({}) : Response.json({ error: "no" }, { status: 401 }))) as never;
    for (const [name, args] of [["list_organizations", {}], ["list_drafts", { org: "acme", site: "docs" }]] as const) {
      const r = await call(name, args, { bearer: "good" }, none());
      expect(r.isError).toBe(true);
      expect(signInOf(r)).toBeUndefined();
    }
  });

  test("Studio does not answer the renewal: try again, no sign-in", async () => {
    const r = await call("list_organizations", {}, null, { signIn: link, silent: true });
    expect(r.structuredContent).toMatchObject({ status: 503, code: "studio_unavailable" });
    expect(signInOf(r)).toBeUndefined();
    expect(env.OAUTH_KV.map.size).toBe(1);
  });

  test("Studio's own path never gets a link", async () => {
    globalThis.fetch = (async () => Response.json({ error: "no" }, { status: 401 })) as never;
    for (const n of [null, none()]) {
      const r = await call("list_organizations", {}, null, n, { "x-studio-token": "h.e30.s" });
      expect(signInOf(r)).toBeUndefined();
      expect(JSON.stringify(r)).not.toContain("renew");
    }
  });
});
