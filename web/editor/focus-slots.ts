// Which of the focus tab bar's five items apply in a section (web/editor/focus.tsx). The items never move or disappear:
// an item that does not apply is dimmed, so the bar looks the same in every section.

/** The app is in focus mode at this width or less (a phone, or a narrow chat panel). */
export const FOCUS_MAX_WIDTH = 640;
export const FOCUS_QUERY = `(max-width: ${FOCUS_MAX_WIDTH}px)`;

/** The sections that edit a draft (they show the draft button on wide screens). */
const DRAFT_SECTIONS: ReadonlySet<string> = new Set(["editor", "content", "experiments", "calendar", "blog", "settings"]);

export interface FocusSlots {
  draft: boolean;
  page: boolean;
  device: boolean;
  action: boolean;
  review: boolean;
}

/** `hasAction`: the section registered its primary action. `canPublish`: the draft has changes and is not saving. */
export function focusSlots(section: string, s: { hasAction: boolean; canPublish: boolean }): FocusSlots {
  const draft = DRAFT_SECTIONS.has(section);
  return { draft, page: section === "editor", device: section === "editor", action: s.hasAction, review: draft && s.canPublish };
}

/** A draft's name for a 10px tab label: the first word, cut to `max` characters. */
export function shortDraftName(label: string, max = 9): string {
  const word = label.trim().split(/\s+/)[0] ?? "";
  const short = /^draft$/i.test(word) && label.trim().split(/\s+/).length > 1 ? label.trim() : word;
  return short.length > max ? `${short.slice(0, max - 1)}…` : short;
}
