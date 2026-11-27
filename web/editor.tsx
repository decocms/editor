// The editor of one site, shared by the standalone app and the MCP app. Only the transport differs (see Host).
import { useEffect, useState } from "react";

export type { Release, SiteAccess, SiteSettings, SiteSettingsPatch } from "../src/studio";
import type { Release, SiteAccess, SiteSettings, SiteSettingsPatch } from "../src/studio";

/** How the editor reaches the backend: fetch with the session cookie (standalone) or Studio-proxied tool calls (MCP). */
export interface Host {
  kind: "standalone" | "mcp";
  access(org: string, site: string): Promise<SiteAccess>;
  releases(org: string, site: string, cursor?: string | null): Promise<{ live: string | null; revisions: Release[]; nextCursor: string | null }>;
  saveSettings(org: string, site: string, patch: SiteSettingsPatch): Promise<SiteSettings>;
}

// The v1 feature set (see the epic doc). Preview, Releases and Settings work; the rest come next.
export const SECTIONS = [
  { id: "preview", label: "Preview" },
  { id: "content", label: "Content" },
  { id: "releases", label: "Releases" },
  { id: "experiments", label: "Experiments" },
  { id: "calendar", label: "Calendar" },
  { id: "blog", label: "Blog" },
  { id: "assets", label: "Assets" },
  { id: "settings", label: "Settings" },
] as const;
export type Section = (typeof SECTIONS)[number]["id"];
export const isSection = (s: string | undefined): s is Section => SECTIONS.some((x) => x.id === s);

export function Editor({ access, host, section, onSection }: { access: SiteAccess; host: Host; section: Section; onSection(s: Section): void }) {
  const [current, setCurrent] = useState(access);
  useEffect(() => setCurrent(access), [access]);
  return (
    <div className="editor">
      <header className="bar">
        <strong>{current.project?.title || current.site}</strong>
        <span className="muted">
          {current.org.slug} · {current.site}
        </span>
        {host.kind === "mcp" && <span className="chip">in Studio</span>}
        {!current.blocksV8 && <span className="chip warn">not a v8 site</span>}
      </header>
      <div className="body">
        <nav className="sections" aria-label="Site sections">
          {SECTIONS.map((t) => (
            <button key={t.id} className={t.id === section ? "on" : ""} aria-current={t.id === section ? "page" : undefined} onClick={() => onSection(t.id)}>
              {t.label}
            </button>
          ))}
        </nav>
        <main className="main">
          {section === "preview" ? (
            <Preview access={current} onSettings={() => onSection("settings")} />
          ) : section === "releases" ? (
            <Releases access={current} host={host} />
          ) : section === "settings" ? (
            <Settings
              access={current}
              host={host}
              onSaved={(settings) => setCurrent({ ...current, settings, previewUrl: settings.previewServerUrl || settings.productionUrl || current.previewUrl })}
            />
          ) : (
            <p className="empty">{SECTIONS.find((s) => s.id === section)!.label} comes in the next phase of deco Sites.</p>
          )}
        </main>
      </div>
    </div>
  );
}

function Preview({ access, onSettings }: { access: SiteAccess; onSettings(): void }) {
  const [path, setPath] = useState("/");
  const [draft, setDraft] = useState("/");
  if (!access.previewUrl)
    return (
      <div className="empty">
        <p>This site has no preview address yet.</p>
        <button onClick={onSettings}>Set the preview server</button>
      </div>
    );
  const src = new URL(path, access.previewUrl).toString();
  return (
    <div className="preview">
      <form
        className="url"
        onSubmit={(e) => {
          e.preventDefault();
          setPath(draft.startsWith("/") ? draft : `/${draft}`);
        }}
      >
        <span className="muted">{new URL(access.previewUrl).host}</span>
        <input value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="Path" />
        <a href={src} target="_blank" rel="noreferrer">
          Open
        </a>
      </form>
      <iframe key={src} src={src} title="Site preview" />
    </div>
  );
}

function Releases({ access, host }: { access: SiteAccess; host: Host }) {
  const [state, setState] = useState<{ live: string | null; rows: Release[]; next: string | null; error?: string; loading: boolean }>({ live: null, rows: [], next: null, loading: true });
  const load = (cursor: string | null) => {
    setState((s) => ({ ...s, loading: true }));
    host.releases(access.org.slug, access.site, cursor).then(
      (page) => setState((s) => ({ live: page.live, rows: cursor ? [...s.rows, ...page.revisions] : page.revisions, next: page.nextCursor, loading: false })),
      (e: Error) => setState((s) => ({ ...s, loading: false, error: e.message })),
    );
  };
  useEffect(() => load(null), [access.org.slug, access.site]);
  if (state.error) return <p className="empty">{state.error}</p>;
  if (state.loading && state.rows.length === 0) return <p className="empty">Loading releases…</p>;
  if (state.rows.length === 0) return <p className="empty">This site has no release yet.</p>;
  return (
    <div className="page">
      <h2>Releases</h2>
      <ul className="rows">
        {state.rows.map((r) => (
          <li key={r.id}>
            <div>
              <strong>{r.meta?.message || (r.status === "unreadable" ? "Unreadable release" : "No message")}</strong>
              {r.id === state.live && <span className="chip ok">live</span>}
              <div className="muted small">
                {r.meta ? `${r.meta.author} · ${new Date(r.meta.publishedAt).toLocaleString()} · via ${r.meta.via}` : r.id}
              </div>
            </div>
            <code className="muted small">{r.id.slice(0, 12)}</code>
          </li>
        ))}
      </ul>
      {state.next && (
        <button disabled={state.loading} onClick={() => load(state.next)}>
          {state.loading ? "Loading…" : "Load more"}
        </button>
      )}
    </div>
  );
}

function Settings({ access, host, onSaved }: { access: SiteAccess; host: Host; onSaved(s: SiteSettings): void }) {
  const initial = access.settings;
  const [url, setUrl] = useState(initial?.previewServerUrl ?? "");
  const [inPlace, setInPlace] = useState(initial?.fastPreviewInPlace ?? false);
  const [status, setStatus] = useState<{ kind: "idle" | "saving" | "saved" | "error"; message?: string }>({ kind: "idle" });
  if (!initial) return <p className="empty">The settings of this site could not be read from deco Studio.</p>;
  const dirty = url.trim() !== (initial.previewServerUrl ?? "") || inPlace !== initial.fastPreviewInPlace;
  const save = () => {
    const patch: SiteSettingsPatch = {};
    if (url.trim() !== (initial.previewServerUrl ?? "")) patch.previewServerUrl = url.trim() || null;
    if (inPlace !== initial.fastPreviewInPlace) patch.fastPreviewInPlace = inPlace;
    setStatus({ kind: "saving" });
    host.saveSettings(access.org.slug, access.site, patch).then(
      (s) => {
        setUrl(s.previewServerUrl ?? "");
        setInPlace(s.fastPreviewInPlace);
        setStatus({ kind: "saved" });
        onSaved(s);
      },
      (e: Error) => setStatus({ kind: "error", message: e.message }),
    );
  };
  return (
    <form
      className="page settings"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <h2>Settings</h2>
      <p className="muted">Saved in the deco Studio project of this site, so Studio and deco Sites use the same values.</p>
      <label className="field">
        <span>Preview server</span>
        <input type="text" inputMode="url" autoComplete="url" placeholder="https://example.com" value={url} onChange={(e) => setUrl(e.target.value)} />
        <small className="muted">
          Your site's address, where the editor previews drafts. A new address shows drafts only after the next publish (Studio writes the trusted
          preview hosts into each release).
        </small>
      </label>
      <label className="field row">
        <input type="checkbox" checked={inPlace} onChange={(e) => setInPlace(e.target.checked)} />
        <span>
          Instant preview (experimental)
          <small className="muted"> Refresh edits in place, without waiting for a save. Needs the site's /live/previews route.</small>
        </span>
      </label>
      <dl className="facts">
        <dt>Site</dt>
        <dd>
          <code>{access.site}</code>
        </dd>
        <dt>Production address</dt>
        <dd>{initial.productionUrl ? <a href={initial.productionUrl}>{initial.productionUrl}</a> : <span className="muted">none</span>}</dd>
        <dt>Project</dt>
        <dd>
          <code>{access.project?.id ?? "unknown"}</code>
        </dd>
      </dl>
      <div className="actions">
        <button className="primary" type="submit" disabled={!dirty || status.kind === "saving"}>
          {status.kind === "saving" ? "Saving…" : "Save"}
        </button>
        {status.kind === "saved" && !dirty && <span className="muted">Saved.</span>}
        {status.kind === "error" && <span className="error">{status.message}</span>}
      </div>
    </form>
  );
}
