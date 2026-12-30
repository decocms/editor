// A test that takes too long fails alone (test/dom.ts): it does not go on in the tests after it.
import { expect, test } from "bun:test";

test("a test that timed out does not break the next one", async () => {
  const run = Bun.spawn([process.execPath, "test", "--timeout", "300", "./test/fixtures/timed-out.tsx"], { cwd: `${import.meta.dir}/..`, stderr: "pipe", stdout: "pipe" });
  const said = await new Response(run.stderr).text();
  expect(said).toContain("(fail) too slow");
  expect(said).toContain("1 pass");
  expect(said).toContain("1 fail");
}, 20_000);
