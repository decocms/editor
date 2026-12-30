// What a person sees when a link opens another person's draft: the strip that stays over every tab, and the short
// messages about a place that is not there any more. The draft is read only until "Edit this draft" (store.tsx, `linked`).
import { tr } from "@/i18n/use-t.ts";
import { Button } from "@decocms/ui/components/button.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { User01 } from "@untitledui/icons";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useFocus } from "./focus";
import { useMonitorTransport } from "./monitor";
import { authorLabel, usePeople } from "./people";
import type { DraftRow } from "./cms";
import { Empty } from "./empty";
import { NotSavedError, useEditor } from "./store";
import { STRIP_HEIGHT } from "./toaster";

/** Opens the person's own draft in place of the link's; when it cannot, the open one stays, and a message says why. */
function useLeave() {
  const ed = useEditor();
  return () =>
    ed.leaveLinked().catch((e: unknown) => {
      toast.error(tr(e instanceof NotSavedError ? "linked.notSavedYet" : "linked.mineNotOpened"), { description: e instanceof Error ? e.message : String(e) });
    });
}

/** The name of who made a draft. `late`: a second went by without it, so the sentence goes on with no name. */
function useMaker(draft: DraftRow | null | undefined): { name: string | null; late: boolean } {
  const monitor = useMonitorTransport();
  const people = usePeople(draft ? monitor : null);
  const [late, setLate] = useState(false);
  const by = draft?.createdBy ?? null;
  useEffect(() => {
    if (by === null) return;
    setLate(false);
    const t = setTimeout(() => setLate(true), NAME_MS);
    return () => clearTimeout(t);
  }, [by]);
  return { name: draft ? authorLabel(draft.createdBy, people) : null, late };
}
const NAME_MS = 1_000;

/** Back to the draft that the person left with "Open in my draft"; null when there is none. */
function useWayBack(): { label: string; onClick(): void } | null {
  const { leftFrom, backToLinked } = useEditor();
  const { name } = useMaker(leftFrom);
  if (!leftFrom) return null;
  return {
    label: name ? tr("linked.backTo", { name }) : tr("linked.backToSomeone"),
    onClick: () => void backToLinked().catch((e: unknown) => toast.error(tr(e instanceof NotSavedError ? "linked.notSavedYet" : "linked.notOpened"), { description: e instanceof Error ? e.message : String(e) })),
  };
}

/** In place of the preview: the page of the link is not in the open draft. */
export function PageNotHere() {
  const back = useWayBack();
  return <Empty kind="none" title={tr("linked.pageNotHere")} actions={back ? [back] : []} className="min-h-0 flex-1" />;
}

/** In dark, the usual edge is lost on the strip. */
const EDGE = "dark:[--shadow-edge:0_0_0_var(--border-hairline)_rgb(255_255_255/0.24)]";

/** The strip while another person's draft, opened by a link, is open; nothing otherwise. `show`: the screen that is
 * open works on the draft. */
export function LinkedDraftStrip({ show = true }: { show?: boolean }) {
  const ed = useEditor();
  const phone = useFocus().on;
  const { linked } = ed;
  const { name, late } = useMaker(linked?.draft);
  const leave = useLeave();
  const [leaving, setLeaving] = useState(false);
  // The draft of the link is gone: the person's own is open, and nothing else would say why.
  const { linkGone, draft } = ed;
  useEffect(() => {
    if (linkGone) toast.info(tr(!draft ? "linked.draftGoneNone" : ed.isMine(draft) ? "linked.draftGone" : "linked.draftGoneReader"), { duration: 10_000 });
  }, [linkGone]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = !!linked && show;
  // The messages of a phone come from the top: under the strip, not over its buttons.
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = strip.current;
    if (!shown || !el || typeof ResizeObserver === "undefined") return;
    const root = document.documentElement.style;
    const watch = new ResizeObserver(() => root.setProperty(STRIP_HEIGHT, `${el.offsetHeight}px`));
    watch.observe(el);
    return () => {
      watch.disconnect();
      root.removeProperty(STRIP_HEIGHT);
    };
  }, [shown]);
  if (!linked || !show) return null;
  const empty = ed.indexReady && !!ed.changes && Object.keys(ed.changes).length === 0;
  const size = phone ? "default" : "xs";
  return (
    <div ref={strip} role="status" data-testid="linked-draft" className={cn("flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-muted px-4 py-2 text-foreground", phone ? "text-[15px] leading-[20px]" : "text-[13px]")}>
      <span className="flex min-w-0 flex-1 basis-60 items-start gap-2">
        <User01 size={16} className="mt-0.5 shrink-0" />
        <span className={cn("min-w-0 [overflow-wrap:anywhere]", !name && !late && "invisible")}>
          <strong className="font-semibold">{name ? tr("linked.inDraftOf", { name }) : tr("linked.inDraftOfSomeone")}</strong>{" "}
          {linked.editing ? (name ? tr("linked.editing", { name }) : tr("linked.editingSomeone")) : tr("linked.readingOnly")}
          {empty && ` ${tr("linked.noChanges")}`}
        </span>
      </span>
      {linked.canEdit && (
        <span className={cn("flex shrink-0 items-center gap-2", phone && "w-full [&>button]:min-h-11 [&>button]:flex-1 [&>button]:px-2")}>
          {!linked.editing && (
            <Button type="button" size={size} variant="outline" className={EDGE} onClick={ed.editLinked}>
              {tr("linked.edit")}
            </Button>
          )}
          <Button
            type="button"
            size={size}
            variant="outline" className={EDGE}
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

export type LostPlace = "sectionMoved" | "sectionChanged" | "sectionGone" | "variantGone" | "pageNotHere" | "entryNotHere";
/** Says that a place of a link is not there. In another person's draft, a page can be in the person's own, and back. */
export function useSayLost(): (what: LostPlace) => void {
  const { linked } = useEditor();
  const leave = useLeave();
  const back = useWayBack();
  const other = linked?.canEdit ? { label: tr("linked.openMine"), onClick: () => void leave() } : back;
  return (what) =>
    void toast.info(tr(`linked.${what}`), {
      duration: 10_000,
      ...((what === "pageNotHere" || what === "entryNotHere") && other ? { action: other } : {}),
    });
}
