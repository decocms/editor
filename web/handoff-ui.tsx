// The two ends of a chat's content change in the MCP app (web/handoff.ts): the card frame that Studio mounts for an
// `edit_open_draft` call (it shows nothing), and the open editor that applies it.
import { useEffect, useRef, useSyncExternalStore } from "react";
import { cardMayDeliver, type Handoff } from "../src/handoff";
import { applyHandoff, deliver, listenForHandoffs, localLedger, openBus, reportsOutcome, takeHandoff, type ChatKeyState, type HandoffEditor, type Outcome, type RelayDesk } from "./handoff";
import { versionNow } from "./editor/stale";
import { useEditor, type EditorState } from "./editor/store";

/**
 * The card of an `edit_open_draft` call in the chat. It shows nothing (no text, no border, no focusable element; with
 * no content the App SDK reports a height of 0 to the host). When the tool's answer says that the site's channel took
 * the change to an editor (`relay.delivered`), the card does nothing more: that editor applied it, and the tool's answer
 * told the model the outcome. Only when the channel reached no editor does the card hand the change to an open editor of
 * this page, once, and give the outcome to `report`, which tells the host's model (outcomeLine).
 */
export function HandoffCard({ handoff, report }: { handoff: Handoff; report?: (h: Handoff, o: Outcome) => void }) {
  useEffect(() => {
    if (!cardMayDeliver(handoff.relay)) return;
    let live = true;
    const known = localLedger.get(handoff.id);
    void deliver(handoff, { bus: openBus(), ledger: localLedger }).then((o) => {
      if (live && reportsOutcome(known, o)) report?.(handoff, o);
    });
    return () => {
      live = false;
    };
  }, [handoff.id]); // oxlint-disable-line react-hooks/exhaustive-deps -- one delivery per change
  return null;
}

/** Waits until `get` gives a value (the store put a read in state), at most `ms`. */
async function until<T>(get: () => T | undefined, ms: number): Promise<T | undefined> {
  const end = Date.now() + ms;
  for (;;) {
    const v = get();
    if (v !== undefined || Date.now() > end) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** The store as applyHandoff needs it; `get` gives the state of the last render. */
export function storeHandoffEditor(get: () => EditorState): HandoffEditor {
  return {
    exists: (n) => !!get().index && versionNow(get().index!, n) !== null,
    body: async (n) => {
      await get().load([n]);
      return until(() => get().blocks[n]?.body, 10_000);
    },
    editsWaiting: (n) => get().editsWaiting(n),
    put: (n, body) => get().put(n, body),
    create: (n, body) => get().create(n, body),
    version: (n) => get().savedVersion(n),
  };
}

/** The editor's side of a change, as the person: the same checks for a card's change and a relayed one. */
const editorTake = (org: string, site: string, ref: { current: EditorState }, told: { current: (h: Handoff, o: Outcome) => void }) => ({
  // A draft counts once its index is read: the change is checked against it.
  open: () => ({ org, site, draft: ref.current.index ? (ref.current.draft?.name ?? null) : null, canWrite: ref.current.canWrite }),
  ledger: localLedger,
  onOutcome: (h: Handoff, o: Outcome) => told.current(h, o),
  apply: (h: Handoff) => applyHandoff(h, storeHandoffEditor(() => ref.current)),
});

/**
 * Where this frame is for the person: drawn in the viewport (IntersectionObserver sees through the parent frames; a
 * frame scrolled away in the chat, or hidden, is not), and when they last used it (the time it opened, at first).
 * Returns the reads and the stop function.
 */
export function watchAttention(win: Window = window): { onScreen(): boolean; activeAt(): number; stop(): void } {
  let onScreen = true;
  let activeAt = Date.now();
  const used = () => void (activeAt = Date.now());
  const events = ["pointerdown", "keydown", "wheel", "focus"] as const;
  for (const e of events) win.addEventListener(e, used, { capture: true, passive: true });
  const Observer = (win as Window & { IntersectionObserver?: typeof IntersectionObserver }).IntersectionObserver;
  const io = Observer ? new Observer((entries) => void (onScreen = entries.some((e) => e.isIntersecting))) : null;
  io?.observe(win.document.documentElement);
  return {
    onScreen: () => onScreen,
    activeAt: () => activeAt,
    stop() {
      io?.disconnect();
      for (const e of events) win.removeEventListener(e, used, { capture: true });
    },
  };
}

/**
 * The open editor's end: while it is mounted, it takes the changes for this site and draft that the site's channel
 * relays from an agent (the store's `relay` desk) or that a chat's card hands over, and applies them as the person,
 * through the store (the same save, guard and conflict dialog as the form). A change id is applied once.
 */
export function useHandoffReceiver(org: string, site: string, onOutcome: (h: Handoff, o: Outcome) => void) {
  const ed = useEditor();
  const ref = useRef(ed);
  const told = useRef(onOutcome);
  useEffect(() => {
    ref.current = ed;
    told.current = onOutcome;
  });
  const desk = ed.relay;
  useEffect(() => {
    const take = editorTake(org, site, ref, told);
    return desk.serve((h) => takeHandoff(h, take));
  }, [org, site, desk]);
  useEffect(() => {
    const bus = openBus();
    if (!bus) return;
    const seen = watchAttention();
    const stop = listenForHandoffs(bus, {
      ...editorTake(org, site, ref, told),
      visible: () => document.visibilityState === "visible",
      // In one Studio page every editor frame is visible: the one on screen, then the one used last, takes the change.
      onScreen: seen.onScreen,
      activeAt: seen.activeAt,
    });
    return () => {
      stop();
      seen.stop();
    };
  }, [org, site]);
}

/**
 * Keeps this tab's draft key for `draft` (src/cms/draft-keys.ts): made now, made again every KEY_ROTATE_S, and ended by
 * the answer (the draft changes, the editor closes). Nothing goes over the network here: the store tells the key's hash
 * with the tab's place (web/editor/store.tsx), so a failure of the network cannot drop a valid key.
 */
export function keepChatKey(desk: RelayDesk, draft: string, timers: { set(f: () => void, ms: number): unknown; clear(t: unknown): void } = { set: (f, ms) => setTimeout(f, ms), clear: (t) => clearTimeout(t as ReturnType<typeof setTimeout>) }): () => void {
  let live = true;
  let timer: unknown = null;
  const run = async () => {
    timer = null;
    await desk.keyFor(draft).catch(() => {});
    if (!live) return;
    const at = desk.rotateAt;
    if (at !== null) timer = timers.set(() => void run(), Math.max(1_000, at * 1000 - Date.now()));
  };
  void run();
  return () => {
    live = false;
    if (timer !== null) timers.clear(timer);
    void desk.keyFor(null);
  };
}

/**
 * The draft key of this tab while the editor is on a draft the person may change and they did not turn it off
 * (keepChatKey). The key goes into the App Context (web/model-context.ts) and the indicator reads its state
 * (web/editor/chat-key.tsx).
 */
export function useChatKey(desk: RelayDesk, draft: string | null, canWrite: boolean): ChatKeyState {
  const state = useSyncExternalStore(desk.onChatKey, desk.chatKey, desk.chatKey);
  const off = state.kind === "off";
  useEffect(() => {
    if (!draft || !canWrite || off) return void desk.keyFor(null);
    return keepChatKey(desk, draft);
  }, [desk, draft, canWrite, off]);
  return state;
}
