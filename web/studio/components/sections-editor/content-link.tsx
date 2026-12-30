import { createContext, useContext } from "react";
import { Link01 } from "@untitledui/icons";
import { toast } from "sonner";
import { useT } from "@/i18n/use-t.ts";
import { copyText } from "@/lib/copy-text";

/** Copies a content link and says so. */
export function useCopyContentLink(): (url: string) => void {
  const t = useT();
  return (url) => {
    void copyText(url).then((copied) =>
      copied
        ? toast.success(t("sectionsEditor.contentLink.copied"))
        : toast.error(t("sectionsEditor.contentLink.copyFailed")),
    );
  };
}

/** The open form's field link builder: field path in, shareable URL out. */
const FieldLinkContext = createContext<((path: string) => string) | null>(null);

export const FieldLinkProvider = FieldLinkContext.Provider;

/**
 * The gutter button beside a form field that copies a link to it. Shown on
 * hover of its own field (not of a field nested inside it) or on keyboard
 * focus; not there on a touch screen, which cannot show it (a finger would hit
 * a button that nobody sees); renders nothing where the form has no link builder.
 */
export function CopyFieldLinkButton({ path }: { path: string }) {
  const t = useT();
  const fieldLink = useContext(FieldLinkContext);
  const copy = useCopyContentLink();
  if (!fieldLink) return null;
  // A native title, not a Tooltip: one of these sits beside every field.
  const label = t("sectionsEditor.contentLink.copyFieldLink");
  return (
    <button
      type="button"
      data-field-link=""
      aria-label={label}
      title={label}
      onClick={() => copy(fieldLink(path))}
      className="absolute -left-5 top-1 flex size-5 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity [@media(hover:none)]:hidden hover:bg-accent hover:text-foreground focus-visible:opacity-100"
    >
      <Link01 size={12} />
    </button>
  );
}
