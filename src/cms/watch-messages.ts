// What the watch channel says (src/cms/watch.ts), shared with the editor's UI (web/editor/watch.ts).
import type { Handoff, Outcome } from "../handoff";
import type { KeyClaim } from "./draft-keys";

/** The subprotocol both sides speak; the ticket is offered beside it, after `WATCH_TICKET_PREFIX`. */
export const WATCH_PROTOCOL = "deco-editor.watch.v1";
export const WATCH_TICKET_PREFIX = "ticket.";
/** The object closes a socket whose app token ended with this code, instead of the next message: ask for a new ticket. */
export const WATCH_RENEW = 4401;

/** `by` is a Studio user id, from the verified token of the call; `at` is in unix seconds. */
export type Change =
  /** Someone saved blocks of a draft: their new versions (null: deleted, discarded or not known). `blocks` null: many. */
  | { t: "saved"; draft: string; blocks: Record<string, string | null> | null; by: string; at: number }
  /** The live site changed: a publish of `draft`, or a rollback (null). */
  | { t: "released"; draft: string | null; by: string; at: number }
  /** Someone pushed the draft's own schema (`push_schema` with `draft`). Only that draft's form changes. */
  | { t: "schema"; draft: string; by: string; at: number }
  /** Someone set the draft's own preview address (`update_draft` with `previewServerUrl`; null: the site's again). */
  | { t: "preview"; draft: string; previewServerUrl: string | null; by: string; at: number };

/** Where a tab is: its draft, the block it has open (a page) and the section in it (position and label). */
export interface Place {
  draft: string | null;
  page: string | null;
  section: { i: number; name: string } | null;
}

/** An open tab, as the others see it. `user` and `writes` come from the verified token, the place from the tab. */
export interface Presence extends Place {
  /** The tab's socket. */
  id: string;
  user: string;
  /** May change the site's drafts (else the person only looks). */
  writes: boolean;
  /** Seconds since the person last did something there. */
  idle: number;
}

/**
 * A change (or a read) that an agent sent to this person's open editor (`edit_open_draft`, src/cms/relay.ts). Only a tab
 * of the same person that said it takes them (`relay` in `here`) gets one; with a draft key, only the socket that
 * bound it. The tab answers with `relayed` and the same `id`.
 */
export type RelayMessage = { t: "relay"; id: string; handoff: Handoff };

/**
 * The object bound this socket's draft key (`key` in its `here`): the server's MAC of its hash for this site, which the
 * tab appends to the key it gives the chat (`dk_<random>.<mac>`, src/cms/draft-keys.ts). Only to that socket.
 */
export type KeyMessage = { t: "key"; hash: string; mac: string };

/** `hello` is first: who this socket is, as the token says, and the other tabs. */
export type WatchMessage = { t: "hello"; you: string; here: Presence[] } | Change | ({ t: "here" } & Presence) | { t: "gone"; id: string } | RelayMessage | KeyMessage;

/**
 * What a tab may say: where it is (`draft` null: no draft open), and (`relay`) that it applies the changes an agent sends
 * (RelayMessage); `key`: the hash of the draft key it made for the chat, for this draft (src/cms/draft-keys.ts).
 */
export type TabMessage = { t: "here"; idle: number; relay?: boolean; key?: KeyClaim } & Place;
/** A tab's answer to a RelayMessage: the outcome of applying it with its own session. */
export type RelayReply = { t: "relayed"; id: string; outcome: Outcome };
/** A tab's message is at most this long (characters). */
export const MAX_TAB_MESSAGE = 2_048;
/** A tab's `relayed` answer is at most this long (characters): a read carries block bodies. */
export const MAX_RELAY_REPLY = 512 * 1024;
