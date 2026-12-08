// What the "Publish ▾" button shows (V4, GitHub style): one button that always opens the draft menu. Lime with the change
// count when the draft has changes, neutral when it has none; a spinner while the draft loads or saves. Save errors and
// conflicts are not shown here: they go to a toast (draft-bar.tsx). Words ("Saving…") go in the tooltip and the menu, never in the button.

/** The status slot on the left of the button. */
export type PillSlot = "loading" | "creating" | "saving" | "none";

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
  /** "Draft" while the draft loads, "Publish" otherwise. */
  text: string;
  /** The brand lime: the draft has changes. */
  lime: boolean;
  /** The count chip, when there are changes. */
  chip: number | null;
  tipTitle: string;
  tipDetail: string | null;
  /** Review & publish in the menu can open (changes, nothing loading or saving). */
  canPublish: boolean;
  /** The muted line under Review & publish when it cannot open. */
  publishNote: string | null;
}

const changes = (n: number) => `${n} unpublished ${n === 1 ? "change" : "changes"}`;

export function pillView(p: PillInput): PillView {
  if (p.status === "loading" || p.status === "creating" || !p.label) {
    const creating = p.status === "creating";
    return { slot: creating ? "creating" : "loading", text: "Draft", lime: false, chip: null, tipTitle: creating ? "Creating draft…" : "Loading draft…", tipDetail: null, canPublish: false, publishNote: "Loading…" };
  }
  const chip = p.count > 0 ? p.count : null;
  if (p.saving) return { slot: "saving", text: "Publish", lime: !!chip, chip, tipTitle: p.label, tipDetail: "Saving…", canPublish: false, publishNote: "Saving…" };
  return {
    slot: "none",
    text: "Publish",
    lime: !!chip,
    chip,
    tipTitle: p.label,
    tipDetail: `${p.count > 0 ? changes(p.count) : "No changes vs. production"} · ${p.count > 0 ? "saved" : "autosaved"}`,
    canPublish: !!chip,
    publishNote: chip ? null : "No changes to publish",
  };
}
