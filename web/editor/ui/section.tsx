// The frame of every section of the editor: a header (title, one description, actions on the right) and a body that
// always decides in the same order: error, then loading (a skeleton), then empty, then the content. The empty state
// shows only after the data arrived and there is nothing in it.
import { tr } from "@/i18n/use-t.ts";
import { cn } from "@decocms/ui/lib/utils.ts";
import { ChevronLeft } from "@untitledui/icons";
import type { ReactNode, Ref } from "react";
import { useBarSays, type BarSays } from "../bar-says";
import { Empty } from "../empty";
import { usePill } from "../pill";
import { ListSkeleton } from "./list";

/** What a section has at its top on a phone, in the place of `description` and `actions`. */
export interface PhoneHeader {
  /** What the bar says: the section's main action goes there, near the thumb. */
  bar?: BarSays | null;
  /** The way back, with the name of where it goes. */
  back?: { label: string; go(): void } | null;
  /** One small control on the right of the title. */
  end?: ReactNode;
  /** Under the title, full width: a search, filters. */
  tools?: ReactNode;
  /** What just happened, in a line. */
  note?: ReactNode;
}

/** The title of a screen of a phone, large and whole: with no room for its longest word, `end` goes under it. While a
 * field has the focus the keyboard takes half the screen, and a long title keeps two lines. */
export function PhoneTitle({ title, back, end, titleRef }: { title: ReactNode; back?: PhoneHeader["back"]; end?: ReactNode; titleRef?: Ref<HTMLHeadingElement> }) {
  return (
    <div className={cn("flex min-h-14 flex-wrap items-center gap-x-1 pt-1.5", back && "-ml-3")}>
      {back && (
        <button type="button" onClick={back.go} aria-label={tr("pill.backTo", { name: back.label })} className="inline-flex size-11 shrink-0 items-center justify-center rounded-[14px] active:bg-foreground/6 focus-ring">
          <ChevronLeft size={22} />
        </button>
      )}
      <h1 ref={titleRef} tabIndex={-1} className="max-w-full flex-1 text-[26px] leading-8 font-bold tracking-[-0.02em] break-words outline-none max-[359px]:text-2xl [:root:has(input:focus,textarea:focus,[contenteditable=true]:focus)_&]:line-clamp-2">
        {title}
      </h1>
      {end}
    </div>
  );
}

/** The header of a section (Studio's route page header): 48px, title and description on the left, actions on the right.
 * `views`: the section's views (a `Segmented`), always first on the right, before the actions. On a phone: the title, then
 * the views and the tools, each in its own row; the main action is in the bar (`phone.bar`). */
export function SectionHeader({ title, description, views, actions, phone }: { title: ReactNode; description: ReactNode; views?: ReactNode; actions?: ReactNode; phone?: PhoneHeader }) {
  const small = usePill() !== null;
  useBarSays(small ? (phone?.bar ?? null) : null);
  if (small)
    return (
      <header className="flex shrink-0 flex-col px-4 pb-2.5">
        <PhoneTitle title={title} back={phone?.back} end={phone?.end} />
        <div role="status" className="text-[15px] leading-[21px] text-muted-foreground">
          {phone?.note}
        </div>
        {(views || phone?.tools) && (
          <div className="flex flex-col gap-2.5 pt-1.5">
            {views}
            {phone?.tools}
          </div>
        )}
      </header>
    );
  return (
    <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-4 py-2">
      <div className="flex min-w-0 flex-1 items-baseline gap-2">
        <h1 className="truncate text-sm font-medium text-foreground">{title}</h1>
        <span className="truncate text-xs text-muted-foreground">{description}</span>
      </div>
      {(views || actions) && (
        <div className="flex shrink-0 items-center gap-2">
          {views}
          {actions}
        </div>
      )}
    </header>
  );
}

export type SectionPhase = "error" | "loading" | "empty" | "content";

/** The one order of a section body: error → loading → empty → content. */
export function sectionPhase({ error, loading, empty }: { error?: unknown; loading?: boolean; empty?: unknown }): SectionPhase {
  if (error) return "error";
  if (loading) return "loading";
  if (empty) return "empty";
  return "content";
}

/** The scrolling body of a section. `error`: a message (shown as the error state) or a node. `empty`: the empty state
 * to show when the data is there and has nothing, else `false`. `skeleton`: the shape of what loads (a list by default). */
export function SectionBody({
  error,
  errorTitle = tr("ui.couldntLoadThis"),
  onRetry,
  loading,
  empty,
  skeleton,
  className,
  children,
}: {
  error?: ReactNode;
  errorTitle?: string;
  onRetry?(): void;
  loading?: boolean;
  empty?: ReactNode;
  skeleton?: ReactNode;
  className?: string;
  children?: ReactNode;
}) {
  const phase = sectionPhase({ error, loading, empty });
  return (
    <div data-phase={phase} className={cn("flex min-h-0 flex-1 flex-col overflow-auto", className)}>
      {phase === "error" ? (
        typeof error === "string" ? (
          <Empty kind="error" title={errorTitle} body={error} actions={onRetry ? [{ label: tr("common.retry"), primary: true, onClick: onRetry }] : []} />
        ) : (
          error
        )
      ) : phase === "loading" ? (
        (skeleton ?? <ListSkeleton />)
      ) : phase === "empty" ? (
        empty
      ) : (
        children
      )}
    </div>
  );
}
