// What the split "Review N changes | ▾" button shows (V4): the main segment opens the publish dialog; lime with the change count
// when the draft has changes; with none it shows the draft's name, neutral, and opens the drafts menu; a spinner while the draft loads or saves. The ▾ segment
// opens the drafts menu. Save errors and conflicts are not shown here: they go to a toast (draft-bar.tsx). Words ("Saving…")
// go in the tooltip and aria-label, never in the button.
import { tr, trn } from "@/i18n/use-t.ts";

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
  /** "Review N changes" with changes; the draft's name with none; "Review changes" while the draft loads. The main segment only
   * opens the publish dialog, so it does not say "publish". */
  text: string;
  /** The brand lime: the draft has changes. */
  lime: boolean;
  /** The change count, when there are changes. */
  chip: number | null;
  tipTitle: string;
  tipDetail: string | null;
  /** The main segment can open the publish dialog (changes, nothing loading or saving). */
  canPublish: boolean;
  /** The main segment shows the draft's name (no changes) and opens the drafts menu instead of the publish dialog. */
  showsDraft: boolean;
}

export function pillView(p: PillInput): PillView {
  if (p.status === "loading" || p.status === "creating" || !p.label) {
    const creating = p.status === "creating";
    return { slot: creating ? "creating" : "loading", text: tr("common.reviewChanges"), lime: false, chip: null, tipTitle: creating ? tr("draftPill.creatingDraft") : tr("draftPill.loadingDraft"), tipDetail: null, canPublish: false, showsDraft: false };
  }
  const chip = p.count > 0 ? p.count : null;
  const text = chip ? trn("draftPill.reviewChanges", chip) : p.label;
  const showsDraft = !chip;
  if (p.saving) return { slot: "saving", text, lime: !!chip, chip, tipTitle: p.label, tipDetail: tr("common.saving"), canPublish: false, showsDraft };
  return {
    slot: "none",
    text,
    lime: !!chip,
    chip,
    tipTitle: p.label,
    tipDetail: `${p.count > 0 ? trn("draftPill.unpublishedChanges", p.count) : tr("draftPill.noChangesVsProduction")} · ${p.count > 0 ? tr("draftPill.saved") : tr("draftPill.autosaved")}`,
    canPublish: !!chip,
    showsDraft,
  };
}
