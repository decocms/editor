// Draft keys: how a chat with no deco Editor token (a deco Studio chat run) proves that it may hand a change to the
// person's own open editor (`edit_open_draft`, `read_open_draft`, ./relay.ts).
//
// The open editor (the MCP app) makes a random key in the browser and puts it in its App Context, which Studio adds to
// the chat's prompt. It sends ONLY the key's SHA-256 over its watch socket (./watch.ts), which the person's app token
// opened already: `key` in its `here` message, with the draft it has open. The site's object keeps the hash with that
// socket (its attachment, no table): the key stands for that person, that org, that site, that draft and that tab's
// socket, and for nothing else. No CMS route takes the key, and nothing makes or renews a key over HTTP.
//
// The key ends with its binding: when the tab sends another key (a rotation, another draft) or none (turned off, no
// draft, no changes taken), when its sockets close, and at the latest KEY_LIFE_S after the tab made it. The tab makes a
// new key every KEY_ROTATE_S. A tab that reconnects sends its current key again on the new socket, with the same
// `since`, so a reconnect neither ends the key nor makes it live longer.
//
// The key that the chat gets is signed (`dk_<random>.<mac>`): when the object binds a hash to a socket, it answers the
// tab with an HMAC over the site and the hash (SESSION_SECRET, ./relay.ts `keyMac`), and the tab appends it. The Worker
// checks the MAC before it calls the site's object, so a key that it did not sign for this site never reaches, wakes
// or creates any object. The tab makes the random part; only the server can sign it, and only over a bound socket.
//
// This file runs in the Worker and in the browser: Web Crypto only.

/** How long a key may stand for its tab at most, from when the tab made it (seconds). */
export const KEY_LIFE_S = 600;
/** The tab makes a new key after this long (seconds), so a key in a chat's prompt or log is soon worth nothing. */
export const KEY_ROTATE_S = 480;
/** A tab's clock may be ahead of the object's by this much (seconds). */
const CLOCK_SKEW_S = 60;

/** `dk_` and 32 random bytes (256 bits), base64url. */
export const DRAFT_KEY = /^dk_[A-Za-z0-9_-]{43}$/;
/** A signed key, as the chat passes it: the key and the server's MAC (43 characters: an HMAC-SHA-256, base64url). */
export const SIGNED_DRAFT_KEY = /^(dk_[A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})$/;
/** A MAC as the object sends it to the tab. */
export const KEY_MAC = /^[A-Za-z0-9_-]{43}$/;
/** A key's SHA-256, lower-case hex: what the tab sends and the object keeps. */
export const KEY_HASH = /^[0-9a-f]{64}$/;

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export const newDraftKey = () => `dk_${b64url(crypto.getRandomValues(new Uint8Array(32)))}`;

/** The SHA-256 of a key, as the tab sends it and the object compares it. */
export async function draftKeyHash(key: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** A key as a socket says it (`here.key`): its hash, and when the tab made it (unix seconds). */
export interface KeyClaim {
  hash: string;
  since: number;
}

/** A tab's claim as the object reads it, or null (the tab then has no key on this socket). */
export function keyClaim(v: unknown): KeyClaim | null {
  if (!v || typeof v !== "object") return null;
  const { hash, since } = v as Record<string, unknown>;
  if (typeof hash !== "string" || !KEY_HASH.test(hash) || typeof since !== "number" || !Number.isInteger(since)) return null;
  return { hash, since };
}

/**
 * The key a socket stands for from now on, or null. `earlier`: when another open socket of the same person bound the
 * same hash, its `since` (a reconnect keeps the oldest). A key older than KEY_LIFE_S is not bound: the tab must make
 * a new one. A `since` ahead of this clock counts as now.
 */
export function bindKey(claim: KeyClaim, nowS: number, earlier?: number): KeyClaim | null {
  if (claim.since > nowS + CLOCK_SKEW_S) return null;
  const since = Math.min(claim.since, nowS, earlier ?? Infinity);
  return keyAlive({ hash: claim.hash, since }, nowS) ? { hash: claim.hash, since } : null;
}

/** The key still stands for its tab (KEY_LIFE_S from when the tab made it). */
export const keyAlive = (k: KeyClaim, nowS: number) => k.since + KEY_LIFE_S > nowS;
