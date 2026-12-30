// The editor's end of the site's watch channel (src/cms/watch.ts): one WebSocket per open tab that says when a block
// changed elsewhere. It only brings news. Without it (no channel here, no network, a page with no origin of its own)
// the editor works as it did before, and says nothing about it.
//
// While the tab takes an agent's changes (`fresh()`: its RelayDesk is served, web/handoff.ts), it opens its next socket
// RENEW_BEFORE_MS before the end of the current one's ticket (`until`), and closes the old one only once the new one is
// open. So an idle editor stays reachable: the site's object sends a change only to a socket whose token is still valid.
import { WATCH_PROTOCOL, WATCH_RENEW, WATCH_TICKET_PREFIX, type Change, type Presence, type RelayMessage, type TabMessage, type WatchMessage } from "../../src/cms/watch-messages";
import { CmsError } from "./cms";

export interface WatchHandlers {
  /** The channel is open (again): what changed before this moment was not told. `you`: this person's user id. */
  onOpen(you: string): void;
  onChange(change: Change): void;
  /** The other open tabs: all of them when the channel opens, then one that moved or left. */
  onHere?(m: { t: "all"; here: Presence[] } | { t: "here"; tab: Presence } | { t: "gone"; id: string }): void;
  /** The channel closed. It can open again. */
  onLost?(): void;
  /** An agent's change for this person's open editor (src/cms/relay.ts): answer it with `Watching.reply`. */
  onRelay?(m: RelayMessage): void;
  /** The tab takes an agent's changes now: its socket must not outlive its ticket (see above). */
  fresh?(): boolean;
}
export interface Watching {
  close(): void;
  /** Says where this tab is; dropped while the channel is closed. */
  say(m: TabMessage): void;
  /** Sends the answer to a relayed change (web/handoff.ts relayReply); dropped while the channel is closed. */
  reply(text: string): void;
}
/** Opens the channel. */
export type Watch = (handlers: WatchHandlers) => Watching;

/** A message keeps an idle connection open through proxies. The object's runtime answers it: the object stays asleep. */
const PING_MS = 45_000;
const FIRST_WAIT_MS = 1_000;
const LONGEST_WAIT_MS = 60_000;
/** After this many tries in a row with no open channel: wait until the network or the tab comes back. */
const MAX_TRIES = 8;
/** A tab that takes an agent's changes opens its next socket this long before its ticket's end. */
export const RENEW_BEFORE_MS = 30_000;
/** The wait before a renewal is tried again (no newer token yet, a failed try), or checked again (`fresh()` false). */
export const RENEW_RETRY_MS = 10_000;

/** `origin`: this app's own (the Worker serves both pages). A srcdoc page has none ("null"): no channel. */
export function watchOf(
  origin: string,
  org: string,
  site: string,
  ticket: () => Promise<{ ticket: string; until?: number }>,
  Socket: typeof WebSocket = WebSocket,
): Watch | null {
  if (!/^https?:\/\//.test(origin)) return null;
  const url = `${origin.replace(/^http/, "ws")}/api/${encodeURIComponent(org)}/${encodeURIComponent(site)}/watch`;
  return (handlers) => {
    let ended = false;
    let ws: WebSocket | null = null;
    let connecting = false;
    let tries = 0;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let ping: ReturnType<typeof setInterval> | null = null;
    /** The end of the open socket's ticket (unix seconds), when the answer said it. */
    let until: number | null = null;
    let renewing: ReturnType<typeof setTimeout> | null = null;
    /** A socket that replaces the open one, until it is open. */
    let next: WebSocket | null = null;

    const later = () => {
      if (ended || retry || tries >= MAX_TRIES) return;
      const wait = Math.min(LONGEST_WAIT_MS, FIRST_WAIT_MS * 2 ** tries++);
      // Tabs that lost the connection together (a deploy) do not come back together.
      retry = setTimeout(() => {
        retry = null;
        void connect();
      }, wait / 2 + Math.random() * (wait / 2));
    };
    const drop = () => {
      if (ping) clearInterval(ping);
      ping = null;
      ws = null;
      until = null;
      if (renewing) clearTimeout(renewing);
      renewing = null;
      handlers.onLost?.();
    };
    /** One message of the open socket. */
    const hear = (data: string) => {
      const m = JSON.parse(data) as WatchMessage;
      if (m.t === "hello") {
        tries = 0;
        handlers.onOpen(m.you);
        handlers.onHere?.({ t: "all", here: m.here ?? [] });
      } else if (m.t === "saved" || m.t === "released" || m.t === "schema" || m.t === "preview") handlers.onChange(m);
      else if (m.t === "here") handlers.onHere?.({ t: "here", tab: m });
      else if (m.t === "gone") handlers.onHere?.(m);
      else if (m.t === "relay") handlers.onRelay?.(m);
    };
    const renewIn = (ms: number) => {
      if (renewing) clearTimeout(renewing);
      renewing = ended || until === null ? null : setTimeout(() => void renew(), Math.max(0, ms));
    };
    const plan = () => renewIn((until ?? 0) * 1000 - Date.now() - RENEW_BEFORE_MS);
    /** Opens the next socket before the open one's ticket ends; the old one closes once the new one said hello. */
    const renew = async () => {
      renewing = null;
      if (ended || !ws || next) return;
      if (!handlers.fresh?.()) return renewIn(RENEW_RETRY_MS);
      const was = until ?? 0;
      let t: { ticket: string; until?: number };
      try {
        t = await ticket();
      } catch {
        return renewIn(RENEW_RETRY_MS);
      }
      // The same token again (the host renews it only near its end): later.
      if (ended || !ws || typeof t.until !== "number" || t.until <= was) return renewIn(RENEW_RETRY_MS);
      let socket: WebSocket;
      try {
        socket = new Socket(url, [WATCH_PROTOCOL, `${WATCH_TICKET_PREFIX}${t.ticket}`]);
      } catch {
        return renewIn(RENEW_RETRY_MS);
      }
      next = socket;
      socket.onmessage = (e) => {
        if (socket !== next && socket !== ws) return;
        if (typeof e.data !== "string" || e.data === "pong") return;
        if (socket === next) {
          // Its hello: it takes over. The old socket closes; the new one says where this tab is (onOpen).
          const old = ws;
          next = null;
          ws = socket;
          until = t.until!;
          if (old) {
            old.onclose = null;
            old.onmessage = null;
            old.close(1000);
          }
          watchSocket(socket);
          plan();
        }
        hear(e.data);
      };
      socket.onclose = () => {
        if (socket !== next) return;
        next = null;
        renewIn(RENEW_RETRY_MS);
      };
    };
    /** Pings and the close of the open socket. */
    const watchSocket = (socket: WebSocket) => {
      let answered = true;
      const onmessage = socket.onmessage;
      socket.onmessage = (e) => {
        if (socket === ws) answered = true;
        onmessage?.call(socket, e);
      };
      socket.onclose = (e) => {
        if (socket !== ws) return;
        drop();
        // The ticket's time is over and there is something to tell: a new ticket at once, the first time.
        if (e.code === WATCH_RENEW && tries === 0) {
          tries = 1;
          void connect();
        } else later();
      };
      if (ping) clearInterval(ping);
      ping = setInterval(() => {
        if (socket.readyState !== 1) return;
        // No answer to the last one: the connection is dead (a laptop that slept), and no event says so.
        if (!answered) {
          drop();
          socket.close();
          return later();
        }
        answered = false;
        socket.send("ping");
      }, PING_MS);
    };

    const connect = async () => {
      // A tab in the background connects when the person comes back to it, and compares then.
      if (ended || ws || connecting || document.hidden) return;
      connecting = true;
      let t: string;
      let end: number | null = null;
      try {
        const got = await ticket();
        t = got.ticket;
        end = typeof got.until === "number" ? got.until : null;
      } catch (e) {
        // Refused (no channel for this site, no access): not asked again. No answer, a server error or a sign-in that
        // is renewed meanwhile: later.
        if (e instanceof CmsError && ([403, 404, 409].includes(e.status) || e.code === "storage_unconfigured")) ended = true;
        else later();
        return;
      } finally {
        connecting = false;
      }
      if (ended) return;
      let socket: WebSocket;
      try {
        socket = new Socket(url, [WATCH_PROTOCOL, `${WATCH_TICKET_PREFIX}${t}`]);
      } catch {
        return later();
      }
      ws = socket;
      until = end;
      socket.onmessage = (e) => {
        if (socket !== ws) return;
        if (typeof e.data !== "string" || e.data === "pong") return;
        hear(e.data);
      };
      watchSocket(socket);
      plan();
    };

    const back = () => {
      if (document.hidden || ws) return;
      if (retry) clearTimeout(retry);
      retry = null;
      tries = 0;
      void connect();
    };
    document.addEventListener("visibilitychange", back);
    addEventListener("online", back);
    void connect();
    const close = () => {
      ended = true;
      document.removeEventListener("visibilitychange", back);
      removeEventListener("online", back);
      if (retry) clearTimeout(retry);
      const open = ws;
      const opening = next;
      next = null;
      drop();
      open?.close();
      opening?.close();
    };
    return { close, say: (m) => ws?.readyState === 1 && ws.send(JSON.stringify(m)), reply: (text) => ws?.readyState === 1 && ws.send(text) };
  };
}
