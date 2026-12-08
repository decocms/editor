// What the draft pill shows: one status slot (dot, spinner, error, conflict), the draft's name and a change
// count. Words ("Saving…", "Not saved") go in the tooltip and the menu header, never in the pill.

/** The status slot on the left of the pill. */
export type PillSlot = "loading" | "creating" | "dot" | "saving" | "error" | "conflict";

export interface PillInput {
  /** The draft is still being picked ("loading") or made ("creating"); anything else shows the draft. */
  status: "loading" | "creating" | "none" | "ready";
  label: string | null;
  count: number;
  /** A save or the preview's edit cycle is running. */
  saving: boolean;
  error: { message: string; conflict: boolean } | null;
}

export interface PillView {
  slot: PillSlot;
  tipTitle: string;
  tipDetail: string | null;
  /** The line at the top of the menu, and its action. */
  head: { text: string; tone: "muted" | "error" | "warn"; action: "retry" | "reload" | null } | null;
}

const changes = (n: number) => `${n} unpublished ${n === 1 ? "change" : "changes"}`;

export function pillView(p: PillInput): PillView {
  if (p.status === "loading" || p.status === "creating" || !p.label) {
    return { slot: p.status === "creating" ? "creating" : "loading", tipTitle: p.status === "creating" ? "Creating draft…" : "Loading draft…", tipDetail: null, head: null };
  }
  if (p.error?.conflict) return { slot: "conflict", tipTitle: "Conflict", tipDetail: p.error.message, head: { text: p.error.message, tone: "warn", action: "reload" } };
  if (p.error) return { slot: "error", tipTitle: "Not saved", tipDetail: p.error.message, head: { text: p.error.message, tone: "error", action: "retry" } };
  if (p.saving) return { slot: "saving", tipTitle: p.label, tipDetail: "Saving…", head: { text: "Saving…", tone: "muted", action: null } };
  const summary = p.count > 0 ? changes(p.count) : "No changes vs. production";
  return {
    slot: "dot",
    tipTitle: p.label,
    tipDetail: `${summary} · ${p.count > 0 ? "saved" : "autosaved"}`,
    head: { text: p.count > 0 ? `${p.count} ${p.count === 1 ? "change" : "changes"} · autosaved` : "No changes · autosaved", tone: "muted", action: null },
  };
}
