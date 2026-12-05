// Site tokens of a v8 site, like Studio › Project settings › Site: what the site passes as `createCMS({ site, token })`
// to send telemetry. Read only: the tool `list_site_tokens` (Studio's `GET /api/cms/:site/site-tokens`), as the person.
// The list has only key ids. A token is issued in Studio, not here (docs/agents_deliberate_decisions.md).
import { Empty } from "./empty";
import { Skeleton } from "@decocms/ui/components/skeleton.tsx";
import { Key01 } from "@untitledui/icons";
import { useEffect, useState } from "react";
import type { CmsTransport } from "./cms";

interface TokenRecord {
  kid: string;
  /** Issued at, in seconds. */
  iat: number;
}

type Load = { kind: "loading" } | { kind: "ok"; tokens: TokenRecord[] } | { kind: "error"; message: string };

/** Studio's error text for a status, in the words of this app. */
export function tokenError(status: number, body: unknown): string {
  const b = (body ?? {}) as { error?: unknown };
  if (status === 403) return "You can't see this site's tokens.";
  if (status === 503) return "Site tokens are not set up in deco Studio.";
  return typeof b.error === "string" && b.error ? b.error : `deco Studio answered ${status}.`;
}

const ago = (sec: number) => {
  const d = Math.max(0, Date.now() / 1000 - sec);
  if (d < 3600) return `${Math.max(1, Math.round(d / 60))} min ago`;
  if (d < 86400) return `${Math.round(d / 3600)} h ago`;
  return `${Math.round(d / 86400)} d ago`;
};

export function SiteTokens({ cms }: { cms: CmsTransport }) {
  const [state, setState] = useState<Load>({ kind: "loading" });
  useEffect(() => {
    let live = true;
    cms("list_site_tokens", {}).then(
      ({ status, body }) => {
        if (!live) return;
        if (status !== 200) return setState({ kind: "error", message: tokenError(status, body) });
        const tokens = [...((body as { tokens?: TokenRecord[] } | null)?.tokens ?? [])].sort((x, y) => y.iat - x.iat);
        setState({ kind: "ok", tokens });
      },
      (e: Error) => live && setState({ kind: "error", message: e.message }),
    );
    return () => {
      live = false;
    };
  }, [cms]);

  return (
    <section className="divide-y divide-border rounded-xl border border-border bg-card">
      <div className="flex flex-col gap-1 p-4">
        <span className="text-sm font-medium">Site tokens</span>
        <p className="text-xs text-muted-foreground">
          The site sends its telemetry with <code className="font-mono">createCMS(&#123; site, token &#125;)</code>. Issue a new token in deco Studio's project settings.
        </p>
      </div>
      {state.kind === "loading" && (
        <div className="flex flex-col gap-2 p-4">
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-4 w-1/3" />
        </div>
      )}
      {state.kind === "error" && <Empty size="inline" kind="error" title={state.message} />}
      {state.kind === "ok" && state.tokens.length === 0 && <p className="px-4 py-3 text-xs text-muted-foreground">No tokens issued yet.</p>}
      {state.kind === "ok" &&
        state.tokens.map((t) => (
          <div key={t.kid} className="flex items-center gap-3 px-4 py-3">
            <Key01 size={16} className="shrink-0 text-muted-foreground" />
            <div className="min-w-0">
              <p className="truncate font-mono text-xs">{t.kid}</p>
              <p className="text-xs text-muted-foreground">Issued {ago(t.iat)}</p>
            </div>
          </div>
        ))}
    </section>
  );
}
