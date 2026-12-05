import { describe, expect, mock, test } from "bun:test";

mock.module("cloudflare:workers", () => ({ WorkerEntrypoint: class {} }));
const { consentPage, connect } = await import("../src/connect");
const { auth } = await import("../src/auth");

describe("consent page", () => {
  const html = consentPage({
    client: "Claude <script>",
    redirectHost: "claude.ai",
    email: "a@b.co",
    scopes: ["sites", "offline_access"],
    q: '?client_id=x&state="s"',
  });

  test("renders the same form fields", () => {
    expect(html).toContain('<form method="post">');
    expect(html).toContain('<input type="hidden" name="q" value="?client_id=x&#38;state=&#34;s&#34;">');
    expect(html).toContain('name="decision" value="approve">Allow</button>');
    expect(html).toContain('name="decision" value="deny">Cancel</button>');
    expect(html.indexOf('value="approve"')).toBeLessThan(html.indexOf('value="deny"'));
  });

  test("escapes and shows client, scopes and account", () => {
    expect(html).not.toContain("<script>");
    expect(html).toContain("Connect Claude &#60;script&#62;?");
    expect(html).toContain("sites, offline_access");
    expect(html).toContain("a@b.co");
    expect(html).toContain("<svg");
  });
});

describe("cookie-authenticated posts come only from this origin", () => {
  const env = { SESSION_SECRET: "x", OAUTH_KV: { get: async () => null, delete: async () => {} } } as never;
  const post = (app: { request: (r: Request, i?: unknown, e?: unknown) => Response | Promise<Response> }, path: string, headers: Record<string, string>) =>
    app.request(new Request(`https://editor.test${path}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...headers }, body: "decision=approve&q=" }), undefined, env);

  test("POST /authorize from another origin (a same-site SVG on assets.decocms.com) is 403", async () => {
    expect((await post(connect, "/authorize", { origin: "https://assets.decocms.com" })).status).toBe(403);
    expect((await post(connect, "/authorize", {})).status).toBe(403);
    expect((await post(connect, "/authorize", { origin: "https://editor.test", "sec-fetch-site": "same-site" })).status).toBe(403);
    // From the consent page itself it goes on (no session here: back to sign-in).
    expect((await post(connect, "/authorize", { origin: "https://editor.test", "sec-fetch-site": "same-origin" })).status).toBe(302);
  });

  test("POST /auth/logout from another origin is 403", async () => {
    expect((await post(auth, "/logout", { origin: "https://assets.decocms.com" })).status).toBe(403);
    expect((await post(auth, "/logout", { origin: "https://editor.test" })).status).toBe(200);
  });
});
