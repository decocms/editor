// What a person sees when a link opens another person's draft: the strip that stays over every tab, and the short
// messages about a place that is not there any more. The draft is read only until "Edit this draft" (store.tsx, `linked`).
import { tr } from "@/i18n/use-t.ts";
import { Button } from "@decocms/ui/components/button.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { User01 } from "@untitledui/icons";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useFocus } from "./focus";
import { useMonitorTransport } from "./monitor";
import { authorLabel, usePeople } from "./people";
import { useEditor } from "./store";

/** Opens the person's own draft in place of the link's; when edits are not saved it stays, and says so. */
function useLeave() {
  const ed = useEditor();
  return () =>
    ed.leaveLinked().catch((e: unknown) => {
      toast.error(tr("linked.notSavedYet"), { description: e instanceof Error ? e.message : String(e) });
    });
}

/** The strip while another person's draft, opened by a link, is open; nothing otherwise. */
export function LinkedDraftStrip() {
  const ed = useEditor();
  const phone = useFocus().on;
  const { linked } = ed;
  const monitor = useMonitorTransport();
  const people = usePeople(linked ? monitor : null);
  const leave = useLeave();
  const [leaving, setLeaving] = useState(false);
  // The draft of the link is gone: the person's own is open, and nothing else would say why.
  const { linkGone, draft } = ed;
  useEffect(() => {
    if (linkGone) toast.info(tr(!draft ? "linked.draftGoneNone" : ed.isMine(draft) ? "linked.draftGone" : "linked.draftGoneReader"), { duration: 10_000 });
  }, [linkGone]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!linked) return null;
  const name = authorLabel(linked.draft.createdBy, people);
  const empty = ed.indexReady && !!ed.changes && Object.keys(ed.changes).length === 0;
  const size = phone ? "default" : "xs";
  return (
    <div role="status" data-testid="linked-draft" className={cn("flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-muted px-4 py-2 text-foreground", phone ? "text-[15px] leading-[20px]" : "text-[13px]")}>
      <span className="flex min-w-0 flex-1 basis-60 items-start gap-2">
        <User01 size={16} className="mt-0.5 shrink-0" />
        <span className="min-w-0 [overflow-wrap:anywhere]">
          <strong className="font-semibold">{name ? tr("linked.inDraftOf", { name }) : tr("linked.inDraftOfSomeone")}</strong>{" "}
          {tr(linked.editing ? "linked.editing" : "linked.readingOnly")}
          {empty && ` ${tr("linked.noChanges")}`}
        </span>
      </span>
      {linked.canEdit && (
        <span className={cn("flex shrink-0 items-center gap-2", phone && "w-full [&>button]:min-h-11 [&>button]:flex-1 [&>button]:px-2")}>
          {!linked.editing && (
            <Button type="button" size={size} variant="outline" onClick={ed.editLinked}>
              {tr("linked.edit")}
            </Button>
          )}
          <Button
            type="button"
            size={size}
            disabled={leaving}
            onClick={() => {
              setLeaving(true);
              void leave().finally(() => setLeaving(false));
            }}
          >
            {tr("linked.openMine")}
          </Button>
        </span>
      )}
    </div>
  );
}

export type LostPlace = "sectionMoved" | "sectionGone" | "variantGone" | "pageNotHere" | "entryNotHere";
/** Says that a place of a link is not there. In another person's draft, a page can be in the person's own. */
export function useSayLost(): (what: LostPlace) => void {
  const { linked } = useEditor();
  const leave = useLeave();
  return (what) =>
    void toast.info(tr(`linked.${what}`), {
      duration: 10_000,
      ...((what === "pageNotHere" || what === "entryNotHere") && linked?.canEdit ? { action: { label: tr("linked.openMine"), onClick: () => void leave() } } : {}),
    });
}
