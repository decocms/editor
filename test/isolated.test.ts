// Runs the suites of test/isolated in a process of their own. They draw the whole editor, and React and Radix keep state
// for the DOM they first load with, so they would change the result of other DOM tests in the same process.
import { expect, test } from "bun:test";

const root = new URL("..", import.meta.url).pathname;

for (const file of new Bun.Glob("test/isolated/*.tsx").scanSync(root)) {
  test(
    file,
    async () => {
      const run = Bun.spawn([process.execPath, "test", "--isolate", `./${file}`], { cwd: root, stdout: "pipe", stderr: "pipe" });
      const [out, err, code] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited]);
      if (code !== 0) console.error(out + err);
      expect(code).toBe(0);
      expect(err).toContain("\n 0 fail");
    },
    120_000,
  );
}
