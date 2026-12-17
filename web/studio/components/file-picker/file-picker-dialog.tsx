// SHIM (deco Editor): stands in for Studio's module of the same path; see web/studio/README.md.
// Studio's file picker → deco Editor' asset picker (the site's files, with upload).
import { AssetPicker, type AssetUpload } from "../../../editor/assets";

export function FilePickerDialog({
  open,
  onOpenChange,
  mode = "any",
  value,
  onSelect,
  upload,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode?: "image" | "any";
  /** The field's URL now, to see and edit in the dialog. */
  value: string;
  onSelect: (url: string) => void;
  /** The upload the dialog runs, started in it or by a drop on the field. */
  upload: AssetUpload;
}) {
  return <AssetPicker open={open} onOpenChange={onOpenChange} onPick={onSelect} only={mode === "image" ? "image" : undefined} value={value} upload={upload} />;
}
