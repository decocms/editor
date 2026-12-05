// App tokens as deco Studio issues them (Studio's apps/api/src/hosted/app-token.ts), signed with a test Ed25519 key,
// and a fake Studio that publishes that key (`/api/_apps/jwks`) and exchanges OAuth tokens (`/api/_apps/editor/token`).
import { resetExchangeCache, resetJwksCache } from "../src/app-token";

export const STUDIO = "https://studio.test";
export const KID = "test-kid";
export const ALL_PERMS = ["editor:site.read", "editor:draft.write", "editor:site.publish", "editor:release.rollback", "editor:settings.write"];

const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
const other = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
const publicX = ((await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey).x!;

export const JWKS = { keys: [{ kty: "OKP", crv: "Ed25519", x: publicX, kid: KID, alg: "EdDSA", use: "sig" }] };

const b64u = (bytes: Uint8Array | string) =>
  btoa(typeof bytes === "string" ? bytes : String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

export type Claims = Record<string, unknown>;

export function claims(over: Claims = {}): Claims {
  const now = Math.floor(Date.now() / 1000);
  return {
    iss: STUDIO,
    aud: "deco:editor",
    sub: "usr_ana",
    org: { id: "org_1", slug: "acme-org" },
    sites: {
      acme: {
        projectId: "vir_1",
        perms: ALL_PERMS,
        settings: { previewServerUrl: "https://preview.acme.com", productionUrl: "https://www.acme.com", fastPreviewInPlace: false },
      },
    },
    cred: "mcpOAuth",
    iat: now,
    nbf: now,
    exp: now + 300,
    jti: crypto.randomUUID(),
    ...over,
  };
}

/** A token signed with the test key (or `wrongKey`), with any header and payload. */
export async function mint(payload: Claims = claims(), header: Record<string, unknown> = { alg: "EdDSA", typ: "at+jwt", kid: KID }, opts: { wrongKey?: boolean } = {}): Promise<string> {
  const input = `${b64u(JSON.stringify(header))}.${b64u(JSON.stringify(payload))}`;
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, (opts.wrongKey ? other : pair).privateKey, new TextEncoder().encode(input)));
  return `${input}.${b64u(sig)}`;
}

export interface FakeStudio {
  fetch: typeof fetch;
  /** Every Studio URL called (path only). */
  calls: string[];
  /** The token `POST /api/_apps/editor/token` answers with, per request body; null answers 404. */
  issue: (body: { org: string; site: string }, bearer: string) => Promise<string | null> | string | null;
}

/** A fake Studio (JWKS and the token exchange) in front of `rest` (any other URL). */
export function fakeStudio(rest: (url: string, init?: RequestInit) => Response | Promise<Response> = () => new Response("unexpected", { status: 599 })): FakeStudio {
  const out: FakeStudio = {
    calls: [],
    issue: async () => mint(),
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith(STUDIO)) out.calls.push(new URL(url).pathname);
      if (url === `${STUDIO}/api/_apps/jwks`) return Response.json(JWKS);
      if (url === `${STUDIO}/api/_apps/editor/token`) {
        const bearer = (new Headers(init?.headers).get("authorization") ?? "").replace(/^Bearer /, "");
        const token = await out.issue(JSON.parse(String(init?.body)), bearer);
        if (!token) return Response.json({ error: "site not found", code: "site_not_found" }, { status: 404 });
        return Response.json({ token, tokenType: "at+jwt", expiresAt: new Date(Date.now() + 300_000).toISOString() });
      }
      return rest(url, init);
    }) as typeof fetch,
  };
  return out;
}

export function resetTokenCaches() {
  resetJwksCache();
  resetExchangeCache();
}

export const memoryKv = () => {
  const m = new Map<string, string>();
  return {
    map: m,
    get: async (k: string, type?: string) => {
      const v = m.get(k);
      return v === undefined ? null : type === "json" ? JSON.parse(v) : v;
    },
    put: async (k: string, v: string) => void m.set(k, v),
    delete: async (k: string) => void m.delete(k),
  };
};
