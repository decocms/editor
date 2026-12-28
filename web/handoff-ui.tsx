// The two ends of a chat's content change in the MCP app (web/handoff.ts): the card that Studio shows for an
// `edit_open_draft` call, and the open editor that applies it.
import { tr } from "@/i18n/use-t.ts";
import { Spinner } from "@decocms/ui/components/spinner.tsx";
import { AlertTriangle, Check } from "@untitledui/icons";
import { useEffect, useRef, useState } from "react";
import type { Handoff } from "../src/handoff";
import { applyHandoff, deliver, listenForHandoffs, localLedger, openBus, type HandoffEditor, type Outcome } from "./handoff";
import { versionNow } from "./editor/stale";
import { useEditor, type EditorState } from "./editor/store";

/** The card's text for an outcome. */
export function outcomeText(h: Pick<Handoff, "draft">, o: Outcome): string {
  if (o.status === "saved") return tr("handoff.saved", { draft: h.draft });
  if (o.status === "conflict") return tr("handoff.conflict");
  const detail = o.detail ?? "";
  switch (o.reason) {
    case "no-editor":
      return tr("handoff.noEditor");
    case "other-site":
      return tr("handoff.otherSite");
    case "no-draft":
      return tr("handoff.noDraft");
    case "other-draft":
      return tr("handoff.otherDraft", { open: o.openDraft ?? "", draft: h.draft });
    case "read-only":
      return tr("handoff.readOnly");
    case "expired":
      return tr("handoff.expired");
    case "unsaved-edits":
      return tr("handoff.unsavedEdits", { block: detail });
    case "invalid":
      return tr("handoff.invalid", { detail });
    default:
      return tr("handoff.error", { detail });
  }
}

/** The card of an `edit_open_draft` call in the chat: hands the change to the open editor once and shows the outcome. */
export function HandoffCard({ handoff }: { handoff: Handoff }) {
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  useEffect(() => {
    let live = true;
    void deliver(handoff, { bus: openBus(), ledger: localLedger }).then((o) => live && setOutcome(o));
    return () => {
      live = false;
    };
  }, [handoff.id]); // oxlint-disable-line react-hooks/exhaustive-deps -- one delivery per change
  const ok = outcome?.status === "saved";
  return (
    <div className="flex flex-col gap-1.5 bg-background p-3 text-sm text-foreground">
      <p className="text-xs text-muted-foreground">{tr("handoff.title")}</p>
      <p className="font-medium">{handoff.summary}</p>
      <p className="flex items-start gap-1.5 text-muted-foreground" role="status">
        {!outcome ? <Spinner className="mt-0.5 size-3.5 shrink-0" /> : ok ? <Check size={14} className="mt-0.5 shrink-0 text-success" /> : <AlertTriangle size={14} className="mt-0.5 shrink-0 text-warning" />}
        <span>{outcome ? outcomeText(handoff, outcome) : tr("handoff.sending")}</span>
      </p>
    </div>
  );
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
