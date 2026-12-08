/** The editor panel's tri-state: hidden (preview full width), the form, or the block's JSON. */
export type PaneMode = "none" | "form" | "json";

/** The mode the panel shows, from whether it is docked and whether it shows JSON. */
export function paneModeOf(dock: boolean, json: boolean): PaneMode {
  return !dock ? "none" : json ? "json" : "form";
}

/** The dock and JSON state a picked mode sets; "none" keeps the last form/JSON choice for when the panel reopens. */
export function applyPaneMode(mode: PaneMode, json: boolean): { dock: boolean; json: boolean } {
  return mode === "none" ? { dock: false, json } : { dock: true, json: mode === "json" };
}
