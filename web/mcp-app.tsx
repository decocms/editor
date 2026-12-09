// The same editor as an MCP app inside deco Studio. Studio renders this page in a sandboxed iframe and proxies every
// tool call with the user's identity, so the page never holds a token or the Worker URL.
import { App } from "@modelcontextprotocol/ext-apps";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { cn } from "@decocms/ui/lib/utils.ts";
import { hostTransport } from "./host-transport";
import { hostThemeFollower } from "./theme";
import { initialView, isStudioHost } from "./studio-host";
import { SECTIONS, SectionView, SiteEditor, type Host, type Section, type SiteAccess, type SiteSettings } from "./editor";
import { ContentSkeleton } from "./editor/content";
import { toolAnswer } from "./editor/cms";
import { Button } from "@decocms/ui/components/button.tsx";
import { Link01, Plus } from "@untitledui/icons";
import { toast } from "sonner";
import { CreateDialog } from "./create-dialog";
import { OneToaster } from "./editor/toaster";

const app = new App({ name: "deco Editor", version: "0.1.0" }, {});
/** Follows the system theme until the host sends its own (Studio does, light or dark). */
const followHostTheme = hostThemeFollower();

/** `view` optionally deep-links a section (e.g. "content"), for Studio sidebar entries. */
type Opened = { org: string; site: string; access: SiteAccess; view?: string };
/** open_site_editor without a site (Studio's project app view): the org's sites to pick from. */
type Picking = {
  org: string;
  site: null;
  sites: Array<{ id: string; title: string; site: string }>;
  /** Projects with no site slug: "Link site" saves the derived one (`suggested`). */
  unlinked?: Array<{ id: string; title: string; suggested: string }>;
};
type State = Opened | Picking | { error: string };

async function call<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const r = await app.callServerTool({ name, arguments: args });
  if (r.isError) throw new Error((r.content?.find((c) => c.type === "text") as { text?: string } | undefined)?.text ?? `${name} failed`);
  return r.structuredContent as T;
}

const host: Host = {
  kind: "mcp",
  access: async (org, site) => (await call<Opened>("site_access", { org, site })).access,
  saveSettings: async (org, site, patch) => (await call<{ settings: SiteSettings }>("update_site_settings", { org, site, ...patch })).settings,
  monitor: (org, site) => (path, query) => call<{ status: number; body: unknown }>("monitor_call", { org, site, path, query }),
  openLink: (url) => void app.openLink({ url }),
  hosting: (org, site) => (method, path, body, query) =>
    call<{ status: number; body: unknown }>("hosting_call", { org, site, method, path, ...(query ? { query } : {}), ...(body !== undefined ? { body } : {}) }),
  assets: (org, site) => ({
    list: ({ cursor, search }) => call("list_assets", { org, site, ...(cursor ? { cursor } : {}), ...(search ? { search } : {}) }),
    upload: async (file, replace) => {
      if (file.size > 4 * 1024 * 1024) throw new Error("Files over 4 MB: upload them in editor.decocms.com.");
      const bytes = new Uint8Array(await file.arrayBuffer());
      let bin = "";
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return call("upload_asset", { org, site, filename: file.name, contentType: file.type, data: btoa(bin), ...(replace ? { replace } : {}) });
    },
    remove: async (key) => void (await call("delete_asset", { org, site, key })),
  }),
  // The CMS tools are the ones agents call (src/cms/tools.ts); a refusal is a result with its status, not a throw.
  cms: (org, site) => async (tool, args) => toolAnswer(await app.callServerTool({ name: tool, arguments: { ...args, org, site } })),
};

let setOpened: (o: State) => void = () => {};
let pending: State | null = null;
const SECTION_IDS = SECTIONS.map((s) => s.id as Section);
let pendingView: Section | null = null;
let setView: (s: Section) => void = () => {};
let setStudio: (v: boolean) => void = () => {};
/** Studio already lists the sections in its sidebar, so the tab bar is hidden there. */
const inStudio = () => isStudioHost(app.getHostVersion(), app.getHostContext() as { project?: unknown } | undefined);

app.ontoolresult = (result) => {
  const value = result.isError
    ? { error: (result.content?.find((c) => c.type === "text") as { text?: string } | undefined)?.text ?? "Could not open the site." }
    : (result.structuredContent as Opened | Picking);
  pending = value;
  setOpened(value);
  const view = initialView(SECTION_IDS, (value as Partial<Opened>).view, (app.getHostContext() as { view?: unknown } | undefined)?.view);
  if (view) {
    pendingView = view;
    setView(view);
  }
};
app.onhostcontextchanged = followHostTheme;

function Root() {
  const [opened, set] = useState<State | null>(pending);
  const [section, setSection] = useState<Section>(pendingView ?? "editor");
  const [studio, setStudioState] = useState(inStudio);
  useEffect(() => {
    setOpened = set;
    setView = setSection;
    setStudio = setStudioState;
  }, []);
  if (!opened)
    return section === "editor" ? (
      <div className="flex h-dvh min-h-[520px] flex-col bg-background">
        <ContentSkeleton mode="editor" />
      </div>
    ) : (
      <p className="p-6 text-sm text-muted-foreground">Opening the site…</p>
    );
  if ("error" in opened) return <p className="p-6 text-sm text-muted-foreground">{opened.error}</p>;
  if (opened.site === null) return <SitePicker picking={opened} onOpen={set} />;
  return (
    <div className="flex h-dvh min-h-[520px] flex-col bg-background text-foreground">
      {!studio && (
      <nav className="flex shrink-0 gap-1 overflow-x-auto border-b border-border px-2 py-1.5" aria-label="Site sections">
        {SECTIONS.map((s) => (
          <button
            key={s.id}
            onClick={() => setSection(s.id as Section)}
            aria-current={s.id === section ? "page" : undefined}
            className={cn(
              "flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-sm transition-colors",
              s.id === section ? "bg-accent font-medium text-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground",
            )}
          >
            <s.icon size={14} />
            {s.label}
          </button>
        ))}
      </nav>
      )}
      <div className="flex min-h-0 flex-1 flex-col">
        <SiteEditor access={opened.access} host={host}>
          <SectionView access={opened.access} host={host} section={section} onSection={setSection} onAccess={(access) => set({ ...opened, access })} />
        </SiteEditor>
      </div>
    </div>
  );
}

function SitePicker({ picking, onOpen }: { picking: Picking; onOpen: (s: State) => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const open = async (site: string) => {
    setBusy(site);
    setError(null);
    try {
      onOpen(await call<Opened>("open_site_editor", { org: picking.org, site }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(null);
    }
  };
  const create = async (name: string) => {
    const { site } = await call<{ site: { site: string; title: string } }>("create_site", { org: picking.org, name });
    toast.success(`Created ${site.title}`);
    await open(site.site);
  };
  // "Link site": writes the project's site slug only on this click.
  const link = async (project: string) => {
    setBusy(project);
    try {
      const { site } = await call<{ site: { site: string } }>("link_site", { org: picking.org, project });
      await open(site.site);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
      setBusy(null);
    }
  };
  const unlinked = picking.unlinked ?? [];
  return (
    <div className="mx-auto flex max-w-md flex-col gap-2 p-6">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-sm font-medium">{picking.sites.length ? "Pick a site to edit" : "This organization has no site yet."}</h1>
        <Button size="sm" variant={picking.sites.length ? "outline" : "default"} onClick={() => setCreating(true)} disabled={busy !== null}>
          <Plus size={14} />
          New site
        </Button>
      </div>
      {picking.sites.length > 0 && (
        <ul className="flex flex-col gap-1">
          {picking.sites.map((p) => (
            <li key={p.id}>
              <button
                onClick={() => open(p.site)}
                disabled={busy !== null}
                className="flex w-full items-center justify-between rounded-md border border-border px-3 py-2 text-left text-sm hover:bg-accent disabled:opacity-60"
              >
                <span>{p.title}</span>
                <span className="text-muted-foreground">{busy === p.site ? "Opening…" : p.site}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {unlinked.length > 0 && (
        <>
          <h2 className="pt-2 text-xs font-medium text-muted-foreground">Projects without a site</h2>
          <ul className="flex flex-col gap-1">
            {unlinked.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-2 rounded-md border border-border px-3 py-1.5 text-sm">
                <span className="min-w-0 truncate" title={`Site slug: ${p.suggested}`}>
                  {p.title}
                </span>
                <Button size="xs" variant="ghost" onClick={() => link(p.id)} disabled={busy !== null}>
                  <Link01 size={12} />
                  {busy === p.id ? "Linking…" : "Link site"}
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}
      <CreateDialog kind="site" open={creating} onOpenChange={setCreating} where={picking.org} create={create} />
      <OneToaster />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<Root />);
app.connect(hostTransport()).then(() => {
  followHostTheme(app.getHostContext());
  setStudio(inStudio());
});
