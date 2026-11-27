// Builds the standalone SPA into dist/ (served by Workers assets) and the MCP app into one self-contained
// dist-mcp/index.html (imported by the Worker as text and served as ui://sites/editor).
// CSS: Tailwind 4 over web/app.css, which imports deco Studio's design system (web/ui, vendored).
import { cp, mkdir, rm } from "node:fs/promises";

const root = new URL("..", import.meta.url).pathname;
const opts = { target: "browser" as const, minify: true, define: { "process.env.NODE_ENV": '"production"' } };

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
await Bun.write(`${root}dist/index.html`, Bun.file(`${root}web/index.html`));

const mcp = await Bun.build({ ...opts, entrypoints: [`${root}web/mcp-app.tsx`] });
if (!mcp.success) throw new AggregateError(mcp.logs, "mcp app build failed");
const js = (await mcp.outputs[0]!.text()).replace(/<\/script/gi, "<\\/script");
// The MCP app is one file: fonts fall back to the system font there (no font files in the sandboxed iframe).
const html = (await Bun.file(`${root}web/mcp.html`).text())
  .replace("<!-- CSS -->", () => css.replace(/@font-face\{[^}]*\}/g, ""))
  .replace("<!-- APP -->", () => `<script type="module">${js}</script>`);
await Bun.write(`${root}dist-mcp/index.html`, html);
console.log(`dist/app.js ${(web.outputs[0]!.size / 1024).toFixed(0)} KB · app.css ${(css.length / 1024).toFixed(0)} KB · dist-mcp/index.html ${(html.length / 1024).toFixed(0)} KB`);
