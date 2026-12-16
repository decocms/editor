import { useState } from "react";
import { toast } from "sonner";
import { useAssetUpload } from "../../../../editor/assets";

/**
 * The picker dialog of a media field, and the drop that opens it. A dropped
 * file uploads in the dialog, which is modal: no other field can change until
 * the upload ends.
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
  const [isDragging, setIsDragging] = useState(false);
  const upload = useAssetUpload(imagesOnly);

  return {
    browse: () => setOpen(true),
    isDragging,
    pickerProps: { open, onOpenChange: setOpen, upload },
    dropProps: {
      onDragOver: (e: React.DragEvent) => {
        e.preventDefault();
        if (e.dataTransfer.types.includes("Files")) setIsDragging(true);
      },
      onDragLeave: (e: React.DragEvent) => {
        // Only clear when leaving the wrapper, not when dragging over a child.
        if (e.currentTarget === e.target) setIsDragging(false);
      },
      onDrop: (e: React.DragEvent) => {
        e.preventDefault();
        // Keep the drop off the chat composer's window-level listener.
        e.stopPropagation();
        setIsDragging(false);
        const dropped = Array.from(e.dataTransfer.files);
        const files = accepts ? dropped.filter(accepts) : dropped;
        if (files.length === 0) {
          if (wrongType) toast.error(wrongType);
          return;
        }
        setOpen(true);
        upload.mutate(files);
      },
    },
  };
}
