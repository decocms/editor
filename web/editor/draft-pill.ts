// What the split "Publish · N | ▾" button shows (V4): the main segment opens the publish dialog; lime with the change count
// when the draft has changes, neutral and disabled when it has none; a spinner while the draft loads or saves. The ▾ segment
// opens the drafts menu. Save errors and conflicts are not shown here: they go to a toast (draft-bar.tsx). Words ("Saving…")
// go in the tooltip and aria-label, never in the button.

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
  /** "Publish", or "Publish · N" with changes. */
  text: string;
  /** The brand lime: the draft has changes. */
  lime: boolean;
  /** The change count, when there are changes. */
  chip: number | null;
  tipTitle: string;
  tipDetail: string | null;
  /** The main segment can open the publish dialog (changes, nothing loading or saving). */
  canPublish: boolean;
}

const changes = (n: number) => `${n} unpublished ${n === 1 ? "change" : "changes"}`;

export function pillView(p: PillInput): PillView {
  if (p.status === "loading" || p.status === "creating" || !p.label) {
    const creating = p.status === "creating";
    return { slot: creating ? "creating" : "loading", text: "Publish", lime: false, chip: null, tipTitle: creating ? "Creating draft…" : "Loading draft…", tipDetail: null, canPublish: false };
  }
  const chip = p.count > 0 ? p.count : null;
  const text = chip ? `Publish · ${chip}` : "Publish";
  if (p.saving) return { slot: "saving", text, lime: !!chip, chip, tipTitle: p.label, tipDetail: "Saving…", canPublish: false };
  return {
    slot: "none",
    text,
    lime: !!chip,
    chip,
    tipTitle: p.label,
    tipDetail: `${p.count > 0 ? changes(p.count) : "No changes vs. production"} · ${p.count > 0 ? "saved" : "autosaved"}`,
    canPublish: !!chip,
  };
}
