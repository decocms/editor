import { tr } from "@/i18n/use-t.ts";
import { Button } from "@decocms/ui/components/button.tsx";
import { useCopy } from "@decocms/ui/hooks/use-copy.ts";
import { EmptyState } from "@decocms/ui/components/empty-state.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { AlertCircle, Clock, CursorClick01, PlusSquare, SearchMd, Tool02 } from "@untitledui/icons";
import { createContext, useContext, type ReactNode } from "react";
import { usePill } from "./pill";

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
  // A finger needs 44 px.
  const touch = usePill() !== null && "h-11 px-4 text-base";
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
                <Button key={a.label} size="sm" variant={a.primary ? "default" : "outline"} className={cn(touch)} asChild>
                  <a href={a.href} target="_blank" rel="noreferrer">
                    {a.label}
                  </a>
                </Button>
              ) : (
                <Button key={a.label} size="sm" variant={a.primary ? "default" : "outline"} className={cn(touch)} disabled={a.disabled} onClick={a.onClick}>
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
  const cls = cn("text-foreground underline-offset-2 hover:underline", usePill() !== null && "inline-flex min-h-11 items-center underline");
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

/** Where to read about publishing a site's schema and content. */
export const SCHEMA_DOCS_URL = "https://docs.decocms.com/storefront/blocks/hosted-publishing";

/** The CLI reference of deco Blocks v8. */
export const CLI_DOCS_URL = "https://docs.decocms.com/storefront/blocks/cli";

/** The site that empty states name in their prompts, and how to open a link (inside Studio, through the host). Set by
 * SiteEditor (../editor.tsx); without it the prompt says "this site" and links open in a new tab. */
export type PromptSite = { org?: string; site?: string; openLink?(url: string): void };
const PromptSiteCtx = createContext<PromptSite>({});
export const PromptSiteProvider = ({ value, children }: { value: PromptSite; children: ReactNode }) => <PromptSiteCtx.Provider value={value}>{children}</PromptSiteCtx.Provider>;

/** Opens an address outside the editor: through the host inside Studio, else in a new tab. */
export const useOpenLink = () => useContext(PromptSiteCtx).openLink ?? ((url: string) => void window.open(url, "_blank", "noopener,noreferrer"));

/** How a prompt names the site: `the site "x" (org "y")`, or "this site". */
export const siteName = (org?: string, site?: string) => (site ? `the site "${site}"${org ? ` (org "${org}")` : ""}` : "this site");

/** A short prompt for a coding agent (Claude Code, Cursor...): do `task`, reading the docs first. `task` is a sentence
 * that ends without a period; `{site}` in it becomes the site's name. At most a few lines. */
export function agentPrompt({ task, docs, org, site, read = "Read these docs first and follow them:" }: { task: string; docs: string[]; org?: string; site?: string; read?: string }): string {
  return [
    `${task.replace("{site}", siteName(org, site))}.`,
    read,
    ...docs.map((u) => `- ${u}`),
    `If something is unclear or needs me (e.g. a Studio admin setting), stop and point me to the relevant docs section.`,
  ].join("\n");
}

/** A short prompt for a coding agent run in the site's repository: read the docs, set up deco Blocks v8 and push the
 * schema. Names the site when known. */
export function schemaPrompt(org?: string, site?: string): string {
  return agentPrompt({
    task: "Set up the deco Blocks v8 framework in this repository and publish the schema for {site} with `deco schema push`",
    read: "Read these docs first and follow them (install, DECO_SITE, login, generating and pushing the schema):",
    docs: [`${SCHEMA_DOCS_URL}#publishing-the-schema`, CLI_DOCS_URL],
    org,
    site,
  });
}

/** An empty state that means a part of the product isn't set up (or sends no data yet): it always offers "Read the
 * docs" (the first of `docs`) and "Copy prompt", a short prompt for a coding agent that links every page of `docs`.
 * `task` is the prompt's first sentence (see agentPrompt); `actions` come before the two. Use it for every such state
 * (see AGENTS.md). */
export function EmptyWithPrompt({
  title,
  body,
  docs,
  task,
  actions = [],
  kind = "setup",
  size,
  className,
}: {
  title: string;
  body?: ReactNode;
  docs: string[];
  task: string;
  actions?: EmptyAction[];
  kind?: EmptyKind;
  size?: "page" | "inline";
  className?: string;
}) {
  const { org, site, openLink } = useContext(PromptSiteCtx);
  const { handleCopy, copied } = useCopy();
  const url = docs[0]!;
  return (
    <Empty
      kind={kind}
      size={size}
      title={title}
      body={body}
      className={className}
      actions={[
        ...actions,
        { label: tr("empty.readTheDocs"), primary: actions.length === 0, ...(openLink ? { onClick: () => openLink(url) } : { href: url }) },
        { label: copied ? tr("common.copied") : tr("empty.copyPrompt"), onClick: () => void handleCopy(agentPrompt({ task, docs, org, site })).catch(() => {}) },
      ]}
    />
  );
}

/** The site has no published schema: nothing in the CMS can be edited (or previewed) until one is published from the
 * site's repository. Shown centered in place of a whole section (see SCHEMA_SECTIONS in ../editor.tsx). */
export function NoSchema() {
  return (
    <EmptyWithPrompt
      title={tr("empty.thisSiteHasNoSchemaYet")}
      body={
        <>
          {tr("empty.theEditorNeedsTheSitesSchema")} <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs text-foreground">deco schema push</code> {tr("empty.inTheSitesRepositoryThenReload")}
        </>
      }
      docs={[`${SCHEMA_DOCS_URL}#publishing-the-schema`, CLI_DOCS_URL]}
      task="Set up the deco Blocks v8 framework in this repository and publish the schema for {site} with `deco schema push`"
      className="h-full"
    />
  );
}

/** Docs of each product area, for the empty states that mean it isn't set up. Checked to answer 200. */
export const DOCS = {
  telemetry: "https://docs.decocms.com/storefront/blocks/hosted-telemetry",
  telemetrySdk: "https://docs.decocms.com/storefront/blocks/telemetry",
  analytics: "https://docs.decocms.com/storefront/blocks/analytics",
  hosting: "https://docs.decocms.com/storefront/hosting/overview",
  deployment: "https://docs.decocms.com/storefront/blocks/releases-and-deployment",
  blog: "https://docs.decocms.com/storefront/blog/setup",
  assets: "https://docs.decocms.com/storefront/editor/content/assets",
  builtInBlocks: "https://docs.decocms.com/storefront/blocks/built-in-blocks",
  drafts: "https://docs.decocms.com/storefront/blocks/hosted-drafts",
} as const;
