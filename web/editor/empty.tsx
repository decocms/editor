import { Button } from "@decocms/ui/components/button.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { AlertCircle, Clock, CursorClick01, PlusSquare, SearchMd, Tool02 } from "@untitledui/icons";
import type { ReactNode } from "react";

/** Why a place is empty. It picks the icon; only `error` is red. */
export type EmptyKind = "pick" | "none" | "results" | "setup" | "error" | "soon";

const ICONS = { pick: CursorClick01, none: PlusSquare, results: SearchMd, setup: Tool02, error: AlertCircle, soon: Clock } as const;

export type EmptyAction = { label: string; onClick?(): void; href?: string; primary?: boolean };

/** The one empty state of the editor. `page`: the empty place fills its area (icon, title, one sentence, actions).
 * `inline`: inside a card, list or table (small icon, one line, actions as links). The title says the state in a few
 * words; the body says why or what to do; an action is the next step when there is one (a button here, a link
 * elsewhere). */
export function Empty({
  kind,
  size = "page",
  title,
  body,
  actions = [],
  className,
}: {
  kind: EmptyKind;
  size?: "page" | "inline";
  title: string;
  body?: ReactNode;
  actions?: EmptyAction[];
  className?: string;
}) {
  const I = ICONS[kind];
  const tile = cn("flex shrink-0 items-center justify-center", kind === "error" ? "bg-destructive/10 text-destructive" : "bg-muted text-muted-foreground");
  if (size === "inline")
    return (
      <div className={cn("flex flex-wrap items-center justify-center gap-x-2 gap-y-1 px-4 py-4 text-sm", className)}>
        <span className={cn(tile, "size-6 rounded-md")}>
          <I size={13} />
        </span>
        <span className="font-medium text-foreground">{title}</span>
        {body && <span className="text-muted-foreground">{body}</span>}
        {actions.map((a) => (
          <span key={a.label} className="flex items-center gap-2">
            <span className="text-muted-foreground">·</span>
            <ActionLink a={a} />
          </span>
        ))}
      </div>
    );
  return (
    <div className={cn("flex flex-1 flex-col items-center justify-center gap-2.5 px-6 py-8 text-center", className)}>
      <span className={cn(tile, "size-9 rounded-[10px]")}>
        <I size={18} />
      </span>
      <p className="text-sm font-semibold text-foreground">{title}</p>
      {body && <p className="max-w-xs text-[13px] text-muted-foreground">{body}</p>}
      {actions.length > 0 && (
        <div className="mt-1 flex gap-2">
          {actions.map((a) =>
            a.href ? (
              <Button key={a.label} size="sm" variant={a.primary ? "default" : "outline"} asChild>
                <a href={a.href} target="_blank" rel="noreferrer">
                  {a.label}
                </a>
              </Button>
            ) : (
              <Button key={a.label} size="sm" variant={a.primary ? "default" : "outline"} onClick={a.onClick}>
                {a.label}
              </Button>
            ),
          )}
        </div>
      )}
    </div>
  );
}

function ActionLink({ a }: { a: EmptyAction }) {
  const cls = "text-foreground underline-offset-2 hover:underline";
  return a.href ? (
    <a className={cls} href={a.href} target="_blank" rel="noreferrer">
      {a.label}
    </a>
  ) : (
    <button type="button" className={cls} onClick={a.onClick}>
      {a.label}
    </button>
  );
}
