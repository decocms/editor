// What the draft pill shows: one status slot (dot or spinner), the draft's name and a change
// count. Save errors and conflicts are not shown here: they go to a toast (draft-bar.tsx). Words ("Saving…") go in the tooltip and the menu header, never in the pill.

/** The status slot on the left of the pill. */
export type PillSlot = "loading" | "creating" | "dot" | "saving";

export interface PillInput {
  /** The draft is still being picked ("loading") or made ("creating"); anything else shows the draft. */
  status: "loading" | "creating" | "none" | "ready";
  label: string | null;
  count: number;
  /** A save or the preview's edit cycle is running. */
  saving: boolean;
}

export interface PillView {
  slot: PillSlot;
  tipTitle: string;
  tipDetail: string | null;
  /** The muted line at the top of the menu. */
  head: { text: string } | null;
}

const changes = (n: number) => `${n} unpublished ${n === 1 ? "change" : "changes"}`;

export function pillView(p: PillInput): PillView {
  if (p.status === "loading" || p.status === "creating" || !p.label) {
    return { slot: p.status === "creating" ? "creating" : "loading", tipTitle: p.status === "creating" ? "Creating draft…" : "Loading draft…", tipDetail: null, head: null };
  }
  if (p.saving) return { slot: "saving", tipTitle: p.label, tipDetail: "Saving…", head: { text: "Saving…" } };
  const summary = p.count > 0 ? changes(p.count) : "No changes vs. production";
  return {
    slot: "dot",
    tipTitle: p.label,
    tipDetail: `${summary} · ${p.count > 0 ? "saved" : "autosaved"}`,
    head: { text: p.count > 0 ? `${p.count} ${p.count === 1 ? "change" : "changes"} · autosaved` : "No changes · autosaved" },
  };
}
