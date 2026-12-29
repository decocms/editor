// Where the phone's pill is and where it goes next (web/editor/pill.tsx draws it, web/editor/focus.tsx fills it).
// Pure: no React, no DOM.

/** The panels the pill grows into. Panels that open over another one (a new page, a section to add, an image) are not
 * here: the part of the editor that asks for them holds them open (`PillOver`). */
export type Panel = "menu" | "more" | "drafts" | "account" | "sites" | "pages" | "edit" | "review" | "result";

export interface PillNav {
  panel: Panel | null;
  /** The page takes taps as "pick this section". Off, the page works as the live site. */
  editing: boolean;
  /** Pulled down to a chip. */
  mini: boolean;
}

export type PillEvent =
  | { type: "open"; panel: Panel }
  /** The panel's own way back: the panel above it, or no panel. */
  | { type: "back" }
  /** No panel. Editing stays on: only `done` ends it. */
  | { type: "close" }
  | { type: "edit" }
  | { type: "done" }
  | { type: "shrink" }
  | { type: "grow" }
  /** Another screen of the editor, or another site. */
  | { type: "screen" };

export const PILL_START: PillNav = { panel: null, editing: false, mini: false };

const PARENT: Record<Panel, Panel | null> = {
  menu: null,
  more: "menu",
  drafts: "menu",
  account: "menu",
  sites: "menu",
  review: "menu",
  result: null,
  pages: null,
  edit: null,
};
export const parentOf = (p: Panel | null): Panel | null => (p ? PARENT[p] : null);

/** The panel and the ones above it, the open one first. They stay mounted under it, so a way back is where it was. */
export function trailOf(p: Panel | null): Panel[] {
  const out: Panel[] = [];
  for (let at = p; at; at = PARENT[at]) out.push(at);
  return out;
}

/** The button of the bar that a panel grows out of: it takes the focus back when the panel closes. */
export type RestButton = "left" | "middle" | "right";
export function openerOf(p: Panel): RestButton {
  const root = trailOf(p).at(-1)!;
  return root === "pages" ? "middle" : "left";
}

/** The page stays lit and answers taps under this panel: another section can be tapped while a form is open. */
export const keepsPage = (p: Panel | null): boolean => p === "edit";

/** `locked`: a publish is running, and the pill shows it: only its result opens a panel. */
export function nextNav(s: PillNav, e: PillEvent, locked = false): PillNav {
  if (locked && !(e.type === "open" && (e.panel === "result" || e.panel === "review"))) return s;
  switch (e.type) {
    case "open":
      return { panel: e.panel, editing: s.editing || e.panel === "edit", mini: false };
    case "back":
      return { ...s, panel: parentOf(s.panel) };
    case "close":
      return { ...s, panel: null };
    case "edit":
      return { panel: null, editing: true, mini: false };
    case "done":
      return { panel: null, editing: false, mini: false };
    case "shrink":
      // While editing, the bar says how to edit and how to leave: it does not shrink.
      return s.panel || s.editing ? s : { ...s, mini: true };
    case "grow":
      return { ...s, mini: false };
    case "screen":
      return { ...PILL_START, mini: s.mini };
  }
}
