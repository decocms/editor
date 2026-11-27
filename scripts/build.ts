// Builds the standalone SPA into dist/ (served by Workers assets) and the MCP app into one self-contained
// dist-mcp/index.html (imported by the Worker as text and served as ui://sites/editor).
import { mkdir, rm } from "node:fs/promises";

const root = new URL("..", import.meta.url).pathname;
const opts = { target: "browser" as const, minify: true, define: { "process.env.NODE_ENV": '"production"' } };

await rm(`${root}dist`, { recursive: true, force: true });
await mkdir(`${root}dist`, { recursive: true });
await mkdir(`${root}dist-mcp`, { recursive: true });

const web = await Bun.build({ ...opts, entrypoints: [`${root}web/standalone.tsx`], outdir: `${root}dist`, naming: "app.js" });
if (!web.success) throw new AggregateError(web.logs, "standalone build failed");
const css = await Bun.file(`${root}web/styles.css`).text();
await Bun.write(`${root}dist/app.css`, css);
await Bun.write(`${root}dist/index.html`, Bun.file(`${root}web/index.html`));

const mcp = await Bun.build({ ...opts, entrypoints: [`${root}web/mcp-app.tsx`] });
if (!mcp.success) throw new AggregateError(mcp.logs, "mcp app build failed");
const js = (await mcp.outputs[0]!.text()).replace(/<\/script/gi, "<\\/script");
const html = (await Bun.file(`${root}web/mcp.html`).text())
  .replace("<!-- CSS -->", () => css)
  .replace("<!-- APP -->", () => `<script type="module">${js}</script>`);
await Bun.write(`${root}dist-mcp/index.html`, html);
console.log(`dist/app.js ${(web.outputs[0]!.size / 1024).toFixed(0)} KB · dist-mcp/index.html ${(html.length / 1024).toFixed(0)} KB`);
