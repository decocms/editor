// SHIM (deco Editor): stands in for Studio's module of the same path; see web/studio/README.md.
// Studio's file picker → deco Editor' asset picker (the site's files, with upload).
import { AssetPicker } from "../../../editor/assets";

export const LAST_CONFIG_KEY = "sites:file-picker:last-config";

export function FilePickerDialog({
  open,
  onOpenChange,
  mode = "any",
  value,
  onSelect,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode?: "image" | "any";
  /** The field's URL now, to see and edit in the dialog. */
  value: string;
  onSelect: (url: string) => void;
  lockedConfigId?: string | null;
}) {
  return <AssetPicker open={open} onOpenChange={onOpenChange} onPick={onSelect} imagesOnly={mode === "image"} value={value} />;
}
