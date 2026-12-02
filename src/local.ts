// The local backend (`EDITOR_BACKEND=local`, `bun run local`): the standalone app for one legacy (Fresh/Deno) site,
// straight from a git checkout on this machine. No Worker, no deco Studio, no sign-in, no database. It serves `dist/`
// and answers the `/api/*` paths that web/standalone.tsx calls, over the files in `.deco/blocks` (src/local-cms.ts).
// The person commits and pushes with their own git tool. The hosted Worker (src/index.ts) does not import this file.
import { Hono } from "hono";
import { stat } from "node:fs/promises";
import { basename, join, resolve, sep } from "node:path";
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
const RPC_MAX_BODY = 32 * 1024 * 1024;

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
  async function schema() {
    const res = await fetch(`${config.previewUrl}/live/_meta`, { signal: AbortSignal.timeout(60_000) }).catch(() => null);
    if (!res?.ok)
      throw new RpcError(-32001, `Could not read the schema from ${config.previewUrl}/live/_meta. Start the site's dev server (deno task dev), then reload this page.`);
    return { schema: await res.json(), notModified: false };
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
        return schema();
      case "changes.list":
        return blocks.changes();
      case "changes.discard": {
        const before = await blocks.blocks(names);
        const r = await blocks.discard(names);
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
        throw new RpcError(-32601, `Method not found: ${method}`);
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
      project: { id: "local", title, assetStorageConfigId: null },
      settings: { previewServerUrl: config.previewUrl, productionUrl: null, fastPreviewInPlace: false },
      blocksV8: false,
      role: null,
      canRead: true,
      canWrite: true,
      previewUrl: config.previewUrl,
      studioSettingsUrl: null,
    }),
  );

  const draftRow = async () => {
    const { name, slug, createdBy, via, createdAt } = await draftResource();
    return { name, slug, createdBy, via, createdAt };
  };
  api.get("/:org/:site/cms/drafts", async (c) => c.json({ drafts: [await draftRow()] }));
  // The working tree is the only draft: "create" answers with it.
  api.post("/:org/:site/cms/drafts", async (c) => c.json({ ...(await draftResource()), created: false }));
  api.get("/:org/:site/cms/drafts/:name", async (c) => (c.req.param("name") === LOCAL_DRAFT ? c.json(await draftResource()) : c.json({ error: "Draft not found" }, 404)));
  api.post("/:org/:site/cms/drafts/:name/publish", (c) =>
    c.json({ error: "The local editor does not publish. Commit and push the files in .deco/blocks with git.", code: "local_no_publish" }, 409),
  );
  api.post("/:org/:site/cms/drafts/:name/rpc", async (c) => {
    if (c.req.param("name") !== LOCAL_DRAFT) return c.json({ error: "Draft not found" }, 404);
    const text = await c.req.text();
    if (text.length > RPC_MAX_BODY) return c.json({ error: "too large", code: "too_large" }, 413);
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return c.json({ error: "Bad JSON" }, 400);
    }
    const calls = (Array.isArray(body) ? body : [body]) as Array<{ id?: unknown; method?: unknown; params?: unknown }>;
    if (calls.length > 10) return c.json({ error: "At most 10 calls in a batch" }, 400);
    const answers = [];
    // In order: a batch reads `changes.list` and `cms.draft` after its own `blocks.apply`.
    for (const call of calls) {
      try {
        const params = call.params && typeof call.params === "object" && !Array.isArray(call.params) ? (call.params as Record<string, unknown>) : {};
        answers.push({ jsonrpc: "2.0", id: call.id ?? null, result: await rpc(String(call.method), params) });
      } catch (e) {
        const error = e instanceof RpcError ? { code: e.code, message: e.message, data: e.data } : { code: -32603, message: e instanceof Error ? e.message : String(e) };
        answers.push({ jsonrpc: "2.0", id: call.id ?? null, error });
      }
    }
    return c.json(Array.isArray(body) ? answers : answers[0]);
  });
  // The site has no asset storage here: an image field takes an address.
  api.get("/:org/:site/assets", (c) => c.json({ storage: null, items: [], next: null }));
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
