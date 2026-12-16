// The frame of every section of the editor: a header (title, one description, actions on the right) and a body that
// always decides in the same order: error, then loading (a skeleton), then empty, then the content. The empty state
// shows only after the data arrived and there is nothing in it.
import { tr } from "@/i18n/use-t.ts";
import { cn } from "@decocms/ui/lib/utils.ts";
import type { ReactNode } from "react";
import { Empty } from "../empty";
import { ListSkeleton } from "./list";

/** The header of a section (Studio's route page header): 48px, title and description on the left, actions on the right.
 * `views`: the section's views (a `Segmented`), always first on the right, before the actions. */
export function SectionHeader({ title, description, views, actions }: { title: ReactNode; description: ReactNode; views?: ReactNode; actions?: ReactNode }) {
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
