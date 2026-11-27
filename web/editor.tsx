// The editor shell, shared by the standalone app and the MCP app. Only the transport differs (see Host).
import { useState } from "react";

export type { SiteAccess } from "../src/studio";
import type { SiteAccess } from "../src/studio";

/** How the editor reaches the backend: fetch with the session cookie (standalone) or Studio-proxied tool calls (MCP). */
export interface Host {
  kind: "standalone" | "mcp";
  access(org: string, site: string): Promise<SiteAccess>;
}

// The v1 feature set (see the epic doc). The spike ships only Preview; the rest are placeholders.
const TABS = ["Preview", "Content", "Releases", "Experiments", "Calendar", "Blog", "Assets"] as const;

export function Editor({ access, host }: { access: SiteAccess; host: Host }) {
  const [tab, setTab] = useState<(typeof TABS)[number]>("Preview");
  const [path, setPath] = useState("/");
  const preview = access.previewUrl ? new URL(path, access.previewUrl).toString() : null;
  return (
    <div className="editor">
      <header className="bar">
        {host.kind === "standalone" && (
          <a className="back" href="/" aria-label="All sites">
            ← Sites
          </a>
        )}
        <strong>{access.project?.title || access.site}</strong>
        <span className="muted">
          {access.org.slug} · {access.site}
        </span>
        <span className="chip">{host.kind === "mcp" ? "in Studio" : "sites.decocms.com"}</span>
        {!access.blocksV8 && <span className="chip warn">not a v8 site</span>}
      </header>
      <div className="body">
        <nav className="tabs">
          {TABS.map((t) => (
            <button key={t} className={t === tab ? "on" : ""} onClick={() => setTab(t)}>
              {t}
            </button>
          ))}
        </nav>
        <main className="main">
          {tab === "Preview" ? (
            preview ? (
              <div className="preview">
                <div className="url">
                  <input value={path} onChange={(e) => setPath(e.target.value || "/")} aria-label="Path" />
                </div>
                <iframe key={preview} src={preview} title="Site preview" />
              </div>
            ) : (
              <p className="empty">This project has no preview URL. Set it in Studio › Project settings › Site.</p>
            )
          ) : (
            <p className="empty">{tab} comes in the next phase of deco Sites.</p>
          )}
        </main>
      </div>
    </div>
  );
}
