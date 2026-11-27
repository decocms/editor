// A JSX conditional that lost its braces (`withPreview ? (` on its own line) renders as visible text and still type
// checks. This test fails on that shape in the UI files.
import { expect, test } from "bun:test";
import { Glob } from "bun";

test("no bare conditionals rendered as JSX text", async () => {
  const bad: string[] = [];
  for await (const file of new Glob("web/**/*.tsx").scan(".")) {
    if (file.includes("/studio/") || file.includes("/ui/")) continue; // vendored from Studio
    const lines = (await Bun.file(file).text()).split("\n");
    lines.forEach((line, i) => {
      if (/^\s+[!a-zA-Z_.]+\s*(\?|&&)\s*\($/.test(line) && /^\s*<\/?[a-zA-Z]|^\s*\)\}?$/.test(lines[i - 1] ?? "")) bad.push(`${file}:${i + 1}`);
    });
  }
  expect(bad).toEqual([]);
});
