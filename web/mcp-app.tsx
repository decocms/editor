// The same editor as an MCP app inside deco Studio. Studio renders this page in a sandboxed iframe and proxies every
// tool call with the user's identity, so the page never holds a token or the Worker URL.
import { tr } from "@/i18n/use-t.ts";
import { App } from "@modelcontextprotocol/ext-apps";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { Button } from "@decocms/ui/components/button.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { hostTransport, studioHostOrigin } from "./host-transport";
import { FOCUS_QUERY } from "./editor/focus-slots";
import { followHostLocale, useLocale } from "./i18n/locale-store";
import { followHostDraft, hostDraftFor, useHostDraft } from "./host-draft";
import { hostThemeFollower } from "./theme";
import { initialView, isStudioHost, showsSelector } from "./studio-host";
import { siteDataSearch } from "./editor/settings-link";
import { SECTIONS, SectionSkeleton, SectionView, SiteEditor, type Host, type Section, type SiteAccess, type SiteSettings } from "./editor";
import { ContentSkeleton } from "./editor/content";
import { AppFrame } from "./app-frame";
import { type PhoneSite, FocusFrame, FocusFrameSkeleton, FocusProvider, useNarrow } from "./editor/focus";
import { toolAnswer } from "./editor/cms";
import { checkSize } from "./editor/asset-utils";
import { MCP_ASSET_MAX_BYTES } from "../src/asset-limits";
import { toast } from "sonner";
import { CreateDialog } from "./create-dialog";
import { watchFileDrags } from "./editor/ui/file-drop";
import { OneToaster } from "./editor/toaster";
import { LOADING_SELECTOR, OrgSites, OrgSiteBar, SwitcherPopover, SelectorHome, type SelectorApi } from "./selector";
import { readRecent, rememberRecent } from "./landing/logic";
import { SignInScreen, signInGate } from "./sign-in";
import { startEditorRum } from "./editor/rum";
import { setEditorFlowHost } from "./editor/perf";
import { editorOrigin, studioModulesOrigin } from "./studio-modules-origin";
import { useEditor } from "./editor/store";
import { displayDrafts } from "./editor/draft-names";
import { modelContextSender } from "./model-context";
import { signInOf } from "../src/signed-out";
import { HANDOFF_TOOL, isHandoff, READ_TOOL, type Handoff } from "../src/handoff";
import { outcomeLine, signedKey, type Outcome } from "./handoff";
import { HandoffCard, useChatKey, useHandoffReceiver } from "./handoff-ui";

const app = new App({ name: "deco Editor", version: "0.1.0" }, {});
/** Follows the system theme until the host sends its own (Studio does, light or dark). */
const followHostTheme = hostThemeFollower();

/** `view` optionally deep-links a section (e.g. "content"), for Studio sidebar entries. */
type Opened = { org: string; site: string; access: SiteAccess; view?: string };
/** open_site_editor without a site (Studio's project app view): the org's sites to pick from. */
type SiteRow = { id: string; title: string; site: string | null; icon?: string | null; url?: string | null };
type Picking = { org: string; site: null; sites: SiteRow[] };
type Org = { slug: string; name: string; logo?: string | null };
/** open_site_editor without an org outside Studio: the person's orgs to pick from (one org opens directly). */
type PickingOrg = { org: null; site: null; organizations: Org[] };
/** The card of an `edit_open_draft` call (web/handoff-ui.tsx), not the editor: it shows nothing, in every outcome. */
type Card = { handoff: Handoff } | { card: true };
type State = Opened | Picking | PickingOrg | Card | { error: string };

/** Every tool call of the app goes through it: a call that needs a new sign-in waits for the person (web/sign-in.tsx). */
const gate = signInGate({
  call: (params: Parameters<typeof app.callServerTool>[0], options?: Parameters<typeof app.callServerTool>[1]) => app.callServerTool(params, options),
  probe: () => app.callServerTool({ name: "list_organizations", arguments: {} }),
  open: async (url) => !(await app.openLink({ url })).isError,
});

async function call<T>(name: string, args: Record<string, unknown>, options?: { timeout?: number; signal?: AbortSignal }): Promise<T> {
  const r = await gate.call({ name, arguments: args }, options);
  if (r.isError) throw new Error((r.content?.find((c) => c.type === "text") as { text?: string } | undefined)?.text ?? tr("mcpApp.failed", { name }));
  return r.structuredContent as T;
}

/** Longer than the MCP default (1 minute): the host decides how long an upload may take. */
const UPLOAD_TIMEOUT = 5 * 60_000;

const host: Host = {
  kind: "mcp",
  access: async (org, site) => (await call<Opened>("site_access", { org, site })).access,
  saveSettings: async (org, site, patch) => (await call<{ settings: SiteSettings }>("update_site_settings", { org, site, ...patch })).settings,
  monitor: (org, site) => (path, query) => call<{ status: number; body: unknown }>("monitor_call", { org, site, path, query }),
  openLink: (url) => void app.openLink({ url }),
  hosting: (org, site) => (method, path, body, query) =>
    call<{ status: number; body: unknown }>("hosting_call", { org, site, method, path, ...(query ? { query } : {}), ...(body !== undefined ? { body } : {}) }),
  siteData: (org, site) => ({
    // Not a tool: the answer has the private key, and the host sees every answer.
    createKeys: null,
    hosts: () => call<{ status: number; body: unknown }>("get_data_hosts", { org, site }),
    saveHosts: (change) => call<{ status: number; body: unknown }>("set_data_hosts", { org, site, ...change }),
    openEditor: () => void app.openLink({ url: `${editorOrigin()}/${org}/${site}/settings${siteDataSearch(true)}` }),
  }),
  assets: (org, site) => ({
    maxBytes: MCP_ASSET_MAX_BYTES,
    list: ({ cursor, search }) => call("list_assets", { org, site, ...(cursor ? { cursor } : {}), ...(search ? { search } : {}) }),
    upload: async (file, replace, signal) => {
      checkSize(file, MCP_ASSET_MAX_BYTES, tr("mcpApp.uploadLargerFilesIn"));
      const bytes = new Uint8Array(await file.arrayBuffer());
      let bin = "";
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return call("upload_asset", { org, site, filename: file.name, contentType: file.type, data: btoa(bin), ...(replace ? { replace } : {}) }, { timeout: UPLOAD_TIMEOUT, signal }).catch((e: unknown) => {
        // deco Studio gives each call one minute, so a slow connection can't send a large file here.
        if (/timed out/i.test(String(e))) throw new Error(tr("mcpApp.uploadTookTooLong"));
        throw e;
      }) as Promise<{ key: string; publicUrl: string }>;
    },
    remove: async (key) => void (await call("delete_asset", { org, site, key })),
  }),
  // The CMS tools are the ones agents call (src/cms/tools.ts); a refusal is a result with its status, not a throw.
  cms: (org, site) => async (tool, args) => toolAnswer(await gate.call({ name: tool, arguments: { ...args, org, site } })),
};

// The open draft goes to the host's model (web/model-context.ts), so a chat next to the app edits that draft.
const modelContext = modelContextSender((params) =>
  app.getHostCapabilities()?.updateModelContext ? app.updateModelContext(params) : Promise.resolve(),
);

/** The context waits this long after the last change: the open block's body moves with each key. */
const CONTEXT_DELAY_MS = 600;

/**
 * Tells the host's model which site, draft and block are open, each time they change, and clears it when the editor
 * closes. Takes the changes for this draft that the site's channel relays or a chat's card hands over (web/handoff.ts),
 * and tells the model how the last ended. Gives the chat this tab's draft key (useChatKey), so its changes come here.
 */
function DraftModelContext({ org, site, canWrite }: { org: string; site: string; canWrite: boolean }) {
  const { draft, drafts, labels, blocks, room, relay, canWrite: mayChange } = useEditor();
  const label = draft && drafts ? displayDrafts(drafts, labels).get(draft.name)?.label : undefined;
  const page = useSyncExternalStore(room.onMove, room.here).page;
  const body = page ? blocks[page]?.body : undefined;
  const [lastChange, setLastChange] = useState<string | null>(null);
  useHandoffReceiver(org, site, (h: Handoff, o: Outcome) => setLastChange(outcomeLine(h, o)));
  // `mayChange`: the store's, which a link's read-only draft also turns off.
  const chatKey = useChatKey(relay, draft?.name ?? null, canWrite && mayChange);
  const draftKey = chatKey.kind === "on" && chatKey.key.draft === draft?.name ? signedKey(chatKey) : null;
  useEffect(() => {
    const t = setTimeout(() => {
      modelContext.set({ org, site, draft: draft?.name ?? null, label, previewUrl: draft?.previewUrl, canWrite, page: page && body !== undefined ? { name: page, body } : null, lastChange, draftKey });
    }, CONTEXT_DELAY_MS);
    return () => clearTimeout(t);
  }, [org, site, draft?.name, draft?.previewUrl, label, canWrite, page, body, lastChange, draftKey]);
  useEffect(() => () => modelContext.clear(), []);
  return null;
}

let setOpened: (o: State) => void = () => {};
let pending: State | null = null;
const SECTION_IDS = SECTIONS.map((s) => s.id as Section);
let pendingView: Section | null = null;
let setView: (s: Section) => void = () => {};
let setStudio: (v: boolean) => void = () => {};
/** Studio already lists the sections in its sidebar, so the tab bar is hidden there. */
const inStudio = () => isStudioHost(app.getHostVersion(), app.getHostContext() as { project?: unknown } | undefined);

/** This frame is the card of an `edit_open_draft` or `read_open_draft` call: the host names the tool, or the arguments are a change or a read. */
const isCardFrame = () => {
  const name = (app.getHostContext()?.toolInfo?.tool as { name?: unknown } | undefined)?.name;
  return name === HANDOFF_TOOL || name === READ_TOOL;
};
const toCard = () => {
  if (pending) return;
  pending = { card: true };
  // Before the App SDK measures the page: the editor's skeleton would ask the chat for a tall card.
  flushSync(() => setOpened(pending!));
};

/** What the host opened the app with, to open it again after a sign-in or a failure. */
let openArgs: Record<string, unknown> | null = null;
let setArgs: (a: Record<string, unknown> | null) => void = () => {};
const openAgain = () => gate.call({ name: "open_site_editor", arguments: openArgs ?? {} }).then(showOpened, (e: unknown) => showOpened({ isError: true, content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }] }));

// The arguments come first: a card shows nothing (not the editor's skeleton) until its result lands.
app.ontoolinput = ({ arguments: args }) => {
  openArgs = args ?? {};
  setArgs(openArgs);
  setPhoneView(openArgs.view);
  if (args && ((Array.isArray(args.changes) && typeof args.summary === "string") || (Array.isArray(args.blocks) && typeof args.draft === "string"))) toCard();
};
/** Tells the host's model how a change handed from this card ended (the card itself shows nothing). */
const reportOutcome = (h: Handoff, o: Outcome) => {
  if (app.getHostCapabilities()?.updateModelContext) app.updateModelContext({ content: [{ type: "text", text: outcomeLine(h, o) }] }).catch(() => {});
};
type ToolResult = Parameters<NonNullable<typeof app.ontoolresult>>[0];
app.ontoolresult = (result) => {
  // An `edit_open_draft` call: this frame is its card in the chat, and hands the change to the open editor.
  if (!result.isError && isHandoff(result.structuredContent)) {
    pending = { handoff: result.structuredContent };
    setOpened(pending);
    return;
  }
  // A refused `edit_open_draft` call: the model reads the error in the tool result; the card stays empty.
  if (pending && "card" in pending) return;
  // The call that opened the app was refused for want of a sign-in (perhaps long ago, in a chat read again): ask now.
  if (signInOf(result) !== undefined) return void openAgain();
  showOpened(result);
};
function showOpened(result: ToolResult) {
  const value = result.isError
    ? { error: (result.content?.find((c) => c.type === "text") as { text?: string } | undefined)?.text ?? tr("mcpApp.couldNotOpenTheSite") }
    : (result.structuredContent as Opened | Picking | PickingOrg);
  pending = value;
  setOpened(value);
  const view = initialView(SECTION_IDS, (value as Partial<Opened>).view, (app.getHostContext() as { view?: unknown } | undefined)?.view);
  if (view) {
    pendingView = view;
    setView(view);
  }
}
const followHost = (ctx: ReturnType<typeof app.getHostContext>) => {
  followHostTheme(ctx);
  followHostLocale(ctx);
  followHostDraft(ctx);
};
app.onhostcontextchanged = followHost;

function Root() {
  const [over, setOver] = useState(false);
  useEffect(() => {
    const back = () => document.visibilityState === "visible" && gate.back();
    document.addEventListener("visibilitychange", back);
    window.addEventListener("focus", back);
    return () => {
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("focus", back);
    };
  }, []);
  return (
    <>
      <Screen onSite={setOver} />
      <SignInScreen gate={gate} over={over} />
    </>
  );
}

/** `onSite`: whether a site is open (its screen stays under the sign-in). */
function Screen({ onSite }: { onSite(open: boolean): void }) {
  useLocale();
  const [opened, set] = useState<State | null>(pending);
  const [section, setSection] = useState<Section>(pendingView ?? "editor");
  // Before the host says its name: Studio is the parent of this page (web/host-transport.ts).
  const [studio, setStudioState] = useState(() => inStudio() || studioHostOrigin() !== null);
  const [args, setArgsState] = useState(openArgs);
  // 640px or less: focus mode (the page under one pill, web/editor/focus.tsx), in Studio too.
  const narrow = useNarrow();
  // The draft the host names (a coding session's, web/host-draft.ts): the editor opens it on the site the host names,
  // and follows a change.
  const hostDraft = useHostDraft();
  useEffect(() => {
    setOpened = set;
    setView = setSection;
    setStudio = setStudioState;
    setArgs = setArgsState;
  }, []);
  const siteOpen = !!opened && "access" in opened;
  useEffect(() => onSite(siteOpen), [siteOpen, onSite]);
  if (!opened && narrow) return <PhoneSkeleton args={args} section={section} studio={studio} />;
  if (!opened)
    return section === "editor" ? (
      <div className="flex h-dvh min-h-[520px] flex-col bg-background">
        <ContentSkeleton mode="editor" />
      </div>
    ) : (
      <p className="p-6 text-sm text-muted-foreground">{tr("mcpApp.openingTheSite")}</p>
    );
  if ("error" in opened)
    return (
      <div className="flex flex-col items-start gap-3 p-6">
        <p className="text-sm text-muted-foreground">{opened.error}</p>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            set(null);
            void openAgain();
          }}
        >
          {tr("mcpApp.tryAgain")}
        </Button>
      </div>
    );
  if ("handoff" in opened) return <HandoffCard handoff={opened.handoff} report={reportOutcome} />;
  if ("card" in opened) return null;
  if (opened.site === null) {
    // The list open_site_editor just gave is the freshest one.
    if (opened.org !== null) sitesCache.set(opened.org, Promise.resolve(opened.sites));
    return <Selector state={opened} onOpen={set} studio={studio} />;
  }
  return (
    <Selector state={opened} onOpen={set} studio={studio}>
      {({ site, sites }) => (<>
      {!studio && !narrow && (
      <nav className="flex shrink-0 gap-1 overflow-x-auto border-b border-border px-2 py-1.5" aria-label={tr("mcpApp.siteSections")}>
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
        {/* Another site starts again: nothing of this one (its draft, its edits) goes into it. */}
        <SiteEditor key={`${opened.access.org.slug}/${opened.access.site}`} access={opened.access} host={host} hostDraft={hostDraftFor(hostDraft, opened.access.org.slug, opened.access.site)}>
          <DraftModelContext org={opened.access.org.slug} site={opened.access.site} canWrite={opened.access.canWrite} />
          <FocusProvider on={narrow}>
            <FocusFrame sections={SECTIONS} section={section} onSection={(s) => setSection(s as Section)} site={site} sites={showsSelector(studio) ? sites : undefined}>
              <SectionView access={opened.access} host={host} section={section} onSection={setSection} onAccess={(access) => set({ ...opened, access })} />
            </FocusFrame>
          </FocusProvider>
        </SiteEditor>
      </div>
      </>)}
    </Selector>
  );
}

/** On a phone the skeleton is the section's own as soon as the section is known; wider, the page waits for the result. */
function setPhoneView(asked: unknown) {
  const view = initialView(SECTION_IDS, asked);
  if (!view || pending || !globalThis.matchMedia?.(FOCUS_QUERY).matches) return;
  pendingView = view;
  setView(view);
}

/** The app on a phone until its first result: the layout that the tool's arguments ask for (a site, or a list to pick
 * from), inert. It takes over from the static frame of web/mcp.html. */
function PhoneSkeleton({ args, section, studio }: { args: Record<string, unknown> | null; section: Section; studio: boolean }) {
  const text = (v: unknown) => (typeof v === "string" && v ? v : null);
  const org = text(args?.org);
  const picking = !studio && args !== null && !text(args.site) && !text(args.project);
  if (picking)
    return (
      <div inert aria-busy className="flex h-dvh min-h-[520px] flex-col bg-background text-foreground">
        <OrgSiteBar api={LOADING_SELECTOR} org={org} site={null} compact />
        <div className="min-h-0 flex-1 overflow-hidden">{org ? <OrgSites api={LOADING_SELECTOR} org={org} compact /> : <SelectorHome api={{ ...LOADING_SELECTOR, recent: () => readRecent() }} compact />}</div>
      </div>
    );
  return (
    <AppFrame phone>
      <div inert aria-busy className="flex min-h-0 flex-1 flex-col">
        <FocusProvider on>
          <FocusFrameSkeleton section={section}>
            <SectionSkeleton section={section} />
          </FocusFrameSkeleton>
        </FocusProvider>
      </div>
    </AppFrame>
  );
}

// ---- The org / site selector (web/selector.tsx) through MCP calls ----

let orgsCache: Promise<Org[]> | null = null;
const loadOrgs = () => (orgsCache ??= call<{ organizations: Org[] }>("list_organizations", {}).then((r) => r.organizations, (e) => ((orgsCache = null), Promise.reject(e))));
const sitesCache = new Map<string, Promise<SiteRow[]>>();
const loadSites = (org: string) => {
  let p = sitesCache.get(org);
  if (!p) {
    p = call<{ sites: SiteRow[] }>("list_sites", { org }).then((r) => r.sites);
    p.catch(() => sitesCache.delete(org));
    sitesCache.set(org, p);
  }
  return p;
};

/** The person's orgs: the picker's list when it has one, else list_organizations (once). */
function useOrgs(state: State | null): Org[] | undefined {
  const given = state && "organizations" in state ? state.organizations : undefined;
  const [orgs, setOrgs] = useState<Org[] | undefined>(given);
  useEffect(() => {
    if (given) return setOrgs(given);
    if (!state || "error" in state) return;
    loadOrgs().then(setOrgs, () => setOrgs((o) => o ?? []));
  }, [given, !state]);
  return orgs;
}

/** `children`: the open site. On a phone its frame has the site's name and the switcher (`sites`), so there is no bar. */
function Selector({ state, onOpen, studio, children }: { state: Opened | Picking | PickingOrg; onOpen(s: State): void; studio: boolean; children?(frame: { site: PhoneSite; sites(close: () => void): ReactNode }): ReactNode }) {
  const narrow = useNarrow();
  const orgs = useOrgs(state);
  const [creating, setCreating] = useState<string | null>(null);
  const open = async (args: Record<string, unknown>, what: string) => {
    try {
      const out = await call<Opened | Picking | PickingOrg>("open_site_editor", args);
      onOpen(out);
    } catch (e) {
      toast.error(tr("mcpApp.couldntOpen", { what, error: e instanceof Error ? e.message : String(e) }));
    }
  };
  const api: SelectorApi = {
    orgs,
    loadSites,
    recent: () => readRecent(),
    goHome: () => onOpen({ org: null, site: null, organizations: orgs ?? [] }),
    openOrg: (org) => void open({ org }, tr("mcpApp.thisOrganization")),
    // A project with no site slug yet is opened by id: open_site_editor gives it a slug first (and fails when it can't).
    openSite: (org, s) => {
      void open(s.site ? { org, site: s.site } : { org, project: s.id }, s.title);
    },
    onCreate: (kind, org) => (kind === "site" && org ? setCreating(org) : toast.info(tr("mcpApp.createOrganizationsInDecoStudio"))),
  };
  const create = async (name: string) => {
    const org = creating!;
    const { site } = await call<{ site: { id: string; site: string; title: string } }>("create_site", { org, name });
    sitesCache.delete(org);
    toast.success(tr("common.created", { title: site.title }));
    api.openSite(org, site);
  };
  const site = "access" in state ? state.site : null;
  // The open site's title for the bar (the tool answers with its slug), and this browser's recent sites.
  const [title, setTitle] = useState<string | undefined>();
  const [icon, setIcon] = useState<string | null | undefined>();
  useEffect(() => {
    if (!site || !state.org) return;
    const org = state.org;
    let live = true;
    const remember = (t: string, i?: string | null) => {
      if (live) {
        setTitle(t);
        setIcon(i);
      }
      rememberRecent({ org, site, title: t, at: Date.now() });
    };
    loadSites(org).then((all) => {
      const s = all.find((x) => x.site === site);
      remember(s?.title ?? site, s?.icon);
    }, () => remember(site));
    return () => {
      live = false;
    };
  }, [state.org, site]);
  return (
    <AppFrame phone={!!children && narrow}>
      {showsSelector(studio) && !(children && narrow) && <OrgSiteBar api={api} org={state.org} site={site} siteTitle={title} siteIcon={icon} compact />}
      {children?.({
        site: { title: title ?? site ?? "", org: orgs?.find((o) => o.slug === state.org)?.name ?? state.org ?? undefined, icon },
        sites: (close) => <SwitcherPopover api={api} org={state.org} site={site} scope="site" close={close} sheet />,
      }) ?? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          {state.org === null ? <SelectorHome api={api} compact /> : <OrgSites api={api} org={state.org} compact />}
        </div>
      )}
      <CreateDialog kind="site" open={creating !== null} onOpenChange={(o) => !o && setCreating(null)} where={orgs?.find((o) => o.slug === creating)?.name ?? creating ?? undefined} create={create} />
      <OneToaster />
    </AppFrame>
  );
}

// The flow timings (editor/perf.ts) go to this Worker's POST /rum (editor/rum.ts): its origin is the page's at /app,
// or the one the Worker wrote into a srcdoc page.
startEditorRum(studioModulesOrigin());

watchFileDrags();
createRoot(document.getElementById("root")!).render(<Root />);
app.connect(hostTransport()).then(() => {
  if (isCardFrame()) toCard();
  followHost(app.getHostContext());
  const studio = inStudio();
  setStudio(studio);
  setPhoneView((app.getHostContext() as { view?: unknown } | undefined)?.view);
  // The flow timings say where the editor runs (editor/perf.ts): known from here on.
  setEditorFlowHost(studio ? "studio" : "mcp_app");
});
