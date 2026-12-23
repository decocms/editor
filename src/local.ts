// The local backend (`EDITOR_BACKEND=local`, `bun run local`): the standalone app for one legacy (Fresh/Deno) site,
// straight from a git checkout on this machine. No Worker, no deco Studio, no sign-in, no database. It serves `dist/`
// and answers the `/api/*` paths that web/standalone.tsx calls (the CMS tools of src/cms/tools.ts among them), over the
// files in `.deco/blocks` (src/local-cms.ts).
// The person commits and pushes with their own git tool. The hosted Worker (src/index.ts) does not import this file.
import { Hono } from "hono";
import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import { basename, join, resolve, sep } from "node:path";
import * as z from "zod/mini";
import { CMS_TOOLS, isCmsTool, toolError, type CmsToolName, type ToolResult } from "./cms/tools";
import { LOCAL_DRAFT, LocalBlocks, RpcError } from "./local-cms";

export interface LocalConfig {
  /** The checkout of the site (the folder that has `.deco/blocks`). */
  siteDir: string;
  /** The site's dev server, where the preview loads and `/live/_meta` gives the schema. */
  previewUrl: string;
  port: number;
  /** How the preview shows an edit: the runtime's draft pull (`?__draft=`), a plain reload, or find out (auto). */
  previewMode: "auto" | "draft" | "reload";
  /** The built standalone app. */
  distDir: string;
  /** The built app as bytes by path (`/app.js`), when it is inside the compiled binary (src/local-cli.ts) and not on disk. */
  assets?: ReadonlyMap<string, Blob>;
}

export const LOCAL_ORG = "local";
const PERSON = { email: "local", name: "Local checkout" };
const TOOL_MAX_BODY = 32 * 1024 * 1024;

/** A slug for the checkout's folder name, for the app's URL (`/local/<slug>`). */
export function siteSlug(dir: string): string {
  return (
    basename(resolve(dir))
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 63) || "site"
  );
}

export function readConfig(env: Record<string, string | undefined>): LocalConfig {
  if (env.EDITOR_BACKEND !== "local") throw new Error("Set EDITOR_BACKEND=local to run the local backend.");
  if (!env.EDITOR_SITE_DIR) throw new Error("Set EDITOR_SITE_DIR to the checkout of the site.");
  const preview = new URL(env.EDITOR_PREVIEW_URL || "http://localhost:8000");
  if (preview.protocol !== "http:" && preview.protocol !== "https:") throw new Error("EDITOR_PREVIEW_URL must be an http(s) address.");
  const port = Number(env.EDITOR_PORT || 8799);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("EDITOR_PORT must be a port number.");
  const mode = env.EDITOR_PREVIEW_MODE || "auto";
  if (mode !== "auto" && mode !== "draft" && mode !== "reload") throw new Error("EDITOR_PREVIEW_MODE must be auto, draft or reload.");
  return {
    siteDir: resolve(env.EDITOR_SITE_DIR),
    previewUrl: preview.origin,
    port,
    previewMode: mode,
    distDir: resolve(new URL("../dist", import.meta.url).pathname),
  };
}

const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  json: "application/json",
  svg: "image/svg+xml",
  woff2: "font/woff2",
  woff: "font/woff",
  ttf: "font/ttf",
  png: "image/png",
  map: "application/json",
};

export function localApp(config: LocalConfig) {
  const blocks = new LocalBlocks(config.siteDir);
  const site = siteSlug(config.siteDir);
  const title = basename(config.siteDir);
  // The names this server answers to. A request for another Host is refused: a page of another site cannot reach the
  // files through a DNS name that points at this machine.
  const hosts = new Set([`localhost:${config.port}`, `127.0.0.1:${config.port}`, `[::1]:${config.port}`]);
  const origins = new Set([...hosts].map((h) => `http://${h}`));

  // ---- preview -------------------------------------------------------------------------------------------------------
  // Draft mode: the site's runtime pulls the working tree from `/decofile` of this server for each request that has
  // `?__draft=<this host>/decofile@<revision>`. Reload mode (an older runtime): the dev server reads the files itself.
  const pulled = new Set<string>(); // versions the runtime asked `/decofile` for
  let probe: { at: number; mode: Promise<"draft" | "reload"> } | null = null;

  async function probeDraft(): Promise<"draft" | "reload"> {
    const token = `probe-${crypto.randomUUID().slice(0, 8)}`;
    const url = `${config.previewUrl}/?__draft=${encodeURIComponent(`localhost:${config.port}/decofile@${token}`)}`;
    const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(30_000) }).catch(() => null);
    await res?.body?.cancel().catch(() => {});
    const yes = pulled.delete(token);
    if (res) console.log(`preview: the site ${yes ? "pulls drafts (?__draft=)" : "has no draft pull; the preview reloads from the files"}`);
    if (!res) throw new Error("unreachable");
    return yes ? "draft" : "reload";
  }

  /** The preview mode. A site that has no draft pull, or that did not answer, is asked again after a pause. */
  async function previewMode(): Promise<"draft" | "reload"> {
    if (config.previewMode !== "auto") return config.previewMode;
    if (!probe || (probe.at !== Infinity && Date.now() - probe.at > 60_000)) {
      const mine = { at: Date.now(), mode: probeDraft() };
      probe = mine;
      mine.mode.then(
        (m) => m === "draft" && (mine.at = Infinity),
        () => probe === mine && (probe = null),
      );
    }
    return probe.mode.catch(() => "reload" as const);
  }

  async function draftResource() {
    const [revision, mode] = await Promise.all([blocks.revision(), previewMode()]);
    const pointer = mode === "draft" ? `localhost:${config.port}/decofile@${revision}` : null;
    return {
      name: LOCAL_DRAFT,
      slug: LOCAL_DRAFT,
      createdBy: PERSON.email,
      via: "local",
      createdAt: new Date(0).toISOString(),
      etag: revision,
      pointer,
      // Without a pointer the address still moves on every save (`__rev`), so the frame loads the page again.
      previewUrl: pointer ? `${config.previewUrl}/?__draft=${encodeURIComponent(pointer)}` : `${config.previewUrl}/?__rev=${revision}`,
    };
  }

  /** Reload mode: wait until the dev server has read the files of a save (it watches the folder), at most 3 s. */
  async function waitForSite(set: Record<string, unknown>, deleted: string[]) {
    const want = Object.entries(set).map(([k, v]) => [k, JSON.stringify(v)] as const);
    const until = Date.now() + 3000;
    while (Date.now() < until) {
      await new Promise((r) => setTimeout(r, 150));
      const res = await fetch(`${config.previewUrl}/live/release`, { signal: AbortSignal.timeout(2000) }).catch(() => null);
      const state = res?.ok ? ((await res.json().catch(() => null)) as Record<string, unknown> | null) : null;
      if (!state) return;
      if (want.every(([k, v]) => JSON.stringify(state[k]) === v) && deleted.every((k) => !(k in state))) return;
    }
  }

  // ---- content RPC ---------------------------------------------------------------------------------------------------
  /** `schema.get`: the dev server's `/live/_meta`, with a version so the browser keeps its copy while it is the same. */
  async function schema(params: Record<string, unknown>) {
    const res = await fetch(`${config.previewUrl}/live/_meta`, { signal: AbortSignal.timeout(60_000) }).catch(() => null);
    if (!res?.ok)
      throw new RpcError(-32001, `Could not read the schema from ${config.previewUrl}/live/_meta. Start the site's dev server (deno task dev), then reload this page.`);
    const text = await res.text();
    const version = createHash("sha1").update(text).digest("hex").slice(0, 20);
    if (params.ifNoneMatch === version) return { version, notModified: true };
    return { version, schema: JSON.parse(text) as unknown, notModified: false };
  }

  async function rpc(method: string, params: Record<string, unknown>): Promise<unknown> {
    const names = Array.isArray(params.names) ? params.names.filter((n): n is string => typeof n === "string") : [];
    switch (method) {
      case "cms.index":
        return blocks.index();
      case "cms.blocks":
        return blocks.blocks(names);
      case "cms.draft":
        return draftResource();
      case "schema.get":
        return schema(params);
      case "changes.list":
        return blocks.changes();
      case "changes.get":
        return blocks.changesGet(names.slice(0, 20));
      case "changes.discard": {
        const before = await blocks.blocks(names);
        const r = await blocks.discard(names, (params.ifMatch ?? undefined) as Record<string, string | null> | undefined);
        if ((await previewMode()) === "reload") {
          const after = await blocks.blocks(names);
          const moved = names.filter((n) => before.versions[n] !== after.versions[n]);
          await waitForSite(Object.fromEntries(moved.filter((n) => n in after.blocks).map((n) => [n, after.blocks[n]])), moved.filter((n) => !(n in after.blocks)));
        }
        return r;
      }
      case "blocks.apply": {
        const r = await blocks.apply(params);
        if ((await previewMode()) === "reload")
          await waitForSite((params.set ?? {}) as Record<string, unknown>, Array.isArray(params.delete) ? (params.delete as string[]) : []);
        return r;
      }
      default:
        // `blocks.list` and `blocks.rename`: the editor does not call them, and a rename of files is git's.
        throw new RpcError(-32601, `The local editor does not run ${method}.`);
    }
  }

  // ---- CMS tools -----------------------------------------------------------------------------------------------------
  // The same tools as the hosted Worker (src/cms/tools.ts, `POST /api/:org/:site/tools/:name`), with the same arguments
  // (each tool's own schema) and the same result shape (MCP's `content`, `structuredContent`, `isError`). Each tool here
  // answers what Studio's CMS would (its wire shape), then the tool's `view` shapes the result, as `runCmsTool` does.
  type Answer = { status: number; body: unknown };
  const refuse = (code: string, error: string): Answer => ({ status: 409, body: { error, code } });
  const NO_PUBLISH = "The local editor does not publish. Commit and push the files in .deco/blocks with git.";
  const ONE_DRAFT = "The local editor has one draft: the working tree of the checkout.";
  const notThisDraft = (draft: string): Answer | null => (draft === LOCAL_DRAFT ? null : { status: 404, body: { error: "Draft not found", code: "not_found" } });
  const draftRow = async () => {
    const { name, slug, createdBy, via, createdAt } = await draftResource();
    return { name, slug, createdBy, via, createdAt, label: null, color: null, previewServerUrl: null };
  };
  const settings = () => ({ previewServerUrl: config.previewUrl, productionUrl: null, fastPreviewInPlace: false });

  const TOOLS: Record<CmsToolName, (args: Record<string, unknown>) => Promise<Answer>> = {
    list_drafts: async () => ({ status: 200, body: { drafts: [await draftRow()] } }),
    get_draft: async (a) => notThisDraft(String(a.draft)) ?? { status: 200, body: await draftResource() },
    // The working tree is the only draft: "create" answers with it, whatever the name.
    create_draft: async () => ({ status: 200, body: { ...(await draftResource()), created: false } }),
    update_draft: async () => refuse("local_one_draft", `${ONE_DRAFT} It has no label, color or preview address of its own.`),
    delete_draft: async () => refuse("local_one_draft", `${ONE_DRAFT} To drop its changes, discard them in the review, or use git.`),
    content_rpc: async (a) => {
      const missing = notThisDraft(String(a.draft));
      if (missing) return missing;
      const calls = a.calls as Array<{ method: string; params?: Record<string, unknown> }>;
      const answers = [];
      // In order: a batch reads `changes.list` and `cms.draft` after its own `blocks.apply`.
      for (const [i, call] of calls.entries()) {
        try {
          answers.push({ jsonrpc: "2.0", id: i + 1, result: await rpc(call.method, call.params ?? {}) });
        } catch (e) {
          const error = e instanceof RpcError ? { code: e.code, message: e.message, data: e.data } : { code: -32603, message: e instanceof Error ? e.message : String(e) };
          answers.push({ jsonrpc: "2.0", id: i + 1, error });
        }
      }
      return { status: 200, body: answers };
    },
    publish: async () => refuse("local_no_publish", NO_PUBLISH),
    list_releases: async () => refuse("local_no_releases", "The local editor has no releases: the checkout's git history has them."),
    rollback: async () => refuse("local_no_releases", "The local editor does not roll back. Revert the commit with git."),
    get_site_settings: async () => ({ status: 200, body: settings() }),
    update_site_settings: async () => refuse("local_settings", "The local editor takes its settings from the command line (EDITOR_PREVIEW_URL)."),
    push_schema: async () => refuse("local_schema", "The local editor reads the schema from the site's dev server (/live/_meta); there is nothing to push."),
    watch_site: async () => refuse("local_no_watch", "The local editor has no watch channel. Reload the page to see a change that was made outside it."),
    list_site_tokens: async () => refuse("local_no_tokens", "Site tokens are issued in deco Studio; the local editor has none."),
  };

  async function callTool(name: CmsToolName, args: unknown): Promise<ToolResult> {
    const def = CMS_TOOLS[name];
    const parsed = z.safeParse(def.input, args ?? {});
    if (!parsed.success) return toolError(400, "invalid_arguments", `Wrong arguments for ${name}: ${parsed.error.issues.map((i) => i.message).join("; ")}`);
    const data = parsed.data as Record<string, unknown>;
    try {
      const { status, body } = await TOOLS[name](data);
      if (status >= 400) {
        const b = body as { error: string; code: string };
        return toolError(status, b.code, b.error);
      }
      const out = def.view ? def.view(body, data, { org: LOCAL_ORG, site }) : body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : { result: body };
      return { content: [{ type: "text", text: JSON.stringify(out) }], structuredContent: out, isError: false };
    } catch (e) {
      console.error(`tool ${name} failed:`, e);
      return toolError(500, "internal", e instanceof Error ? e.message : String(e));
    }
  }

  // ---- HTTP ----------------------------------------------------------------------------------------------------------
  const app = new Hono();

  app.use("*", async (c, next) => {
    if (!hosts.has(c.req.header("host") ?? "")) return c.json({ error: "bad_host" }, 403);
    // A write must come from this app's own pages.
    if (c.req.method !== "GET" && c.req.method !== "HEAD" && !origins.has(c.req.header("origin") ?? "")) return c.json({ error: "bad_origin" }, 403);
    await next();
  });

  app.get("/.well-known/health", (c) => c.json({ ok: true, backend: "local" }));

  // The working tree as one decofile, for the site's runtime (`?__draft=`). Loopback only, like everything here.
  app.get("/decofile", async (c) => {
    const v = c.req.query("v");
    if (v) pulled.add(v);
    if (pulled.size > 100) pulled.clear();
    c.header("cache-control", "no-store");
    return c.json(await blocks.decofile());
  });

  app.get("/auth/studio/start", (c) => c.redirect("/"));
  app.post("/auth/logout", (c) => c.json({ ok: true }));

  const api = new Hono();
  api.use("*", async (c, next) => {
    c.header("cache-control", "no-store");
    await next();
  });
  api.get("/me", (c) => c.json({ ...PERSON, organizations: [{ id: LOCAL_ORG, slug: LOCAL_ORG, name: "Local" }] }));
  api.get("/:org/sites", (c) => (c.req.param("org") === LOCAL_ORG ? c.json({ sites: [{ id: site, title, icon: null, site }] }) : c.json({ error: "not_found" }, 404)));

  // Every other path names the one site of this server.
  api.use("/:org/:site/*", async (c, next) => {
    if (c.req.param("org") !== LOCAL_ORG || c.req.param("site") !== site) return c.json({ error: "not_found" }, 404);
    await next();
  });

  api.get("/:org/:site/access", (c) =>
    c.json({
      org: { slug: LOCAL_ORG },
      site,
      project: { id: "local", title },
      settings: settings(),
      role: null,
      canRead: true,
      canWrite: true,
      perms: [],
      previewUrl: config.previewUrl,
      studioSettingsUrl: null,
    }),
  );

  api.post("/:org/:site/tools/:name", async (c) => {
    const name = c.req.param("name");
    if (!isCmsTool(name)) return c.json(toolError(404, "unknown_tool", `Unknown tool: ${name}`), 404);
    const text = await c.req.text();
    if (text.length > TOOL_MAX_BODY) return c.json(toolError(413, "too_large", "The arguments are too large."), 413);
    let args: unknown = {};
    try {
      args = text ? JSON.parse(text) : {};
    } catch {
      return c.json(toolError(400, "invalid_arguments", "The arguments must be JSON."), 400);
    }
    const out = await callTool(name, args);
    return c.json(out, (out.isError ? Number(out.structuredContent.status) || 500 : 200) as 200);
  });
  // The site has no asset storage here: an image field takes an address.
  api.get("/:org/:site/assets", (c) => c.json({ storage: null, items: [], next: null, vtexMediaUpload: false }));
  api.all("*", (c) => c.json({ error: "not_available", message: "The local editor does not have this part." }, 404));
  app.route("/api", api);

  // The built app. `index.html` says which backend it runs on (web/standalone.tsx reads the meta tag).
  app.get("/favicon.ico", (c) => c.body(null, 204)); // the app has no icon file; a browser asks for one
  async function asset(path: string): Promise<Blob | null> {
    if (config.assets) return config.assets.get(path) ?? null;
    const file = resolve(join(config.distDir, path));
    return file.startsWith(config.distDir + sep) && (await stat(file).then((s) => s.isFile(), () => false)) ? Bun.file(file) : null;
  }
  let indexHtml: string | null = null;
  app.get("*", async (c) => {
    const path = decodeURIComponent(new URL(c.req.url).pathname);
    const file = path === "/" ? null : await asset(path);
    if (file) {
      const type = TYPES[path.slice(path.lastIndexOf(".") + 1)] ?? "application/octet-stream";
      return new Response(file, { headers: { "content-type": type, "cache-control": "no-cache" } });
    }
    if (/\.[a-z0-9]{1,5}$/i.test(path)) return c.text("not found", 404);
    indexHtml ??= (await (await asset("/index.html"))!.text()).replace("</head>", '<meta name="editor-backend" content="local">\n</head>');
    return c.html(indexHtml);
  });

  return { app, site, blocks };
}

if (import.meta.main) {
  const config = readConfig(process.env);
  if (!(await stat(join(config.siteDir, ".deco", "blocks")).then((s) => s.isDirectory(), () => false)))
    throw new Error(`${config.siteDir} has no .deco/blocks folder. EDITOR_SITE_DIR must be the checkout of a legacy deco site.`);
  if (!(await stat(join(config.distDir, "index.html")).then((s) => s.isFile(), () => false))) throw new Error("dist/ is missing. Run `bun run build` first.");
  const { app, site } = localApp(config);
  // Loopback only, on both families: `localhost` can resolve to either one.
  Bun.serve({ hostname: "127.0.0.1", port: config.port, fetch: app.fetch, idleTimeout: 120 });
  try {
    Bun.serve({ hostname: "::1", port: config.port, fetch: app.fetch, idleTimeout: 120 });
  } catch {} // a machine without IPv6
  console.log(`deco Editor (local) · ${config.siteDir}\n  editor:  http://localhost:${config.port}/${LOCAL_ORG}/${site}\n  preview: ${config.previewUrl}`);
}
