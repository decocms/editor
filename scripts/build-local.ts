// Builds the local editor (src/local-cli.ts) into one executable for each target, in out/local/ (not in git).
// The executable carries Bun and the built app: every file of dist/ (fonts and Monaco too) goes into one pack file
// that `bun build --compile` embeds. Run `bun run build` first (`bun run build:local` does).
// `bun scripts/build-local.ts darwin-arm64 windows-x64` builds only those targets.
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const dist = join(root, "dist");
const out = join(root, "out", "local");
const work = join(out, ".build");
const TARGETS = ["darwin-arm64", "darwin-x64", "windows-x64", "linux-x64"];
const targets = process.argv.slice(2).length ? process.argv.slice(2) : TARGETS;
for (const t of targets) if (!TARGETS.includes(t)) throw new Error(`Unknown target ${t}. Known: ${TARGETS.join(", ")}`);

if (!(await stat(join(dist, "index.html")).then((s) => s.isFile(), () => false))) throw new Error("dist/ is missing. Run `bun run build` first.");
const version = Bun.spawnSync(["git", "rev-parse", "--short", "HEAD"], { cwd: root }).stdout.toString().trim() || "unknown";

// The pack: the files of dist/ one after the other. `_headers` is for Workers assets only.
const files = (await readdir(dist, { recursive: true, withFileTypes: true }))
  .filter((e) => e.isFile() && e.name !== "_headers")
  .map((e) => join(e.parentPath, e.name))
  .sort();
const index: Record<string, [number, number]> = {};
const chunks: ArrayBuffer[] = [];
let size = 0;
for (const file of files) {
  const bytes = await Bun.file(file).arrayBuffer();
  index[`/${relative(dist, file).split(sep).join("/")}`] = [size, size + bytes.byteLength];
  chunks.push(bytes);
  size += bytes.byteLength;
}
await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });
await Bun.write(join(work, "assets.pack"), new Blob(chunks));
await Bun.write(
  join(work, "entry.ts"),
  `import pack from "./assets.pack" with { type: "file" };
import { main } from ${JSON.stringify(join(root, "src", "local-cli.ts"))};
await main({ version: ${JSON.stringify(version)}, pack, index: ${JSON.stringify(index)} });
`,
);
console.log(`pack: ${files.length} files, ${(size / 1024 / 1024).toFixed(1)} MB`);

for (const target of targets) {
  const outfile = join(out, `deco-editor-local-${target}${target.startsWith("windows") ? ".exe" : ""}`);
  await rm(outfile, { force: true });
  const build = Bun.spawnSync(["bun", "build", "--compile", "--minify", `--target=bun-${target}`, join(work, "entry.ts"), "--outfile", outfile], {
    cwd: work,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (build.exitCode !== 0) throw new Error(`bun build --compile failed for ${target}:\n${build.stdout.toString()}${build.stderr.toString()}`);
  // Bun changes the file after it signs it, so `codesign -v` refuses the result. Sign it again, ad hoc: macOS on Apple
  // silicon does not start a file with a bad signature that came from a download.
  if (target.startsWith("darwin")) {
    if (process.platform !== "darwin") console.warn(`${target}: not signed again (codesign needs macOS). The file can fail to start.`);
    else {
      const sign = Bun.spawnSync(["codesign", "--force", "--sign", "-", outfile], { stderr: "pipe" });
      if (sign.exitCode !== 0) throw new Error(`codesign failed for ${target}:\n${sign.stderr.toString()}`);
    }
  }
  console.log(`${relative(root, outfile)} ${((await stat(outfile)).size / 1024 / 1024).toFixed(1)} MB`);
}
await rm(work, { recursive: true, force: true });
