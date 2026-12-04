// The editor opens a draft with one request (schema, index, changes), and revalidates the schema and the index it
// already holds with ifNoneMatch instead of downloading them again.
import { expect, test } from "bun:test";
import { CmsClient } from "../web/editor/cms";

test("boot: one batch; the second boot sends ifNoneMatch and reuses the copies on notModified", async () => {
  const calls: Array<Array<{ id: number; method: string; params: Record<string, unknown> }>> = [];
  const index = { notModified: false, revision: "r1", resolvedRef: "x", entries: { Home: { version: "v" } }, draft: {} };
  const client = new CmsClient(async (_m, _p, body) => {
    const b = body as Array<{ id: number; method: string; params: Record<string, unknown> }>;
    calls.push(b);
    const first = calls.length === 1;
    return {
      status: 200,
      body: b.map((c) => ({
        jsonrpc: "2.0",
        id: c.id,
        result:
          c.method === "schema.get"
            ? first
              ? { notModified: false, version: "s1", schema: { manifest: {} } }
              : { notModified: true, version: "s1" }
            : c.method === "cms.index"
              ? first
                ? index
                : { notModified: true, revision: "r1" }
              : { revision: "c", changes: {} },
      })),
    };
  }, "o/s");
  const a = await client.boot("d1");
  expect(calls[0]!.map((c) => c.method)).toEqual(["schema.get", "cms.index", "changes.list"]);
  expect(calls[0]!.map((c) => c.params)).toEqual([{}, {}, {}]);
  const b = await client.boot("d1");
  expect(calls).toHaveLength(2);
  expect(calls[1]!.map((c) => c.params)).toEqual([{ ifNoneMatch: "s1" }, { ifNoneMatch: "r1" }, {}]);
  expect(b.schema).toEqual(a.schema);
  expect(b.index).toEqual(a.index);
});

test("cmsClient: one client per site, so a boot started with the page script is the editor's boot", async () => {
  const { cmsClient } = await import("../web/editor/cms");
  let calls = 0;
  const transport = async (_m: string, _p: string, body?: unknown) => {
    calls++;
    const b = body as Array<{ id: number; method: string }>;
    return { status: 200, body: b.map((c) => ({ jsonrpc: "2.0", id: c.id, result: c.method === "schema.get" ? { version: "s", schema: null } : { revision: "r", entries: {}, changes: {} } })) };
  };
  const page = cmsClient(transport, "o/shared");
  page.prefetchBoot("d1");
  const editor = cmsClient(async () => ({ status: 500, body: null }), "o/shared");
  expect(editor).toBe(page);
  await editor.boot("d1");
  expect(calls).toBe(1);
});
