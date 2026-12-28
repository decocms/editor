// Browser sessions. The cookie holds only a random session id signed with SESSION_SECRET; the Studio tokens of that
// session live in KV under `session:<id>` (never in the cookie, never sent to the browser).
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { Env } from "./env";

const COOKIE = "sites_session";
export const MAX_AGE = 60 * 60 * 24 * 30;

export interface Session {
  email: string;
  name: string | null;
  accessToken: string;
  refreshToken: string | null;
  /** Unix ms when the access token expires (best effort; Studio may revoke earlier). */
  expiresAt: number;
  /**
   * Set on records that share one Studio login (the browser's and the MCP grants approved from it). The newest tokens of
   * that login are in KV `studio-tokens:<chain>`, so no record presents a refresh token that another one already used.
   */
  chain?: string;
}

const enc = new TextEncoder();
export const b64url = (buf: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...(buf instanceof Uint8Array ? buf : new Uint8Array(buf))))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

export async function hmac(secret: string, data: string) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
}

export const safeEqual = (a: string, b: string) => {
  if (a.length !== b.length) return false;
  let out = 0;
  for (let i = 0; i < a.length; i++) out |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return out === 0;
};

export const randomId = () => b64url(crypto.getRandomValues(new Uint8Array(32)));

type C = Context<{ Bindings: Env }>;

/** The session id from a valid signed cookie, or null. */
async function sessionId(c: C): Promise<string | null> {
  const raw = getCookie(c, COOKIE);
  if (!raw || !c.env.SESSION_SECRET) return null;
  const [id, sig] = raw.split(".");
  if (!id || !sig || !safeEqual(sig, await hmac(c.env.SESSION_SECRET, id))) return null;
  return id;
}

export async function readSession(c: C): Promise<{ id: string; session: Session } | null> {
  const id = await sessionId(c);
  if (!id) return null;
  const session = await c.env.OAUTH_KV.get<Session>(`session:${id}`, "json");
  return session ? { id, session } : null;
}

export async function writeSessionKv(env: Env, id: string, session: Session) {
  await env.OAUTH_KV.put(`session:${id}`, JSON.stringify(session), { expirationTtl: MAX_AGE });
}

export const writeSession = (c: C, id: string, session: Session) => writeSessionKv(c.env, id, session);

export async function startSession(c: C, session: Session) {
  const id = randomId();
  await writeSession(c, id, session);
  setCookie(c, COOKIE, `${id}.${await hmac(c.env.SESSION_SECRET, id)}`, {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === "https:",
    sameSite: "Lax",
    path: "/",
    maxAge: MAX_AGE,
  });
}

export async function endSession(c: C) {
  const id = await sessionId(c);
  if (id) await c.env.OAUTH_KV.delete(`session:${id}`);
  deleteCookie(c, COOKIE, { path: "/" });
}

/**
 * A state-changing request that a cookie authenticates must come from this origin's own pages: `Origin` equal to ours
 * (and `Sec-Fetch-Site: same-origin` when the browser sends it). SameSite=Lax alone lets a same-site page (another
 * decocms.com subdomain) post with the cookie.
 */
export function sameOrigin(c: C): boolean {
  const fetchSite = c.req.header("sec-fetch-site");
  if (fetchSite !== undefined && fetchSite !== "same-origin") return false;
  return c.req.header("origin") === new URL(c.req.url).origin;
}

export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
