import { Spinner } from "@decocms/ui/components/spinner.tsx";
import { useT } from "@/i18n/use-t.ts";

/** Over a media field's current file while the dropped one uploads. */
export function UploadingOverlay() {
  const t = useT();
  return (
    <div
      role="status"
      className="absolute inset-0 z-10 flex items-center justify-center bg-background/60"
    >
      <span className="flex items-center gap-1.5 rounded-md bg-background px-3 py-1.5 text-xs font-medium shadow-soft">
        <Spinner size="xs" />
        {t("sectionsEditor.mediaActions.uploading")}
      </span>
    </div>
  );
}
