// SHIM (deco Editor): stands in for Studio's module of the same path; see web/studio/README.md.
// Studio shows the redesigned blocks editor on every v8 site; deco Editor only edits v8 sites.
export function useNewBlocksEditorState(): boolean | undefined {
  return true;
}
export function useNewBlocksEditor(): boolean {
  return true;
}
