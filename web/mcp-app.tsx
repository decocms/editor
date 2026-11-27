// The same editor as an MCP app inside deco Studio. Studio renders this page in a sandboxed iframe and proxies every
// tool call with the user's identity, so the page never holds a token or the Worker URL.
import { App, applyDocumentTheme, applyHostStyleVariables } from "@modelcontextprotocol/ext-apps";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { cn } from "@decocms/ui/lib/utils.ts";
import { SECTIONS, SectionView, SiteEditor, type Host, type Release, type Section, type SiteAccess, type SiteSettings } from "./editor";

const app = new App({ name: "deco Editor", version: "0.1.0" }, {});

type Opened = { org: string; site: string; access: SiteAccess };

async function call<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const r = await app.callServerTool({ name, arguments: args });
  if (r.isError) throw new Error((r.content?.find((c) => c.type === "text") as { text?: string } | undefined)?.text ?? `${name} failed`);
  return r.structuredContent as T;
}

const host: Host = {
  kind: "mcp",
  access: async (org, site) => (await call<Opened>("site_access", { org, site })).access,
  releases: (org, site, cursor) => call<{ live: string | null; revisions: Release[]; nextCursor: string | null }>("list_releases", { org, site, ...(cursor ? { cursor } : {}) }),
  saveSettings: async (org, site, patch) => (await call<{ settings: SiteSettings }>("update_site_settings", { org, site, ...patch })).settings,
  monitor: (org, site) => (path, query) => call<{ status: number; body: unknown }>("monitor_call", { org, site, path, query }),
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
  cms: (org, site) => (method, path, body) => call<{ status: number; body: unknown }>("cms_call", { org, site, method, path, ...(body !== undefined ? { body } : {}) }),
};

let setOpened: (o: Opened | { error: string }) => void = () => {};
let pending: Opened | { error: string } | null = null;

app.ontoolresult = (result) => {
  const value = result.isError
    ? { error: (result.content?.find((c) => c.type === "text") as { text?: string } | undefined)?.text ?? "Could not open the site." }
    : (result.structuredContent as Opened);
  pending = value;
  setOpened(value);
};
app.onhostcontextchanged = (ctx) => {
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

function Root() {
  const [opened, set] = useState<Opened | { error: string } | null>(pending);
  const [section, setSection] = useState<Section>("editor");
  useEffect(() => {
    setOpened = set;
  }, []);
  if (!opened) return <p className="p-6 text-sm text-muted-foreground">Opening the site…</p>;
  if ("error" in opened) return <p className="p-6 text-sm text-muted-foreground">{opened.error}</p>;
  return (
    <div className="flex h-dvh min-h-[520px] flex-col bg-background text-foreground">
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
      <div className="flex min-h-0 flex-1 flex-col">
        <SiteEditor access={opened.access} host={host}>
          <SectionView access={opened.access} host={host} section={section} onSection={setSection} onAccess={(access) => set({ ...opened, access })} />
        </SiteEditor>
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<Root />);
app.connect().then(() => {
  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
});
