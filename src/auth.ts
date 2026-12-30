// Sign-in with deco Studio: OAuth 2.1 + PKCE, public client registered per origin (production, previews, local).
// Unlike deco chat, this Worker keeps the access and refresh tokens (in KV, per session), because every request asks
// Studio for orgs and site access on behalf of the user.
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { Env } from "./env";
import { sha256hex } from "./app-token";
import { endSession, MAX_AGE, randomId, readSession, sameOrigin, startSession, writeSessionKv, b64url, type Session } from "./session";
import { authorizeScope, callbackUrl, exchangeCode, refreshToken, STUDIO_SILENT, studioClient, studioOrigin, StudioError, tokenAccepted, userinfo } from "./studio";

export const auth = new Hono<{ Bindings: Env }>();

/** The most of the cookie that `next` takes, as the cookie writes it. A browser drops a cookie over 4 KB, and the sign-in with it. */
const NEXT_MAX = 3_800;

/**
 * Where the login goes back to: an address of this site (path, query and `#`), else "/". /authorize?… is the MCP
 * consent page (src/connect.ts). An address that is too long comes back as its path alone.
 */
export function safeNext(next: string | undefined): string {
  // What a browser writes in an address: visible ASCII. It writes a space, a quote, `<` and `>` as escapes.
  if (!next || !/^\/[\x21-\x7e]*$/.test(next) || /[\\<>"]/.test(next)) return "/";
  const base = "https://editor.invalid";
  const url = URL.canParse(next, base) ? new URL(next, base) : null;
  // After `.` and `..` are resolved, a path that starts with `//` is another site too.
  if (!url || url.origin !== base || url.pathname.startsWith("//")) return "/";
  // `|` separates the parts of the cookie.
  const fits = (at: string) => encodeURIComponent(at).length <= NEXT_MAX;
  const whole = (url.pathname + url.search + url.hash).replaceAll("|", "%7C");
  return fits(whole) ? whole : fits(url.pathname) ? url.pathname : "/";
}

const sha256 = async (s: string) => b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));

auth.get("/studio/start", async (c) => {
  const origin = new URL(c.req.url).origin;
  const clientId = await studioClient(c.env, origin);
  if (!clientId) return c.text("Could not register with deco Studio.", 502);
  const state = randomId(),
    verifier = randomId();
  setCookie(c, "sites_oauth", `${state}|${safeNext(c.req.query("next"))}|${verifier}`, {
    httpOnly: true,
    secure: origin.startsWith("https:"),
    sameSite: "Lax",
    path: "/auth",
    maxAge: 600,
  });
  const url = new URL(`${studioOrigin(c.env)}/api/auth/mcp/authorize`);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: callbackUrl(origin),
    scope: authorizeScope,
    state,
    code_challenge: await sha256(verifier),
    code_challenge_method: "S256",
    // "Use another account" (src/renew.ts): Studio asks who signs in, even with a Studio session in this browser.
    ...(c.req.query("switch") === "1" ? { prompt: "login" } : {}),
  }).toString();
  return c.redirect(url.toString());
});

auth.get("/studio/callback", async (c) => {
  const [state, next, verifier] = (getCookie(c, "sites_oauth") ?? "").split("|");
  deleteCookie(c, "sites_oauth", { path: "/auth" });
  const fail = (step: string) => {
    console.warn("studio login failed", { step });
    return c.redirect("/?login_error=1");
  };
  const code = c.req.query("code");
  if (!state || !verifier || state !== c.req.query("state") || !code) return fail("state");
  const origin = new URL(c.req.url).origin;
  const clientId = await c.env.OAUTH_KV.get(`studio-client:${origin}`);
  if (!clientId) return fail("client");
  const { token: tok } = await exchangeCode(c.env, { code, origin, clientId, verifier });
  if (!tok) return fail("token");
  const who = await userinfo(c.env, tok.access_token);
  if (!who) return fail("userinfo");
  await startSession(c, {
    email: who.email.toLowerCase(),
    name: who.name?.trim() || null,
    accessToken: tok.access_token,
    refreshToken: tok.refresh_token ?? null,
    expiresAt: Date.now() + (tok.expires_in ?? 3600) * 1000,
  });
  return c.redirect(safeNext(next));
});

auth.post("/logout", async (c) => {
  if (!sameOrigin(c)) return c.json({ error: "bad_origin" }, 403);
  await endSession(c);
  return c.json({ ok: true });
});

/** The browser's session record with a usable Studio access token (renewed when it is about to expire), or null. */
async function currentRecord(c: Context<{ Bindings: Env }>): Promise<{ id: string; session: Session } | null> {
  const found = await readSession(c);
  if (!found) return null;
  const session = await freshSession(c.env, new URL(c.req.url).origin, found.id, found.session);
  return session && { id: found.id, session };
}

/** The signed-in session with a usable Studio access token, or null. Throws StudioError 503 when Studio does not answer. */
export async function currentSession(c: Context<{ Bindings: Env }>): Promise<Session | null> {
  return (await currentRecord(c))?.session ?? null;
}

/**
 * As `currentSession`, for a page that gives this login to an MCP grant: Studio itself must still accept the token. A
 * login that Studio ended looks good here until its access token expires, and a grant made from it is dead from the start.
 */
export async function acceptedSession(c: Context<{ Bindings: Env }>): Promise<Session | null> {
  const session = await currentSession(c);
  return session && (await tokenAccepted(c.env, session.accessToken)) ? session : null;
}

/** Copies the browser's login to the record of the MCP grant `sid`. From then on the two share their renewals (`chain`). */
export async function shareSession(c: Context<{ Bindings: Env }>, sid: string): Promise<Session | null> {
  const found = await currentRecord(c);
  if (!found) return null;
  let { session } = found;
  if (session.refreshToken && !session.chain) {
    session = { ...session, chain: randomId() };
    await writeTokens(c.env, `studio-tokens:${session.chain}`, session, MAX_AGE);
    await writeSessionKv(c.env, found.id, session);
  }
  await writeSessionKv(c.env, sid, session);
  return session;
}

type Tokens = Pick<Session, "accessToken" | "refreshToken" | "expiresAt">;

const writeTokens = (env: Env, key: string, { accessToken, refreshToken, expiresAt }: Tokens, ttl: number) =>
  env.OAUTH_KV.put(key, JSON.stringify({ accessToken, refreshToken, expiresAt } satisfies Tokens), { expirationTtl: ttl });

const renewedKey = async (refresh: string) => `renewed:${await sha256hex(refresh)}`;

/** Longer than a KV read can be stale (about a minute). */
const RENEWED_TTL_S = 600;
const EARLY_MS = 60_000;
/** Studio answers a repeated renewal with the same tokens for 30 seconds: all tries stay well inside them. */
const RETRY_MS = [400, 1_200];

/** The newest tokens of this login that another request, isolate or record already got, else the session as it is. */
async function newestTokens(env: Env, session: Session): Promise<Session> {
  let best = session;
  const take = (t: Tokens | null) => {
    if (t && t.expiresAt > best.expiresAt) best = { ...best, ...t };
  };
  if (session.chain) take(await env.OAUTH_KV.get<Tokens>(`studio-tokens:${session.chain}`, "json"));
  if (best.refreshToken) take(await env.OAUTH_KV.get<Tokens>(await renewedKey(best.refreshToken), "json"));
  return best;
}

/**
 * A session (browser or MCP grant) with a usable Studio access token, renewed when it is about to expire. Null when the
 * person must sign in again; throws StudioError 503 when Studio did not answer (the session may still be good).
 *
 * Studio replaces the refresh token at each use. For 30 seconds a second use gets the same answer; after that it ends
 * EVERY login of this person in the editor. So a used token must never be sent again later. KV can give an old session
 * for a minute, and it has no lock. So the winner also writes its tokens under the hash of the token it used: a request
 * with an old session looks there first, at a key that its location has not cached.
 */
export async function freshSession(env: Env, origin: string, id: string, session?: Session | null): Promise<Session | null> {
  session ??= await env.OAUTH_KV.get<Session>(`session:${id}`, "json");
  if (!session) return null;
  const fresh = (s: Session) => s.expiresAt - Date.now() > EARLY_MS;
  if (fresh(session)) return session;
  const clientId = await env.OAUTH_KV.get(`studio-client:${origin}`);
  let refused = false;
  for (let i = 0; ; i++) {
    const known = await newestTokens(env, session);
    if (fresh(known)) {
      await writeSessionKv(env, id, known);
      return known;
    }
    session = known;
    if (!session.refreshToken || !clientId) {
      refused = true;
      break;
    }
    const used = session.refreshToken;
    const answer = await refreshToken(env, { refreshToken: used, clientId });
    if (answer.token) {
      const next: Session = {
        ...session,
        accessToken: answer.token.access_token,
        refreshToken: answer.token.refresh_token ?? used,
        expiresAt: Date.now() + (answer.token.expires_in ?? 3600) * 1000,
      };
      // All are tried even if one fails: the used token is gone, and the next request needs the new one.
      const key = await renewedKey(used);
      const writes = await Promise.allSettled([
        writeTokens(env, key, next, RENEWED_TTL_S),
        ...(next.chain ? [writeTokens(env, `studio-tokens:${next.chain}`, next, MAX_AGE)] : []),
        writeSessionKv(env, id, next),
      ]);
      if (writes.some((w) => w.status === "rejected")) console.warn("studio renewal not stored everywhere");
      return next;
    }
    refused = answer.refused;
    // Also after a refusal: a request that loses a race is refused until the winner's answer is stored.
    if (i === RETRY_MS.length) break;
    await new Promise((r) => setTimeout(r, RETRY_MS[i]));
  }
  if (session.expiresAt > Date.now()) return session;
  if (refused) return null;
  throw new StudioError(503, STUDIO_SILENT);
}
