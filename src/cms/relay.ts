// `edit_open_draft` and `read_open_draft` through the site's watch channel (./watch.ts). An agent hands a change to the
// deco Editor that the SAME person has open on this site. The site's object sends it over that editor's socket; the
// editor applies it with its own session (the person's app token, through its store: the same save, version guard and
// conflict dialog as a form edit) and answers; the tool answers that outcome. This file writes no draft and reads none:
// no credential reaches the CMS from here.
//
// Who "the same person" is comes only from a proof (never from the tool's arguments), in this order:
// 1. an app token (inside Studio, a call that has one) or an OAuth grant (a client outside Studio): verified as every
//    CMS call is (`appAccess`), with editor:draft.write for a change and editor:site.read for a read. Any tab of that
//    person on that draft that takes changes may get it;
// 2. else a draft key (`draftKey`, ./draft-keys.ts): the person's own open editor made it, sent only its hash over its
//    watch socket, got the server's MAC back and put the signed key in the chat's App Context. The Worker checks the MAC
//    first (`signedDraftKey`); then the site's object finds the socket that bound that hash (on the draft and the org of
//    the call, within the key's life) and sends the change only there;
// 3. else nothing goes through the channel (`no-identity`): the chat's card may still hand the change over.
// Studio's generic token (`x-studio-token`) is never used here: it is not a proof of anything for this Worker.
import { appAccess, PERMS, requirePerm, AppTokenError, type AppCredential } from "../app-token";
import type { Env } from "../env";
import type { Handoff, RelayResult } from "../handoff";
import { hmac, safeEqual } from "../session";
import { draftKeyHash, SIGNED_DRAFT_KEY, type KeyClaim } from "./draft-keys";
import { ownsSite } from "./direct";
import type { EditorContext } from "./site-object";

/** Set only by the Worker on the request that relays a change (`POST /<site>/relay`); a client never sets it. */
export const RELAY_HEADER = "x-editor-relay";
/** The draft key of a relay that has no verified person (`POST /<site>/relay`, set only by the Worker). */
export const DRAFT_KEY_HEADER = "x-editor-draft-key";
/** Changes a person may send in a minute, per site, and at once. */
export const RELAYS_PER_MINUTE = 30;
export const RELAYS_AT_ONCE = 3;
/**
 * Wrong draft keys that a site's object logs in a minute (all callers together). Each one is answered `key-refused` (the
 * card road), never 429: the object checks a key before it counts, and a valid key is never refused because of wrong
 * ones. The Worker refuses a key that it did not sign before it reaches the object (`signedDraftKey`).
 */
export const BAD_KEYS_PER_MINUTE = 60;

/** Who sends the change, proven; the site's object takes it as its context. */
export type RelayCaller = Pick<EditorContext, "userId" | "owner" | "projectId">;

/** The site has a watch channel here (an owned site, and the bindings). Without it no editor can be reached. */
export const relayAvailable = (env: Pick<Env, "CMS_EDITOR_SITES" | "CMS_SITE" | "DELIVERY">, site: string) => !!(env.CMS_SITE && env.DELIVERY && ownsSite(env, site));

/** A draft key as the tool takes it (signed: `dk_<random>.<mac>`); anything else is no key. */
export const draftKeyArg = (v: unknown): string | null => (typeof v === "string" && SIGNED_DRAFT_KEY.test(v) ? v : null);

/** The server's MAC of a key's hash for a site: the object sends it to the tab that bound the hash (./draft-keys.ts). */
export const keyMac = (env: Pick<Env, "SESSION_SECRET">, site: string, hash: string) => hmac(env.SESSION_SECRET, `draft-key.v1.${site}.${hash}`);

/**
 * The key of a signed draft key, when this Worker signed it for this site; else null. Checked before any call to the
 * site's object: a forged or other site's key never reaches, wakes or creates one.
 */
export async function signedDraftKey(env: Pick<Env, "SESSION_SECRET">, site: string, signed: string): Promise<string | null> {
  const m = SIGNED_DRAFT_KEY.exec(signed);
  if (!m || !env.SESSION_SECRET) return null;
  return safeEqual(await keyMac(env, site, await draftKeyHash(m[1]!)), m[2]!) ? m[1]! : null;
}

/** The verified person of a CMS credential. `write`: a change (editor:draft.write), else a read (editor:site.read). */
export async function relayCaller(env: Env, cred: AppCredential, org: string, site: string, write: boolean, f: typeof fetch = fetch): Promise<RelayCaller> {
  const { claims, grant } = await appAccess(env, cred, org, site, { fetch: f });
  requirePerm(grant, write ? PERMS.draft : PERMS.read);
  return { userId: claims.sub, owner: claims.org, projectId: grant.projectId };
}

/**
 * Sends the change to the person's open editor through the site's object and waits for its outcome. `by`: the verified
 * person, or the draft key that the object checks.
 *
 * The object's own refusals (an answer with a code, before it sends anything: a bad change, another org, too many)
 * throw AppTokenError. Any other failure (no answer, a 5xx, an answer that cannot be read) can come after the object
 * sent the change to a tab, so the result is "delivered, not known" (`lost`): the tool says so, and the chat's card
 * does not hand the change over again (an editor in another browser does not share the ledger).
 */
export async function relayToEditor(env: Env, site: string, by: { who: RelayCaller } | { key: string }, h: Handoff): Promise<RelayResult> {
  if (!relayAvailable(env, site)) return { delivered: false, reason: "no-editor" };
  const proof: Record<string, string> =
    "who" in by ? { "x-editor-ctx": encodeURIComponent(JSON.stringify({ ...by.who, via: "editor", seed: null, settingsWriter: false } satisfies EditorContext)) } : { [DRAFT_KEY_HEADER]: by.key };
  const ns = env.CMS_SITE!;
  const lost = (why: string): RelayResult => {
    console.warn(JSON.stringify({ event: "mcp.relay_lost", why }));
    return { delivered: true, outcome: null, lost: true };
  };
  let res: Response;
  try {
    res = await ns.get(ns.idFromName(site), { locationHint: "enam" }).fetch(`https://cms-site/${encodeURIComponent(site)}/relay`, {
      method: "POST",
      headers: { "content-type": "application/json", [RELAY_HEADER]: "1", ...proof },
      body: JSON.stringify(h),
    });
  } catch (e) {
    return lost(e instanceof Error ? e.message : String(e));
  }
  const body = (await res.json().catch(() => null)) as (RelayResult & { error?: string; code?: string }) | null;
  if (res.ok && body && typeof body.delivered === "boolean") return body;
  const known = ([400, 403, 404, 409, 429] as const).find((s) => s === res.status);
  if (!known || typeof body?.code !== "string") return lost(`HTTP ${res.status}`);
  throw new AppTokenError(known === 400 ? 422 : known, body.code, body.error ?? "The site's live channel refused the change.", known === 429 ? 60 : undefined);
}

/** What the object keeps of a socket that matters here (its `Watcher`). */
export interface RelayTab {
  user: string;
  until: number;
  writes: boolean;
  relay?: boolean;
  /** The draft key that this socket bound (./draft-keys.ts). */
  key?: KeyClaim;
  place?: { draft: string | null };
  active?: number;
}

/**
 * The tab that takes the change: a tab of `user` that takes changes, whose token is still valid, in the draft the change
 * names (and may write, for a change); the one its person used last. With `keyHash` (a draft key's), only a socket that
 * bound that key. Else why none can.
 */
export function pickTab<T>(tabs: Array<{ tab: RelayTab; socket: T }>, user: string, h: Pick<Handoff, "draft" | "read">, nowS: number, keyHash?: string): { socket: T } | Extract<RelayResult, { delivered: false }> {
  const mine = tabs.filter((t) => t.tab.user === user && t.tab.relay === true && t.tab.until > nowS && (keyHash === undefined || t.tab.key?.hash === keyHash));
  const last = (list: typeof mine) => list.reduce<(typeof mine)[number] | undefined>((b, t) => (!b || (t.tab.active ?? 0) > (b.tab.active ?? 0) ? t : b), undefined);
  if (!mine.length) return { delivered: false, reason: "no-editor" };
  const inDraft = mine.filter((t) => t.tab.place?.draft === h.draft);
  if (!inDraft.length) {
    const open = last(mine)!.tab.place?.draft ?? null;
    return open ? { delivered: false, reason: "other-draft", openDraft: open } : { delivered: false, reason: "no-draft" };
  }
  const able = h.read ? inDraft : inDraft.filter((t) => t.tab.writes);
  if (!able.length) return { delivered: false, reason: "read-only" };
  return { socket: last(able)!.socket };
}
