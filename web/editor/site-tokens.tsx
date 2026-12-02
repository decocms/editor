// Site tokens of a v8 site, like Studio › Project settings › Site: what the site passes as `createCMS({ site, token })`
// to send telemetry. Studio's routes (`GET/POST /api/cms/:site/site-tokens`) through the CMS transport, as the person:
// Studio checks `CMS_SITE_TOKEN_ISSUE`, so the Issue button fails here exactly where it fails in Studio. A new token is
// shown once; the list has only key ids. Studio has no revoke, so neither has this.
import { Empty } from "./empty";
import { Button } from "@decocms/ui/components/button.tsx";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@decocms/ui/components/dialog.tsx";
import { Input } from "@decocms/ui/components/input.tsx";
import { Skeleton } from "@decocms/ui/components/skeleton.tsx";
import { Copy01, Key01, Plus } from "@untitledui/icons";
import { useCallback, useEffect, useState } from "react";
import type { CmsTransport } from "./cms";

interface TokenRecord {
  kid: string;
  /** Issued at, in seconds. */
  iat: number;
}

type Load = { kind: "loading" } | { kind: "ok"; site: string; tokens: TokenRecord[] } | { kind: "error"; message: string };

/** Studio's error text for a status, in the words of this app. */
export function tokenError(status: number, body: unknown): string {
  const b = (body ?? {}) as { error?: unknown; code?: unknown };
  if (status === 403) return "You can't issue site tokens. Ask an owner or admin of the organization.";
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
  const [issuing, setIssuing] = useState(false);
  const [issueError, setIssueError] = useState<string | null>(null);
  const [created, setCreated] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(() => {
    cms("GET", "site-tokens").then(
      ({ status, body }) => {
        if (status !== 200) return setState({ kind: "error", message: tokenError(status, body) });
        const b = body as { site?: string; tokens?: TokenRecord[] };
        setState({ kind: "ok", site: b.site ?? "", tokens: [...(b.tokens ?? [])].sort((x, y) => y.iat - x.iat) });
      },
      (e: Error) => setState({ kind: "error", message: e.message }),
    );
  }, [cms]);
  useEffect(load, [load]);

  const issue = () => {
    setIssuing(true);
    setIssueError(null);
    cms("POST", "site-tokens", {}).then(
      ({ status, body }) => {
        const token = (body as { token?: unknown } | null)?.token;
        if (status !== 200 || typeof token !== "string") setIssueError(tokenError(status, body));
        else setCreated(token);
        setIssuing(false);
        load();
      },
      (e: Error) => {
        setIssueError(e.message);
        setIssuing(false);
      },
    );
  };

  const copy = () => {
    if (!created) return;
    navigator.clipboard?.writeText(created).then(() => setCopied(true), () => setCopied(false));
  };

  return (
    <section className="divide-y divide-border rounded-xl border border-border bg-card">
      <div className="flex items-start justify-between gap-4 p-4">
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-sm font-medium">Site tokens</span>
          <p className="text-xs text-muted-foreground">
            The site sends its telemetry with <code className="font-mono">createCMS(&#123; site, token &#125;)</code>. A token is shown only once.
          </p>
        </div>
        <Button size="sm" className="shrink-0" disabled={state.kind !== "ok" || issuing} onClick={issue}>
          <Plus size={14} />
          {issuing ? "Issuing…" : "Issue token"}
        </Button>
      </div>
      {issueError && <p className="px-4 py-3 text-xs text-destructive">{issueError}</p>}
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
      <Dialog
        open={created !== null}
        onOpenChange={(open) => {
          if (!open) {
            setCreated(null);
            setCopied(false);
          }
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>New site token</DialogTitle>
            <DialogDescription>Copy it now. It is not shown again.</DialogDescription>
          </DialogHeader>
          <div className="flex items-center gap-2">
            <Input readOnly aria-label="New site token" value={created ?? ""} className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
            <Button variant="outline" size="sm" className="shrink-0" onClick={copy}>
              <Copy01 size={14} />
              {copied ? "Copied" : "Copy"}
            </Button>
          </div>
          <DialogFooter>
            <Button onClick={() => setCreated(null)}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
