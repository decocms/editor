// Studio's app token, verified locally (src/app-token.ts): only a live EdDSA at+jwt for deco:editor from Studio's key
// passes, and only for the org and site it names; the exchange of an OAuth token is kept until a minute is left.
import { beforeEach, describe, expect, test } from "bun:test";
import { AppTokenError, appAccess, exchangeAppToken, looksLikeAppToken, PERMS, requirePerm, siteGrant, verifyAppToken } from "../src/app-token";
import { claims, fakeStudio, KID, memoryKv, mint, resetTokenCaches, STUDIO } from "./app-token-helpers";

const env = { STUDIO_ORIGIN: STUDIO };

beforeEach(() => resetTokenCaches());

async function refusal(p: Promise<unknown>): Promise<AppTokenError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof AppTokenError) return e;
    throw e;
  }
  throw new Error("expected a refusal");
}

describe("verifyAppToken", () => {
  test("a token from Studio's key passes, with its org, sites and permissions", async () => {
    const studio = fakeStudio();
    const c = await verifyAppToken(env, await mint(), { fetch: studio.fetch });
    expect(c.sub).toBe("usr_ana");
    expect(c.org).toEqual({ id: "org_1", slug: "acme-org" });
    expect(c.cred).toBe("mcpOAuth");
    const acme = c.sites.get("acme")!;
    expect(acme.projectId).toBe("vir_1");
    expect([...acme.perms]).toContain(PERMS.publish);
    expect(acme.settings).toEqual({ previewServerUrl: "https://preview.acme.com", productionUrl: "https://www.acme.com", fastPreviewInPlace: false });
    // The key is kept: the second token is checked with no call to Studio.
    await verifyAppToken(env, await mint(), { fetch: studio.fetch });
    expect(studio.calls).toEqual(["/api/auth/jwks"]);
  });

  const cases: Array<[string, () => Promise<string>]> = [
    ["alg none (no signature)", async () => (await mint(claims(), { alg: "none", typ: "at+jwt", kid: KID })).replace(/\.[^.]+$/, ".")],
    ["alg HS256", () => mint(claims(), { alg: "HS256", typ: "at+jwt", kid: KID })],
    ["Studio's session JWT (set-auth-jwt: no typ, aud = Studio)", () => mint(claims({ aud: STUDIO, iss: STUDIO }), { alg: "EdDSA", kid: KID })],
    ["typ JWT", () => mint(claims(), { alg: "EdDSA", typ: "JWT", kid: KID })],
    ["another audience", () => mint(claims({ aud: "deco:chat" }))],
    ["two audiences", () => mint(claims({ aud: ["deco:editor", "deco:chat"] }))],
    ["another issuer", () => mint(claims({ iss: "https://evil.test" }))],
    ["a signature of another key", () => mint(claims(), undefined, { wrongKey: true })],
    ["an unknown kid", () => mint(claims(), { alg: "EdDSA", typ: "at+jwt", kid: "other" })],
    ["expired", () => mint(claims({ iat: Math.floor(Date.now() / 1000) - 400, exp: Math.floor(Date.now() / 1000) - 100 }))],
    ["a life over five minutes", () => mint(claims({ exp: Math.floor(Date.now() / 1000) + 3600 }))],
    ["issued in the future", () => mint(claims({ iat: Math.floor(Date.now() / 1000) + 600, exp: Math.floor(Date.now() / 1000) + 900 }))],
    ["not valid yet", () => mint(claims({ nbf: Math.floor(Date.now() / 1000) + 600 }))],
    ["a crit header", () => mint(claims(), { alg: "EdDSA", typ: "at+jwt", kid: KID, crit: ["exp"] })],
    ["no org id", () => mint(claims({ org: { slug: "acme-org" } }))],
    ["no credential kind", () => mint(claims({ cred: "studioJwt" }))],
    ["a payload changed after signing", async () => {
      const [h, , s] = (await mint()).split(".");
      return `${h}.${btoa(JSON.stringify(claims({ sub: "usr_admin" }))).replace(/=+$/, "")}.${s}`;
    }],
    ["not a JWT", async () => "abc"],
  ];
  test.each(cases)("refuses %s with 401", async (_label, token) => {
    const e = await refusal(verifyAppToken(env, await token(), { fetch: fakeStudio().fetch }));
    expect(e.status).toBe(401);
    expect(e.code).toBe("unauthenticated");
  });

  test("only the OKP Ed25519 key with the token's kid verifies: a token naming an RSA, EC or Ed448 kid is refused", async () => {
    const studio = fakeStudio();
    for (const kid of ["rsa-kid", "ec-kid", "x448-kid"]) {
      const e = await refusal(verifyAppToken(env, await mint(claims(), { alg: "EdDSA", typ: "at+jwt", kid }), { fetch: studio.fetch }));
      expect(e.status).toBe(401);
    }
    expect((await verifyAppToken(env, await mint(), { fetch: studio.fetch })).sub).toBe("usr_ana");
  });

  test("an unknown kid refetches the key set at most once per 30 s", async () => {
    const studio = fakeStudio();
    const bad = await mint(claims(), { alg: "EdDSA", typ: "at+jwt", kid: "rotated" });
    for (let i = 0; i < 3; i++) await refusal(verifyAppToken(env, bad, { fetch: studio.fetch }));
    expect(studio.calls).toEqual(["/api/auth/jwks"]);
  });

  test("a cold isolate that cannot read Studio's keys answers 503, not 401; the next try waits 30 s", async () => {
    let n = 0;
    const down = (async () => {
      n++;
      return new Response("down", { status: 502 });
    }) as unknown as typeof fetch;
    const e = await refusal(verifyAppToken(env, await mint(), { fetch: down }));
    expect([e.status, e.code]).toEqual([503, "keys_unavailable"]);
    expect((await refusal(verifyAppToken(env, await mint(), { fetch: down }))).status).toBe(503);
    expect(n).toBe(1);
  });

  test("concurrent misses share one key fetch (single flight)", async () => {
    const studio = fakeStudio();
    const slow = (async (u: RequestInfo | URL, i?: RequestInit) => {
      await new Promise((r) => setTimeout(r, 20));
      return studio.fetch(u, i);
    }) as typeof fetch;
    const tokens = await Promise.all([mint(), mint(), mint()]);
    const out = await Promise.all(tokens.map((t) => verifyAppToken(env, t, { fetch: slow })));
    expect(out.every((c) => c.sub === "usr_ana")).toBe(true);
    expect(studio.calls).toEqual(["/api/auth/jwks"]);
  });

  test("past the TTL a known key is still served while a refresh runs in the background", async () => {
    const studio = fakeStudio();
    await verifyAppToken(env, await mint(), { fetch: studio.fetch });
    const realNow = Date.now;
    Date.now = () => realNow() + 11 * 60_000;
    try {
      let released!: () => void;
      const gate = new Promise<void>((r) => (released = r));
      const slow = (async (u: RequestInfo | URL, i?: RequestInit) => {
        await gate;
        return studio.fetch(u, i);
      }) as typeof fetch;
      const c = await verifyAppToken(env, await mint(claims({ iat: Math.floor(Date.now() / 1000), nbf: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 300 })), { fetch: slow });
      expect(c.sub).toBe("usr_ana");
      released();
      await new Promise((r) => setTimeout(r, 5));
      expect(studio.calls).toEqual(["/api/auth/jwks", "/api/auth/jwks"]);
    } finally {
      Date.now = realNow;
    }
  });

  test("looksLikeAppToken reads only the header (no verification)", async () => {
    expect(looksLikeAppToken(await mint())).toBe(true);
    expect(looksLikeAppToken(await mint(claims(), { alg: "HS256", typ: "JWT" }))).toBe(false);
    expect(looksLikeAppToken("studio-oauth-token")).toBe(false);
  });
});

describe("siteGrant and requirePerm", () => {
  test("only the token's org (by slug) and a site it names with site.read", async () => {
    const c = await verifyAppToken(
      env,
      await mint(claims({ sites: { acme: { projectId: "vir_1", perms: ["editor:site.read"] }, ghost: { projectId: null, perms: ["editor:draft.write"] } } })),
      { fetch: fakeStudio().fetch },
    );
    expect(siteGrant(c, "acme-org", "acme").projectId).toBe("vir_1");
    for (const [org, site] of [["other-org", "acme"], ["acme-org", "beta"], ["acme-org", "ACME"], ["ACME-ORG", "acme"], ["acme-org", "ghost"], ["acme-org", "__proto__"], ["acme-org", "constructor"]] as const) {
      expect(() => siteGrant(c, org, site)).toThrow(AppTokenError);
    }
    const grant = siteGrant(c, "acme-org", "acme");
    expect(() => requirePerm(grant, PERMS.read)).not.toThrow();
    let e: unknown;
    try {
      requirePerm(grant, PERMS.publish);
    } catch (x) {
      e = x;
    }
    expect(e).toBeInstanceOf(AppTokenError);
    expect((e as AppTokenError).status).toBe(403);
  });
});

test("a site missing from a token Studio cut (sitesTruncated) is 422 too_many_sites, not 404", async () => {
  const c = await verifyAppToken(env, await mint(claims({ sitesTruncated: true })), { fetch: fakeStudio().fetch });
  expect(siteGrant(c, "acme-org", "acme").projectId).toBe("vir_1");
  let e: unknown;
  try {
    siteGrant(c, "acme-org", "site-101");
  } catch (x) {
    e = x;
  }
  expect([(e as AppTokenError).status, (e as AppTokenError).code]).toEqual([422, "too_many_sites"]);
});

describe("exchangeAppToken", () => {
  test("one Studio call per OAuth token, org and site while more than a minute is left; KV serves other isolates", async () => {
    const studio = fakeStudio();
    const kv = memoryKv();
    const e = { STUDIO_ORIGIN: STUDIO, OAUTH_KV: kv as never };
    const bodies: unknown[] = [];
    studio.issue = (body, bearer) => {
      bodies.push({ body, bearer });
      return mint();
    };
    const a = await exchangeAppToken(e, "oauth-1", "acme-org", "acme", { fetch: studio.fetch });
    expect(await exchangeAppToken(e, "oauth-1", "acme-org", "acme", { fetch: studio.fetch })).toBe(a);
    expect(bodies).toEqual([{ body: { org: "acme-org", site: "acme" }, bearer: "oauth-1" }]);
    // The KV key is the SHA-256 of the OAuth token, never the token itself.
    expect([...kv.map.keys()].some((k) => k.includes("oauth-1"))).toBe(false);
    expect([...kv.map.keys()]).toHaveLength(1);
    // Another isolate (empty memory) reads KV.
    resetTokenCaches();
    expect(await exchangeAppToken(e, "oauth-1", "acme-org", "acme", { fetch: studio.fetch })).toBe(a);
    expect(bodies).toHaveLength(1);
    // Another site is another token.
    await exchangeAppToken(e, "oauth-1", "acme-org", "beta", { fetch: studio.fetch });
    expect(bodies).toHaveLength(2);
    // Under a minute left: a new one.
    await exchangeAppToken(e, "oauth-1", "acme-org", "acme", { fetch: studio.fetch, now: Date.now() + 250_000 });
    expect(bodies).toHaveLength(3);
  });

  test("Studio's refusals keep their status", async () => {
    const e = { STUDIO_ORIGIN: STUDIO, OAUTH_KV: memoryKv() as never };
    const studio = fakeStudio();
    studio.issue = () => null;
    expect((await refusal(exchangeAppToken(e, "t", "acme-org", "nope", { fetch: studio.fetch }))).status).toBe(404);
    const forbidden = (async () => Response.json({ error: "forbidden", code: "credential_not_supported" }, { status: 403 })) as unknown as typeof fetch;
    const r = await refusal(exchangeAppToken(e, "t2", "acme-org", "acme", { fetch: forbidden }));
    expect([r.status, r.code]).toEqual([403, "credential_not_supported"]);
    const down = (async () => new Response("x", { status: 500 })) as unknown as typeof fetch;
    expect((await refusal(exchangeAppToken(e, "t3", "acme-org", "acme", { fetch: down }))).status).toBe(502);
  });

  test("appAccess verifies what the exchange returned: a token for another org is refused", async () => {
    const studio = fakeStudio();
    studio.issue = () => mint(claims({ org: { id: "org_2", slug: "other-org" } }));
    const e = { STUDIO_ORIGIN: STUDIO, OAUTH_KV: memoryKv() as never };
    expect((await refusal(appAccess(e, { studioBearer: "t" }, "acme-org", "acme", { fetch: studio.fetch }))).status).toBe(404);
  });
});
