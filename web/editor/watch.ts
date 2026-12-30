// The editor's end of the site's watch channel (src/cms/watch.ts): one WebSocket per open tab that says when a block
// changed elsewhere. It only brings news. Without it (no channel here, no network, a page with no origin of its own)
// the editor works as it did before, and says nothing about it.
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

/** `origin`: this app's own (the Worker serves both pages). A srcdoc page has none ("null"): no channel. */
export function watchOf(origin: string, org: string, site: string, ticket: () => Promise<{ ticket: string }>, Socket: typeof WebSocket = WebSocket): Watch | null {
  if (!/^https?:\/\//.test(origin)) return null;
  const url = `${origin.replace(/^http/, "ws")}/api/${encodeURIComponent(org)}/${encodeURIComponent(site)}/watch`;
  return (handlers) => {
    let ended = false;
    let ws: WebSocket | null = null;
    let connecting = false;
    let tries = 0;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let ping: ReturnType<typeof setInterval> | null = null;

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
      handlers.onLost?.();
    };

    const connect = async () => {
      // A tab in the background connects when the person comes back to it, and compares then.
      if (ended || ws || connecting || document.hidden) return;
      connecting = true;
      let t: string;
      try {
        t = (await ticket()).ticket;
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
      let answered = true;
      socket.onmessage = (e) => {
        if (socket !== ws) return;
        answered = true;
        if (typeof e.data !== "string" || e.data === "pong") return;
        const m = JSON.parse(e.data) as WatchMessage;
        if (m.t === "hello") {
          tries = 0;
          handlers.onOpen(m.you);
          handlers.onHere?.({ t: "all", here: m.here ?? [] });
        } else if (m.t === "saved" || m.t === "released" || m.t === "schema" || m.t === "preview") handlers.onChange(m);
        else if (m.t === "here") handlers.onHere?.({ t: "here", tab: m });
        else if (m.t === "gone") handlers.onHere?.(m);
        else if (m.t === "relay") handlers.onRelay?.(m);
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
      drop();
      open?.close();
    };
    return { close, say: (m) => ws?.readyState === 1 && ws.send(JSON.stringify(m)), reply: (text) => ws?.readyState === 1 && ws.send(text) };
  };
}
