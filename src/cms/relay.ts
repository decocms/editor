// `edit_open_draft` and `read_open_draft` through the site's watch channel (./watch.ts). An agent (a chat's tool call,
// or a terminal in Studio's sandbox) hands a change to the deco Editor that the SAME person has open on this site. The
// site's object sends it over that editor's socket; the editor applies it with its own session (the person's app
// token, through its store: the same save, version guard and conflict dialog as a form edit) and answers; the tool
// answers that outcome. This file writes no draft and reads none: no credential reaches the CMS from here.
//
// Who "the same person" is comes only from a verified identity (never from the tool's arguments):
// - an app token (inside Studio, a call that has one) or an OAuth grant (a client outside Studio): verified as every
//   CMS call is (`appAccess`), with editor:draft.write for a change and editor:site.read for a read;
// - Studio's generic token (`x-studio-token`, the only one a chat run gets): Studio signs it with a secret this Worker
//   does not have (HS256), so this Worker sends it to Studio, which verifies it (signature, expiry, archived org), and
//   lists the org's projects as that person. The call goes on only when Studio accepted it and the site is one of
//   them; then the user id and org in the token are Studio's, not the caller's. Kept for at most 60 s per token.
//   Studio mints one such token for EVERY MCP connection it calls, each naming that connection (`metadata.connectionId`,
//   Studio's apps/api/src/mcp-clients/outbound/headers.ts `_buildRequestHeaders`); any MCP server of the org receives
//   one. So a token counts here only when it names the editor's own connection, `editor_<organizationId>` (Studio's
//   packages/shared/src/sdk/lib/constants.ts `getEditorConnectionId`): a token replayed from another connection is refused.
// The object then sends the change only to a socket of that user id (its ticket came from that person's app token) on
// this site, in the draft the change names, that may write (a change), and that said it takes changes.
import { AppTokenError, appAccess, PERMS, requirePerm, sha256hex, type AppCredential } from "../app-token";
import type { Env } from "../env";
import type { Handoff, RelayResult } from "../handoff";
import { projects, StudioError, type StudioAuth } from "../studio";
import { ownsSite } from "./direct";
import type { EditorContext } from "./site-object";

/** Set only by the Worker on the request that relays a change (`POST /<site>/relay`); a client never sets it. */
export const RELAY_HEADER = "x-editor-relay";
/** Changes a person may send in a minute, per site, and at once. */
export const RELAYS_PER_MINUTE = 30;
export const RELAYS_AT_ONCE = 3;

/** Who sends the change, proven; the site's object takes it as its context. */
export type RelayCaller = Pick<EditorContext, "userId" | "owner" | "projectId">;

/** The site has a watch channel here (an owned site, and the bindings). Without it no editor can be reached. */
export const relayAvailable = (env: Pick<Env, "CMS_EDITOR_SITES" | "CMS_SITE" | "DELIVERY">, site: string) => !!(env.CMS_SITE && env.DELIVERY && ownsSite(env, site));

/** Studio's generic token, read (its signature is Studio's to check: see verifiedStudioCaller). */
function studioClaims(token: string): { sub: string | null; orgSlug: string | null; orgId: string | null; connectionId: string | null; exp: number | null } {
  try {
    const part = token.split(".")[1] ?? "";
    const json = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/")));
    const str = (v: unknown) => (typeof v === "string" && v ? v : null);
    return { sub: str(json?.sub), orgSlug: str(json?.metadata?.organizationSlug), orgId: str(json?.metadata?.organizationId), connectionId: str(json?.metadata?.connectionId), exp: typeof json?.exp === "number" ? json.exp : null };
  } catch {
    return { sub: null, orgSlug: null, orgId: null, connectionId: null, exp: null };
  }
}

const verified = new Map<string, { who: RelayCaller; until: number }>();
const VERIFIED_MS = 60_000;
/** For tests. */
export const resetRelayCallers = () => verified.clear();

const notFound = () => new AppTokenError(404, "site_not_found", "Site not found in this organization.");

/** Studio's well-known id of an org's deco Editor connection (`getEditorConnectionId`). */
export const editorConnectionId = (organizationId: string) => `editor_${organizationId}`;
/** The code of a Studio token minted for another MCP connection than the editor's: refused, never relayed. */
export const WRONG_CONNECTION = "wrong_connection";

/**
 * The person behind Studio's generic token, for this org and site, once Studio accepted the token. Throws AppTokenError
 * 401 (Studio refused it), 404 (another org, or a site that the person cannot see) or 502.
 */
export async function verifiedStudioCaller(env: Env, studioToken: string, org: string, site: string, f: typeof fetch = fetch): Promise<RelayCaller> {
  const c = studioClaims(studioToken);
  if (!c.sub || !c.orgId || c.exp === null) throw new AppTokenError(401, "unauthenticated", "deco Studio's token names no person or organization.");
  // Before Studio is asked: a token of another connection is never good here, whatever Studio says of its signature.
  if (c.connectionId !== editorConnectionId(c.orgId)) throw new AppTokenError(401, WRONG_CONNECTION, "This deco Studio token was issued for another connection, not the deco Editor's.");
  if (c.orgSlug !== org) throw notFound();
  const key = `${await sha256hex(studioToken)}:${org}:${site}`;
  const hit = verified.get(key);
  if (hit && hit.until > Date.now()) return hit.who;
  let list;
  try {
    list = await projects(env, org, { studioToken }, f);
  } catch (e) {
    if (e instanceof StudioError && (e.status === 401 || e.status === 403)) throw new AppTokenError(401, "unauthenticated", "deco Studio did not accept its token for this call.");
    if (e instanceof StudioError && e.status === 404) throw notFound();
    throw new AppTokenError(502, "studio_unavailable", "deco Studio could not confirm who is calling. Try again in a moment.");
  }
  const project = list.find((p) => p.site === site);
  // The org of the projects must be the token's (when Studio lists it): the id the site's object checks.
  if (!project || (project.organizationId && project.organizationId !== c.orgId)) throw notFound();
  const who: RelayCaller = { userId: c.sub, owner: { id: c.orgId, slug: org }, projectId: project.id };
  if (verified.size > 5_000) verified.clear();
  verified.set(key, { who, until: Math.min(Date.now() + VERIFIED_MS, c.exp * 1000) });
  return who;
}

/**
 * The verified person who calls: from the CMS credential (an app token, or an OAuth grant exchanged for one) when the
 * call has one, else from Studio's generic token. `write`: a change (editor:draft.write), else a read.
 */
export async function relayCaller(env: Env, auth: { cred: AppCredential | null; studio: StudioAuth | null }, org: string, site: string, write: boolean, f: typeof fetch = fetch): Promise<RelayCaller> {
  if (auth.cred) {
    const { claims, grant } = await appAccess(env, auth.cred, org, site, { fetch: f });
    requirePerm(grant, write ? PERMS.draft : PERMS.read);
    return { userId: claims.sub, owner: claims.org, projectId: grant.projectId };
  }
  // No permission check here: Studio's generic token carries no editor permission. This path relies on the tab: the
  // object sends a change only to a tab that may write (pickTab's `writes`, from that tab's own app token), and the tab
  // checks `canWrite` again and saves with the person's own app token, which the CMS checks as for any form edit.
  if (auth.studio && "studioToken" in auth.studio) return verifiedStudioCaller(env, auth.studio.studioToken, org, site, f);
  throw new AppTokenError(401, "unauthenticated", "This call has no credential that names a person.");
}

/**
 * Sends the change to the person's open editor through the site's object and waits for its outcome.
 *
 * The object's own refusals (an answer with a code, before it sends anything: a bad change, another org, too many)
 * throw AppTokenError. Any other failure (no answer, a 5xx, an answer that cannot be read) can come after the object
 * sent the change to a tab, so the result is "delivered, not known" (`lost`): the tool says so, and the chat's card
 * does not hand the change over again (an editor in another browser does not share the ledger).
 */
export async function relayToEditor(env: Env, site: string, who: RelayCaller, h: Handoff): Promise<RelayResult> {
  if (!relayAvailable(env, site)) return { delivered: false, reason: "no-editor" };
  const ctx: EditorContext = { ...who, via: "editor", seed: null, settingsWriter: false };
  const ns = env.CMS_SITE!;
  const lost = (why: string): RelayResult => {
    console.warn(JSON.stringify({ event: "mcp.relay_lost", why }));
    return { delivered: true, outcome: null, lost: true };
  };
  let res: Response;
  try {
    res = await ns.get(ns.idFromName(site), { locationHint: "enam" }).fetch(`https://cms-site/${encodeURIComponent(site)}/relay`, {
      method: "POST",
      headers: { "content-type": "application/json", [RELAY_HEADER]: "1", "x-editor-ctx": encodeURIComponent(JSON.stringify(ctx)) },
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
  place?: { draft: string | null };
  active?: number;
}

/**
 * The tab that takes the change: a tab of `user` that takes changes, whose token is still valid, in the draft the change
 * names (and may write, for a change); the one its person used last. Else why none can.
 *
 * Keep the `writes` filter: on the Studio-token path (relayCaller) the Worker checks no permission, so this filter (from
 * the tab's own app token) and the tab's own `canWrite` check and save are what stop a person who may only read.
 */
export function pickTab<T>(tabs: Array<{ tab: RelayTab; socket: T }>, user: string, h: Pick<Handoff, "draft" | "read">, nowS: number): { socket: T } | Extract<RelayResult, { delivered: false }> {
  const mine = tabs.filter((t) => t.tab.user === user && t.tab.relay === true && t.tab.until > nowS);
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
