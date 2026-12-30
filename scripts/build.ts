// Builds the standalone SPA into dist/ (served by Workers assets) and the MCP app into one self-contained
// dist-mcp/index.html (imported by the Worker as text and served as ui://sites/editor).
// CSS: Tailwind 4 over web/app.css, which imports deco Studio's design system (web/ui, vendored).
import { cp, mkdir, rm } from "node:fs/promises";
import { APP_ASSETS_PATH, APP_CSS_PATH, APP_JS_PATH, mcpAppPages } from "../src/app-assets";
import { buildAnalyticsKey, withAnalyticsMeta } from "../src/editor-analytics";

const root = new URL("..", import.meta.url).pathname;
// The build id goes into the Studio module URLs (`?build=`), so a deploy reaches framed pages at once.
const build = Bun.spawnSync(["git", "rev-parse", "--short", "HEAD"], { cwd: root }).stdout.toString().trim() || String(Date.now());
// The editor's own Deco Analytics (src/editor-analytics.ts): off unless the build has the key.
const analytics = buildAnalyticsKey(process.env.EDITOR_ANALYTICS_SITE);
const opts = { target: "browser" as const, minify: true, define: { "process.env.NODE_ENV": '"production"', "process.env.EDITOR_BUILD": JSON.stringify(build) } };

await rm(`${root}dist`, { recursive: true, force: true });
await mkdir(`${root}dist`, { recursive: true });
await mkdir(`${root}dist-mcp`, { recursive: true });

const tw = Bun.spawnSync(["bunx", "@tailwindcss/cli", "-i", `${root}web/app.css`, "-o", `${root}dist/app.css`, "--minify"], { cwd: root, stderr: "pipe" });
if (tw.exitCode !== 0) throw new Error(`tailwind failed: ${tw.stderr.toString()}`);
// global.css loads its fonts from ../assets/fonts, which resolves to /assets/fonts next to /app.css.
await cp(`${root}web/ui/assets/fonts`, `${root}dist/assets/fonts`, { recursive: true });
const css = await Bun.file(`${root}dist/app.css`).text();
// Monaco (the JSON panel) is served from here, like Studio self-hosts it, not from a CDN.
await cp(`${root}node_modules/monaco-editor/min/vs`, `${root}dist/monaco/vs`, { recursive: true });

const web = await Bun.build({ ...opts, entrypoints: [`${root}web/standalone.tsx`], outdir: `${root}dist`, naming: "app.js" });
if (!web.success) throw new AggregateError(web.logs, "standalone build failed");
await Bun.write(`${root}dist/index.html`, withAnalyticsMeta(await Bun.file(`${root}web/index.html`).text(), analytics));
// Static files served as-is at the root: the favicon and the og:image (both from deco Studio's apps/web/public).
await cp(`${root}web/public`, `${root}dist`, { recursive: true });

// Studio's modules for a v8 site's framed page (the section wireframe, the HTML swap after a save), vendored from Studio
// (web/studio/studio-modules): one self-contained ES module each, at /studio-modules/v1/<name>.js on our own origin,
// which the page imports cross-origin (CORS in dist/_headers).
for (const name of ["wireframe", "html-swap"]) {
  const mod = await Bun.build({ ...opts, entrypoints: [`${root}web/studio/studio-modules/${name}.ts`], format: "esm", splitting: false });
  if (!mod.success) throw new AggregateError(mod.logs, `studio module ${name} build failed`);
  await Bun.write(`${root}dist/studio-modules/v1/${name}.js`, await mod.outputs[0]!.text());
}
// The video encoder for uploads (web/media-encoder.ts): the app imports it on the first video only, also from inside
// deco Studio, so it lives here with the same CORS headers (web/editor/optimized-assets.ts).
const encoder = await Bun.build({ ...opts, entrypoints: [`${root}web/media-encoder.ts`], format: "esm", splitting: false });
if (!encoder.success) throw new AggregateError(encoder.logs, "media encoder build failed");
await Bun.write(`${root}dist/studio-modules/v1/media-encoder.js`, await encoder.outputs[0]!.text());
// The MCP app's code and CSS for the /app page (src/app-page.ts) keep the assets' default caching (max-age=0,
// must-revalidate, ETag), like /app.js: a 304 when unchanged. CORS too, so a host's iframe without allow-same-origin
// (opaque origin) can still import the module.
await Bun.write(`${root}dist/_headers`, `/studio-modules/*\n  Access-Control-Allow-Origin: *\n  Cache-Control: no-cache\n${APP_ASSETS_PATH}*\n  Access-Control-Allow-Origin: *\n`);

const mcp = await Bun.build({ ...opts, entrypoints: [`${root}web/mcp-app.tsx`] });
if (!mcp.success) throw new AggregateError(mcp.logs, "mcp app build failed");
const js = (await mcp.outputs[0]!.text()).replace(/<\/script/gi, "<\\/script");
// The MCP app is one file: fonts fall back to the system font there (no font files in the sandboxed iframe).
const mcpCss = css.replace(/@font-face\{[^}]*\}/g, "");
const template = await Bun.file(`${root}web/mcp.html`).text();
// The resource (ui://sites/editor, a srcdoc page with no origin) stays one self-contained file.
// GET /app (src/app-page.ts) serves the same page with the CSS and the code as files: cached by the browser and, for
// the script, by V8's code cache, which an inline script never gets. The same js and css as the resource.
// Fixed names, not content hashes: a name missing from a deploy would get the SPA fallback (index.html), and during a
// rollout a shell from one version may reach the files of the other; with fixed names it still gets working code.
const { bundle: html, shell } = mcpAppPages(template, js, mcpCss);
await Bun.write(`${root}dist-mcp/index.html`, html);
await Bun.write(`${root}dist${APP_JS_PATH}`, js);
await Bun.write(`${root}dist${APP_CSS_PATH}`, mcpCss);
// Only the /app shell gets the analytics key: the srcdoc resource has no origin of its own and runs inside the host.
await Bun.write(`${root}dist-mcp/app.html`, withAnalyticsMeta(shell, analytics));
console.log(
  `${analytics ? "analytics on · " : ""}dist/app.js ${(web.outputs[0]!.size / 1024).toFixed(0)} KB · app.css ${(css.length / 1024).toFixed(0)} KB · dist-mcp/index.html ${(html.length / 1024).toFixed(0)} KB · dist-mcp/app.html ${(shell.length / 1024).toFixed(1)} KB + ${APP_JS_PATH} ${(js.length / 1024).toFixed(0)} KB + ${APP_CSS_PATH} ${(mcpCss.length / 1024).toFixed(0)} KB`,
);
