import { useState } from "react";
import { toast } from "sonner";
import { useAssetUpload } from "../../../../editor/assets";
import { useFileDrop } from "../../../../editor/ui/file-drop";

/**
 * The picker dialog of a media field, and the drop that opens it. Dropped
 * files upload in the dialog, which is modal: no other field can change until
 * it closes.
 */
export function useMediaPicker({
  imagesOnly,
  accepts,
  wrongType,
}: {
  imagesOnly?: boolean;
  /** The dropped files the field takes; all of them when absent. */
  accepts?: (file: File) => boolean;
  /** The message when no dropped file is taken. */
  wrongType?: string;
}) {
  const [open, setOpen] = useState(false);
  const [zone, setZone] = useState<HTMLElement | null>(null);
  const upload = useAssetUpload(imagesOnly);
  const isDragging = useFileDrop(zone, {
    onFiles: (list) => {
      const dropped = Array.from(list);
      const files = accepts ? dropped.filter(accepts) : dropped;
      if (files.length === 0) {
        if (wrongType) toast.error(wrongType);
        return;
      }
      setOpen(true);
      upload.send(files);
    },
  });

  return {
    browse: () => setOpen(true),
    isDragging,
    pickerProps: { open, onOpenChange: setOpen, upload },
    dropProps: { ref: setZone },
  };
}
