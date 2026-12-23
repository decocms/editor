// The command of the local editor: the local backend (src/local.ts) for a person who has no clone of this repository.
// `bun run build:local` compiles it into one executable that carries the built app (scripts/build-local.ts). It reads
// the site folder from the arguments, checks what the editor needs, finds a free port and opens the browser.
// `bun src/local-cli.ts <site folder>` runs the same command from the source, with `dist/` on disk.
import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { LOCAL_ORG, type LocalConfig, localApp } from "./local";

/** The built app inside the executable: one file with every file of `dist/`, and where each one is in it. */
export interface Embedded {
  version: string;
  /** The path of the pack file (inside the executable). */
  pack: string;
  /** Path (`/app.js`) to the first byte and the byte after the last. */
  index: Record<string, [start: number, end: number]>;
}

export interface Options {
  site: string | null;
  previewUrl: string;
  port: number;
  previewMode: LocalConfig["previewMode"];
  open: boolean;
  help: boolean;
  version: boolean;
}

/** An error of the person's set-up. The command prints the message and the steps to fix it, without a stack. */
export class CliError extends Error {
  constructor(
    message: string,
    readonly fix: string[] = [],
  ) {
    super(message);
  }
}

export const NAME = "deco-editor-local";
export const HELP = `${NAME}: edit the content of a deco site from its folder on this computer.

Usage:
  ${NAME} [site folder] [options]

The site folder is the git checkout of the site (it has .deco/blocks).
Without it, the command uses the current folder.

Options:
  --site <folder>    The site folder (the same as the first argument).
  --preview <url>    The dev server of the site. Default: http://localhost:8000
  --port <number>    The port of the editor. Default: 8799 (the next free one if it is in use).
  --no-open          Do not open the browser.
  --help, --version

Before you start: run the dev server of the site (deno task dev) in the site folder.
The editor writes the files in .deco/blocks. Commit and push with your git tool.`;

export function parseArgs(argv: string[], env: Record<string, string | undefined>): Options {
  const flags: Record<string, string> = {};
  const rest: string[] = [];
  let open = true;
  let help = false;
  let version = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const [name, inline] = arg.startsWith("--") && arg.includes("=") ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)] : [arg, undefined];
    if (name === "--help" || name === "-h") help = true;
    else if (name === "--version" || name === "-v") version = true;
    else if (name === "--no-open") open = false;
    else if (name === "--site" || name === "--preview" || name === "--port") {
      const value = inline ?? argv[++i];
      if (!value || (inline === undefined && value.startsWith("--"))) throw new CliError(`${name} needs a value.`);
      flags[name] = value;
    } else if (arg.startsWith("-") && arg !== "-") throw new CliError(`Unknown option: ${arg}`);
    else rest.push(arg);
  }
  if (rest.length > 1) throw new CliError(`Give one site folder. If the path has spaces, put it in quotes: ${NAME} "${rest.join(" ")}"`);
  if (rest.length && flags["--site"]) throw new CliError("Give the site folder one time: as the first argument or with --site.");

  let preview: URL;
  try {
    preview = new URL(flags["--preview"] || env.EDITOR_PREVIEW_URL || "http://localhost:8000");
  } catch {
    throw new CliError("--preview must be an address such as http://localhost:8000.");
  }
  if (preview.protocol !== "http:" && preview.protocol !== "https:") throw new CliError("--preview must be an http(s) address.");
  const port = Number(flags["--port"] || env.EDITOR_PORT || 8799);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new CliError("--port must be a port number (1 to 65535).");
  const mode = env.EDITOR_PREVIEW_MODE || "auto";
  if (mode !== "auto" && mode !== "draft" && mode !== "reload") throw new CliError("EDITOR_PREVIEW_MODE must be auto, draft or reload.");
  return { site: rest[0] ?? flags["--site"] ?? env.EDITOR_SITE_DIR ?? null, previewUrl: preview.origin, port, previewMode: mode, open, help, version };
}

const isDir = (path: string) => stat(path).then((s) => s.isDirectory(), () => false);
const run = (cmd: string, args: string[], cwd?: string) => new Promise<boolean>((done) => execFile(cmd, args, { cwd }, (err) => done(!err)));

/** The site folder to edit: the one the person gave, else the current folder when it is a site. */
export async function findSite(given: string | null, cwd: string): Promise<string> {
  const dir = resolve(cwd, given ?? ".");
  if (await isDir(join(dir, ".deco", "blocks"))) return dir;
  if (given === null)
    throw new CliError(`The current folder is not a deco site: ${dir} has no .deco/blocks folder.`, [
      `Give the folder of the site: ${NAME} /path/to/site`,
      "Or go to the folder of the site first (cd /path/to/site) and run the command again.",
    ]);
  if (!(await isDir(dir))) throw new CliError(`The folder does not exist: ${dir}`, ["Check the path. If it has spaces, put it in quotes."]);
  throw new CliError(`${dir} has no .deco/blocks folder.`, [
    "Give the top folder of the site's git checkout (the one that has deno.json and .deco).",
    "The local editor works with legacy deco sites (Fresh/Deno) that keep their content in .deco/blocks.",
  ]);
}

async function checkGit(siteDir: string) {
  if (!Bun.which("git"))
    throw new CliError("The git command was not found on the PATH.", [
      "The editor uses git to know what changed. Install it from https://git-scm.com/downloads",
      process.platform === "win32" ? "Then open a new terminal window and run the command again." : "On macOS you can also run: xcode-select --install",
    ]);
  if (!(await run("git", ["rev-parse", "--git-dir"], siteDir)))
    throw new CliError(`${siteDir} is not a git repository.`, ["Give the folder that you cloned with git (git clone <address of the site's repository>)."]);
}

const inUse = (e: unknown) => (e as { code?: string } | null)?.code === "EADDRINUSE";

/** Starts the server on the port of the config, or on the next free one (10 tries). Loopback only, on both families. */
export function listen(config: LocalConfig, tries = 10) {
  for (let port = config.port; port < config.port + tries && port <= 65535; port++) {
    const { app, site } = localApp({ ...config, port });
    const servers: Array<{ stop(force?: boolean): unknown }> = [];
    try {
      servers.push(Bun.serve({ hostname: "127.0.0.1", port, fetch: app.fetch, idleTimeout: 120 }));
      try {
        servers.push(Bun.serve({ hostname: "::1", port, fetch: app.fetch, idleTimeout: 120 }));
      } catch (e) {
        // A machine without IPv6 is fine. A port that another program has on IPv6 is not: `localhost` can go there.
        if (inUse(e)) throw e;
      }
      return { port, site, stop: () => servers.forEach((s) => s.stop(true)) };
    } catch (e) {
      for (const s of servers) s.stop(true);
      if (!inUse(e)) throw e;
    }
  }
  throw new CliError(`The ports ${config.port} to ${config.port + tries - 1} are in use.`, ["Close the other copies of the editor, or give a free port: --port 8900"]);
}

/** If the dev server of the site answers. `slow`: the port accepts the request but gave no answer in time. */
async function reach(previewUrl: string): Promise<"up" | "slow" | "down"> {
  try {
    const res = await fetch(`${previewUrl}/favicon.ico`, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(5000) });
    await res.body?.cancel().catch(() => {});
    return "up";
  } catch (e) {
    return (e as Error | null)?.name === "TimeoutError" ? "slow" : "down";
  }
}

function openBrowser(url: string) {
  const [cmd, args] =
    process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", url]] : ["xdg-open", [url]];
  execFile(cmd as string, args as string[], () => {}); // if no browser opens, the address is on the screen
}

export async function main(embedded?: Embedded, argv = process.argv.slice(2), env: Record<string, string | undefined> = process.env) {
  try {
    const options = parseArgs(argv, env);
    const version = `${NAME} ${embedded?.version ?? "dev"} (${process.platform}-${process.arch})`;
    if (options.help) return console.log(HELP);
    if (options.version) return console.log(version);

    const siteDir = await findSite(options.site, process.cwd());
    await checkGit(siteDir);
    const distDir = resolve(new URL("../dist", import.meta.url).pathname);
    if (!embedded && !(await stat(join(distDir, "index.html")).then((s) => s.isFile(), () => false))) throw new CliError("dist/ is missing.", ["Run `bun run build` first."]);
    const pack = embedded && Bun.file(embedded.pack);
    const assets = pack && new Map(Object.entries(embedded.index).map(([path, [start, end]]) => [path, pack.slice(start, end)]));

    const { port, site } = listen({ siteDir, previewUrl: options.previewUrl, port: options.port, previewMode: options.previewMode, distDir, assets });
    const url = `http://localhost:${port}/${LOCAL_ORG}/${site}`;
    const preview = await reach(options.previewUrl);
    const lines = [
      "",
      `deco Editor (local) · ${version}`,
      "",
      `  Editor:   ${url}`,
      `  Site:     ${siteDir}`,
      `  Preview:  ${options.previewUrl}${preview === "up" ? "" : preview === "slow" ? "  (no answer in 5 s; it can be starting)" : "  (NOT RUNNING)"}`,
      "",
    ];
    if (port !== options.port) lines.push(`  The port ${options.port} is in use (another copy of the editor?). This one uses ${port}.`, "");
    if (preview === "down")
      lines.push(
        `  The dev server of the site does not answer at ${options.previewUrl}.`,
        "  The editor needs it for the preview and for the forms. To start it:",
        `    1. Open a second terminal window in ${siteDir}`,
        "    2. Run: deno task dev",
        "    3. Wait until it shows the address, then reload the editor page.",
        "  If the dev server uses another address, start the editor with --preview <url>.",
        "",
      );
    lines.push(
      options.open ? "  The browser opens now. If it does not, open the Editor address above." : "  Open the Editor address above in the browser.",
      "  The editor writes the files in .deco/blocks. Commit and push with your git tool.",
      "  To stop: press Ctrl+C in this window.",
      "",
    );
    console.log(lines.join("\n"));
    if (options.open) openBrowser(url);
  } catch (e) {
    if (!(e instanceof CliError)) throw e;
    console.error(`\nError: ${e.message}\n${e.fix.map((line) => `  - ${line}\n`).join("")}\nRun ${NAME} --help to see the options.`);
    // A window that Windows opened for this command (double click) closes at exit: keep the message on the screen.
    if (embedded && process.platform === "win32" && process.stdin.isTTY) {
      console.error("\nPress Enter to close.");
      for await (const _ of console) break;
    }
    process.exit(1);
  }
}

if (import.meta.main) await main();
