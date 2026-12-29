// Which controls of focus mode apply in a section (web/editor/focus.tsx). The top bar has the section and
// the draft: a draft that does not apply is not there, so the site's name takes its place. The tab bar has Page, the
// section's action, Publish and the preview's device: those never move or disappear, and one that does not apply is dimmed.

/** The app is in focus mode at this width or less (a phone, or a narrow chat panel). */
export const FOCUS_MAX_WIDTH = 640;
export const FOCUS_QUERY = `(max-width: ${FOCUS_MAX_WIDTH}px)`;
/** The standalone app has no nav rail below Tailwind's `md`: a top bar with the menu and the switcher takes its place. */
export const NO_RAIL_QUERY = "(max-width: 767.98px)";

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
