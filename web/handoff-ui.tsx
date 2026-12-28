// The two ends of a chat's content change in the MCP app (web/handoff.ts): the card frame that Studio mounts for an
// `edit_open_draft` call (it shows nothing), and the open editor that applies it.
import { useEffect, useRef } from "react";
import type { Handoff } from "../src/handoff";
import { applyHandoff, deliver, listenForHandoffs, localLedger, openBus, reportsOutcome, type HandoffEditor, type Outcome } from "./handoff";
import { versionNow } from "./editor/stale";
import { useEditor, type EditorState } from "./editor/store";

/**
 * The card of an `edit_open_draft` call in the chat. It shows nothing (no text, no border, no focusable element; with
 * no content the App SDK reports a height of 0 to the host): it hands the change to the open editor once and gives the
 * outcome to `report`, which tells the host's model (outcomeLine), so the chat says it in its own words.
 */
export function HandoffCard({ handoff, report }: { handoff: Handoff; report?: (h: Handoff, o: Outcome) => void }) {
  useEffect(() => {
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
  };
}

/**
 * The open editor's end: while it is mounted, it takes the changes that a chat's card hands to this site and draft,
 * and applies them as the person, through the store (the same save, guard and conflict dialog as the form).
 */
export function useHandoffReceiver(org: string, site: string, onOutcome: (h: Handoff, o: Outcome) => void) {
  const ed = useEditor();
  const ref = useRef(ed);
  const told = useRef(onOutcome);
  useEffect(() => {
    ref.current = ed;
    told.current = onOutcome;
  });
  useEffect(() => {
    const bus = openBus();
    if (!bus) return;
    return listenForHandoffs(bus, {
      // A draft counts once its index is read: the change is checked against it.
      open: () => ({ org, site, draft: ref.current.index ? (ref.current.draft?.name ?? null) : null, canWrite: ref.current.canWrite }),
      visible: () => document.visibilityState === "visible",
      ledger: localLedger,
      onOutcome: (h, o) => told.current(h, o),
      apply: (h) => applyHandoff(h, storeHandoffEditor(() => ref.current)),
    });
  }, [org, site]);
}
