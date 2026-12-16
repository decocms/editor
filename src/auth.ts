// Sign-in with deco Studio: OAuth 2.1 + PKCE, public client registered per origin (production, previews, local).
// Unlike deco chat, this Worker keeps the access and refresh tokens (in KV, per session), because every request asks
// Studio for orgs and site access on behalf of the user.
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { Env } from "./env";
import { endSession, randomId, readSession, sameOrigin, startSession, writeSessionKv, b64url, type Session } from "./session";
import { authorizeScope, callbackUrl, exchangeCode, refreshToken, studioClient, studioOrigin, userinfo } from "./studio";

export const auth = new Hono<{ Bindings: Env }>();

// Only same-site relative paths after login.
// Same-site relative paths only; /authorize?… is the MCP consent page (src/connect.ts), reached through login.
export const safeNext = (next: string | undefined) =>
  next && (/^\/[A-Za-z0-9._~\-/]*$/.test(next) || /^\/[A-Za-z0-9._~\-/]*\?[A-Za-z0-9._~\-%&=+]*$/.test(next) || /^\/authorize\?[^\\\s]*$/.test(next)) && !next.startsWith("//") ? next : "/";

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
  const tok = await exchangeCode(c.env, { code, origin, clientId, verifier });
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

/** The signed-in session with a usable Studio access token (refreshed when it is about to expire), or null. */
export async function currentSession(c: Context<{ Bindings: Env }>): Promise<Session | null> {
  const found = await readSession(c);
  if (!found) return null;
  return freshSession(c.env, new URL(c.req.url).origin, found.id, found.session);
}

/** A session (browser or MCP grant) with a usable Studio access token, refreshing it when it is about to expire. */
export async function freshSession(env: Env, origin: string, id: string, session?: Session | null): Promise<Session | null> {
  session ??= await env.OAUTH_KV.get<Session>(`session:${id}`, "json");
  if (!session) return null;
  if (session.expiresAt - Date.now() > 60_000) return session;
  if (!session.refreshToken) return session.expiresAt > Date.now() ? session : null;
  const clientId = await env.OAUTH_KV.get(`studio-client:${origin}`);
  if (!clientId) return null;
  const tok = await refreshToken(env, { refreshToken: session.refreshToken, clientId });
  if (!tok) return null;
  const next: Session = {
    ...session,
    accessToken: tok.access_token,
    refreshToken: tok.refresh_token ?? session.refreshToken,
    expiresAt: Date.now() + (tok.expires_in ?? 3600) * 1000,
  };
  await writeSessionKv(env, id, next);
  return next;
}
