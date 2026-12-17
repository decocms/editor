// What the watch channel says (src/cms/watch.ts), shared with the editor's UI (web/editor/watch.ts).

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
  | { t: "released"; draft: string | null; by: string; at: number };

/** `hello` is first: who this socket is, as the token says. */
export type WatchMessage = { t: "hello"; you: string } | Change;
