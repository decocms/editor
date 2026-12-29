// When the editor is in focus mode (web/editor/focus.tsx), and which screens its menu shows first.

/** The app is in focus mode at this width or less (a phone, or a narrow chat panel). */
export const FOCUS_MAX_WIDTH = 640;
export const FOCUS_QUERY = `(max-width: ${FOCUS_MAX_WIDTH}px)`;
/** The standalone app has no nav rail below Tailwind's `md`: a top bar with the menu and the switcher takes its place. */
export const NO_RAIL_QUERY = "(max-width: 767.98px)";

/** The sections that edit a draft (they show the draft button on wide screens). */
export const DRAFT_SECTIONS: ReadonlySet<string> = new Set(["editor", "content", "experiments", "calendar", "blog", "settings"]);

/** The screens in the foot of the menu, in this order; the others are in "More". */
export const MENU_SECTIONS: readonly string[] = ["editor", "content", "releases", "monitoring"];
