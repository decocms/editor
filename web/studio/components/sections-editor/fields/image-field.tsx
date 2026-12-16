import { useState } from "react";
import { Image01 } from "@untitledui/icons";
import { cn } from "@decocms/ui/lib/utils.ts";
import { useT } from "@/i18n/use-t.ts";
import { FilePickerDialog } from "@/components/file-picker/file-picker-dialog";
import { extractUrl } from "./extract-url";
import { FieldLabel } from "./field-label";
import type { FieldProps } from "./field-props";
import { MediaActions } from "./media-actions";
import { mediaName } from "./media-filename";
import { safeImageSrc } from "./safe-image-url";
import { UploadingOverlay } from "./uploading-overlay";
import { useImageUpload } from "./use-image-upload";
import { useServeAssetSrc, useServeAssetUpload } from "@/cms/use-asset-upload";

/** How many times a thumbnail served by the site's dev app is retried. */
const SERVED_SRC_RETRIES = 3;

export function ImageField({
  schema,
  value,
  onChange,
  path,
  label,
  sandbox,
  compact,
}: FieldProps) {
  const t = useT();
  const strValue = extractUrl(value);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [imageLoaded, setImageLoaded] = useState(false);
  const [imageErrored, setImageErrored] = useState(false);
  const [dimensions, setDimensions] = useState("");
  // An author types this value, so it is untrusted until it has been
  // through `safeImageSrc`; an unsafe scheme reduces to "".
  // On a connected `deco serve` (v8), `/assets/*` loads from the site's dev
  // app; everywhere else this is `strValue` unchanged.
  const servedSrc = useServeAssetSrc(sandbox, strValue);
  // A file just uploaded to `deco serve` can 404 for a moment, until the dev
  // app's file watcher sees it: a dev-app thumbnail is retried a few times
  // before it shows as unavailable.
  const [loadRetry, setLoadRetry] = useState(0);
  const src = safeImageSrc(
    loadRetry > 0
      ? `${servedSrc}${servedSrc.includes("?") ? "&" : "?"}retry=${loadRetry}`
      : servedSrc,
  );
  const unsafe = !!strValue && !src;
  const { name: fileName, ext } = mediaName(strValue);

  /**
   * Reset the load/error tracking when the underlying URL changes. Used
   * by every code path that swaps the value — picker, drop, options, trash.
   * Without this, a single failed load would conditionally unmount the
   * <img> permanently and the field would be stuck on "Preview
   * unavailable" forever (also why the <img> below has key={strValue}
   * — belt-and-suspenders).
   */
  function setValue(next: string) {
    setImageLoaded(false);
    setImageErrored(false);
    setDimensions("");
    setLoadRetry(0);
    onChange(next);
  }

  const serveUpload = useServeAssetUpload(sandbox);
  const browse = () => setPickerOpen(true);

  const { isDragging, isPending, lockedConfigId, dropProps } =
    useImageUpload({
      siteSlug: sandbox?.siteSlug,
      virtualMcpId: sandbox?.virtualMcpId,
      onUploaded: setValue,
      onNeedsPicker: () => setPickerOpen(true),
      serveUpload,
    });

  return (
    // grid-cols-[minmax(0,1fr)] forces every child to be at most 100% of
    // the grid, no matter what intrinsic-content sizing tries to do —
    // the only reliable way to bulletproof a deeply-nested form field
    // against a misbehaving min-w-0 chain.
    <div className="grid w-full min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
      {/* An empty label means the surrounding surface already names the field. */}
      <div className={cn("min-w-0", !label && "hidden")}>
        <FieldLabel
          htmlFor={path}
          label={label}
          description={schema.description}
          labelClassName="text-muted-foreground"
          virtualMcpId={sandbox?.virtualMcpId}
        />
      </div>

      <div
        {...dropProps}
        className={cn(
          "group/media relative w-full overflow-hidden rounded-[var(--studio-surface-radius,var(--radius-xl))] border shadow-edge border-border/60 bg-muted/30 transition",
          isDragging && "border-primary ring-2 ring-primary/30",
          isPending && "pointer-events-none",
        )}
      >
        {strValue ? (
          <>
            <button
              id={path}
              type="button"
              onClick={browse}
              aria-label={t("sectionsEditor.imageField.replaceImage")}
              className={cn(
                "relative block w-full cursor-pointer bg-[image:linear-gradient(45deg,rgba(0,0,0,0.04)_25%,transparent_25%,transparent_75%,rgba(0,0,0,0.04)_75%),linear-gradient(45deg,rgba(0,0,0,0.04)_25%,transparent_25%,transparent_75%,rgba(0,0,0,0.04)_75%)] bg-[position:0_0,8px_8px] [background-size:16px_16px]",
                compact ? "h-28" : "h-40",
              )}
            >
              {!imageErrored && !unsafe && (
                <img
                  // Remount whenever the URL changes so onLoad/onError
                  // wire up fresh for the new src — without this the
                  // load/error tracking can stick to the prior value.
                  key={strValue}
                  src={src}
                  alt={label}
                  className={cn(
                    "h-full w-full object-contain transition-opacity",
                    !imageLoaded && "opacity-0",
                  )}
                  onLoad={(e) => {
                    const { naturalWidth, naturalHeight } = e.currentTarget;
                    setImageLoaded(true);
                    if (naturalWidth > 0)
                      setDimensions(`${naturalWidth} × ${naturalHeight}`);
                  }}
                  onError={() => {
                    if (
                      servedSrc !== strValue &&
                      loadRetry < SERVED_SRC_RETRIES
                    ) {
                      setTimeout(() => setLoadRetry((n) => n + 1), 600);
                    } else {
                      setImageErrored(true);
                    }
                  }}
                />
              )}
              {(imageErrored || unsafe) && (
                <div className="flex h-full w-full flex-col items-center justify-center gap-1 text-muted-foreground">
                  <Image01 size={20} />
                  <p className="text-xs">
                    {t("sectionsEditor.imageField.previewUnavailable")}
                  </p>
                </div>
              )}
              {!imageLoaded && !imageErrored && !unsafe && (
                <div className="absolute inset-0 animate-pulse bg-muted/60" />
              )}
            </button>
            {!isPending && (
              <MediaActions
                value={strValue}
                onChange={setValue}
                onReplace={browse}
                replaceLabel={t("sectionsEditor.imageField.replaceImage")}
                removeLabel={t("sectionsEditor.imageField.removeImage")}
                transform="image"
                className="top-2"
              />
            )}
            {!compact && (
              <div className="flex items-center gap-2 border-t border-border/60 bg-background/50 px-3 py-2">
                <span className="min-w-0 flex-1 truncate text-xs font-medium">
                  {fileName || label}
                </span>
                {dimensions && (
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {dimensions}
                  </span>
                )}
                {ext && (
                  <span className="shrink-0 rounded-[var(--studio-control-radius,var(--radius))] bg-muted px-1.5 py-0.5 text-2xs font-medium uppercase text-muted-foreground">
                    {ext}
                  </span>
                )}
              </div>
            )}
          </>
        ) : (
          <button
            id={path}
            type="button"
            onClick={browse}
            className={cn(
              "flex w-full flex-col items-center justify-center gap-2 text-sm text-muted-foreground hover:bg-accent hover:text-foreground",
              compact ? "h-28" : "h-40",
            )}
          >
            <Image01 size={20} />
            <span className="text-sm font-medium">
              {isPending
                ? t("sectionsEditor.imageField.uploading")
                : t("sectionsEditor.imageField.dropImageOrClickToBrowse")}
            </span>
            {!compact && (
              <span className="text-xs text-muted-foreground">
                {t("sectionsEditor.imageField.supportedFormatsAndSize")}
              </span>
            )}
          </button>
        )}

        {strValue && isPending && <UploadingOverlay />}
        {isDragging && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-primary/10 backdrop-blur-[1px]">
            <span className="rounded-md bg-background px-3 py-1.5 text-xs font-medium shadow-soft">
              {t("sectionsEditor.imageField.dropToUpload")}
            </span>
          </div>
        )}
      </div>

      <FilePickerDialog
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        mode="image"
        value={strValue}
        onSelect={setValue}
        lockedConfigId={lockedConfigId}
      />
    </div>
  );
}
