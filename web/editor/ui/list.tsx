// The list of the editor: edge to edge, 1px dividers, no card. A row is the design system's ListRow (`divided`):
// title and a status pill, a meta line under them, and values and actions at the end.
import { tr } from "@/i18n/use-t.ts";
import { ListRow } from "@decocms/ui/components/list-row.tsx";
import { Skeleton } from "@decocms/ui/components/skeleton.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import type { ReactNode } from "react";

export function List({ className, children, label }: { className?: string; children: ReactNode; label?: string }) {
  return (
    <ul aria-label={label} className={cn("flex flex-col divide-y divide-border", className)}>
      {children}
    </ul>
  );
}

const ROW = "min-h-14 border-b-0 px-4";

/** One item of a List. Give `onClick` to make the whole row a button (the end slot then sits outside it). */
export function Row({
  title,
  pill,
  meta,
  end,
  lead,
  thumb,
  onClick,
  disabled,
  className,
}: {
  title: ReactNode;
  pill?: ReactNode;
  meta?: ReactNode;
  end?: ReactNode;
  lead?: ReactNode;
  /** A 40px square picture before the title (a post's image), instead of the round lead. */
  thumb?: ReactNode;
  onClick?(): void;
  disabled?: boolean;
  className?: string;
}) {
  const rowClass = cn(ROW, thumb && "[&>span:first-child]:size-10 [&>span:first-child]:rounded-md");
  if (thumb) lead = thumb;
  const head = (
    <span className="flex min-w-0 items-center gap-2">
      <span className="truncate">{title}</span>
      {pill}
    </span>
  );
  if (onClick)
    return (
      <li className={cn("flex items-center hover:bg-accent/50", className)}>
        <ListRow variant="divided" asChild lead={lead} title={head} meta={meta} className={cn(rowClass, "flex-1 hover:bg-transparent disabled:opacity-60")}>
          <button type="button" onClick={onClick} disabled={disabled} />
        </ListRow>
        {end && <div className="flex shrink-0 items-center gap-2.5 pr-4">{end}</div>}
      </li>
    );
  return (
    <li className={cn("hover:bg-accent/50", className)}>
      <ListRow variant="divided" lead={lead} title={head} meta={meta} className={rowClass} trailing={end && <div className="flex shrink-0 items-center gap-2.5">{end}</div>} />
    </li>
  );
}

/** Rows in the shape of `Row`: optional lead or thumb, title and meta bars, a pill at the end. */
export function ListSkeleton({ rows = 4, lead = false, thumb = false }: { rows?: number; lead?: boolean; thumb?: boolean }) {
  return (
    <ul aria-busy="true" aria-label={tr("ui.loading")} className="flex flex-col divide-y divide-border">
      {Array.from({ length: rows }, (_, i) => (
        <li key={i} className="flex min-h-14 items-center gap-3 px-4 py-2.5">
          {lead && <Skeleton className="size-7 shrink-0 rounded-full" />}
          {thumb && <Skeleton className="size-10 shrink-0 rounded-md" />}
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <Skeleton className="h-3.5" style={{ width: `${40 + ((i * 17) % 30)}%` }} />
            <Skeleton className="h-3 w-32" />
          </div>
          <Skeleton className="h-5 w-14 shrink-0 rounded-full" />
        </li>
      ))}
    </ul>
  );
}
