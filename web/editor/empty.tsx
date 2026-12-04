import { Button } from "@decocms/ui/components/button.tsx";
import { EmptyState } from "@decocms/ui/components/empty-state.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { AlertCircle, Clock, CursorClick01, PlusSquare, SearchMd, Tool02 } from "@untitledui/icons";
import type { ReactNode } from "react";

/** Why a place is empty. It picks the icon; only `error` is red. */
export type EmptyKind = "pick" | "none" | "results" | "setup" | "error" | "soon";

const ICONS = { pick: CursorClick01, none: PlusSquare, results: SearchMd, setup: Tool02, error: AlertCircle, soon: Clock } as const;

export type EmptyAction = { label: string; onClick?(): void; href?: string; primary?: boolean; disabled?: boolean };

/** The one empty state of the editor, on the design system's EmptyState. `page` (the default): centered in the whole
 * area under the section header (icon tile, title, one sentence, actions). `inline`: only for "nothing found" inside a
 * panel (Monitoring cards, the draft bar): small icon, one line, actions as links. The title says the state in a few
 * words; the body says why or what to do; an action is the next step when there is one. */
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
  if (size === "inline")
    return (
      <div className={cn("flex flex-wrap items-center justify-center gap-x-2 gap-y-1 px-4 py-4 text-sm", className)}>
        <span className={cn("flex size-6 shrink-0 items-center justify-center rounded-md", kind === "error" ? "bg-destructive/10 text-destructive" : "bg-muted text-muted-foreground")}>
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
    <EmptyState
      icon={<I />}
      tone={kind === "error" ? "error" : "default"}
      title={title}
      description={body}
      className={cn("min-h-[300px] flex-1 px-4", className)}
      buttonComponent={
        actions.length > 0 ? (
          <div className="flex flex-wrap justify-center gap-2">
            {actions.map((a) =>
              a.href ? (
                <Button key={a.label} size="sm" variant={a.primary ? "default" : "outline"} asChild>
                  <a href={a.href} target="_blank" rel="noreferrer">
                    {a.label}
                  </a>
                </Button>
              ) : (
                <Button key={a.label} size="sm" variant={a.primary ? "default" : "outline"} disabled={a.disabled} onClick={a.onClick}>
                  {a.label}
                </Button>
              ),
            )}
          </div>
        ) : undefined
      }
    />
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

/** The draft has no schema. With the "Blocks v8 site" switch off, Studio refuses `deco schema push`
 * (409 `not_blocks_v8_site`), so running it again does not help: say who can fix it. */
export function NoSchema({ blocksV8 }: { blocksV8: boolean }) {
  return blocksV8 ? (
    <Empty kind="setup" title="No schema yet" body="Run deco publish in the site's repository to edit its content here." />
  ) : (
    <Empty
      kind="setup"
      title="No schema yet"
      body={`The "Blocks v8 site" switch of this project is off in deco Studio, and Studio refuses deco schema push while it is off. The content is read, but the forms need a schema: an org admin turns the switch on, then the site pushes its schema.`}
    />
  );
}
