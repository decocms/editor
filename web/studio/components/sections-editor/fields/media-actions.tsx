import { useState } from "react";
import { Check, Copy01, Trash01, Upload01 } from "@untitledui/icons";
import { toast } from "sonner";
import { IconButton } from "@decocms/ui/components/icon-button.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { useT } from "@/i18n/use-t.ts";
import { copyText } from "@/lib/copy-text";
import { MediaTransformControls } from "./media-transform-controls";

/** A solid pill, so it reads over any image. */
const ACTION =
  "bg-background shadow-edge-raised hover:bg-accent dark:ring-1 dark:ring-white/20";

/**
 * Hidden only where there is a pointer that hovers: shown while the preview
 * (`group/media`) is hovered, has keyboard focus or has its options open.
 * A touch screen always shows them.
 */
const REVEAL =
  "[@media(hover:hover)]:opacity-0 group-hover/media:opacity-100 group-has-focus-visible/media:opacity-100 group-has-aria-expanded/media:opacity-100";

/**
 * The actions of a filled media field, over its preview: replace, copy the
 * URL, transform options (media the CDN transforms) and remove. The parent has
 * the classes `group/media relative`.
 */
export function MediaActions({
  value,
  onChange,
  onReplace,
  replaceLabel,
  removeLabel,
  transform,
  className,
}: {
  value: string;
  onChange: (next: string) => void;
  onReplace: () => void;
  replaceLabel: string;
  removeLabel: string;
  /** Which CDN options the media has; none for a plain file. */
  transform?: "image" | "video";
  className?: string;
}) {
  const t = useT();
  const [copied, setCopied] = useState(false);

  async function copyUrl() {
    if (!(await copyText(value))) {
      toast.error(t("sectionsEditor.mediaActions.copyFailed"));
      return;
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <div className={cn("absolute right-2 z-10 flex gap-1", className)}>
      <IconButton
        type="button"
        label={replaceLabel}
        tooltipSide="bottom"
        className={cn(ACTION, REVEAL)}
        onClick={onReplace}
      >
        <Upload01 size={14} />
      </IconButton>
      <IconButton
        type="button"
        label={t(
          copied
            ? "sectionsEditor.mediaActions.copied"
            : "sectionsEditor.mediaActions.copyUrl",
        )}
        tooltipSide="bottom"
        size={copied ? "sm" : "icon-sm"}
        className={cn(ACTION, copied ? "text-xs" : REVEAL)}
        onClick={() => void copyUrl()}
      >
        {copied ? (
          <>
            <Check size={14} className="text-success" />
            <span role="status">{t("sectionsEditor.mediaActions.copied")}</span>
          </>
        ) : (
          <Copy01 size={14} />
        )}
      </IconButton>
      {transform && (
        <MediaTransformControls
          value={value}
          onChange={onChange}
          showMuted={transform === "video"}
          className={cn(ACTION, REVEAL)}
        />
      )}
      <IconButton
        type="button"
        label={removeLabel}
        tooltipSide="bottom"
        className={cn(ACTION, REVEAL, "hover:text-destructive")}
        onClick={() => onChange("")}
      >
        <Trash01 size={14} />
      </IconButton>
    </div>
  );
}
