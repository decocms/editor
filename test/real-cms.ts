// A CmsClient over the hosted CMS's real save code (src/cms/studio: the protocol handler, the route's dispatcher and
// the R2 conditional writes), kept in memory: what the editor's store sends is checked as in production.
import { createContentHandler } from "@decocms/blocks-npm/protocol/server";
import { applyNamesOf, dispatchCmsRpc } from "../src/cms/studio/cms-rpc";
import { createCmsStorage } from "../src/cms/studio/cms-storage";
import { newDraftSlug } from "../src/cms/studio/delivery-store";
import { CmsClient, type CmsTransport } from "../web/editor/cms";
import { seedRelease } from "./cms/cms-test-helpers";
import { memoryDeliveryStore } from "./cms/hosted-test-helpers";

const SITE = "acme";
const R1 = "fe6c5e0d97ff-0193a1f2-6800-7c3e-9d2a-4b8e1f0c7a55";

export async function realCms(blocks: Record<string, unknown>) {
  const delivery = memoryDeliveryStore();
  const slug = newDraftSlug();
  await seedRelease(delivery.store, SITE, R1, blocks as Record<string, Record<string, unknown>>);
  let clock = 1793800000;
  const draft = { name: "ana-1", slug: "ana-1", createdBy: "ana", via: "editor", createdAt: "2026-01-01T00:00:00Z", previewUrl: null, etag: null, pointer: null };
  /** One JSON-RPC body through the route, as `who`. */
  const rpc = async (body: unknown, who: string) => {
    const storage = createCmsStorage({ store: delivery.store, site: SITE, slug, userId: who, via: "studio", applyNames: applyNamesOf(body), now: () => clock++ });
    const handler = createContentHandler(storage, { maxCommitAttempts: 1, bodyCacheBytes: 0 });
    const request = new Request("http://x/rpc", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return (await dispatchCmsRpc(storage, handler, request, body, () => {}, async () => draft)).json();
  };
  /** Set by a test: runs before each answer of `content_rpc` reaches the editor (a slow network, someone saving meanwhile). */
  const hooks: { beforeAnswer?: (calls: Array<{ method: string; params?: unknown }>) => Promise<void> | void; offline?: boolean } = {};
  const transport = (who: string): CmsTransport => async (tool, args) => {
    await new Promise((r) => setTimeout(r, 1));
    if (hooks.offline && who === "usr_ana") throw new TypeError("Failed to fetch");
    if (tool === "list_drafts") return { status: 200, body: { drafts: [draft] } };
    if (tool === "get_draft") return { status: 200, body: draft };
    if (tool !== "content_rpc") return { status: 404, body: { error: `no ${tool}` } };
    const calls = (args as { calls: Array<{ method: string; params?: unknown }> }).calls;
    const answers = (await rpc(calls.map((c, i) => ({ jsonrpc: "2.0", id: i + 1, method: c.method, params: c.params ?? {} })), who)) as unknown[];
    await hooks.beforeAnswer?.(calls);
    return { status: 200, body: { results: answers } };
  };
  const other = new CmsClient(transport("usr_bia"));
  return {
    hooks,
    transport,
    client: (who = "usr_ana") => new CmsClient(transport(who)),
    /** The block as the draft has it now. */
    body: async (name: string) => (await other.blocks("ana-1", [name])).blocks[name],
    /** Someone else (usr_bia) saves `body`, guarded by the draft's version now, as another editor would. */
    saveAsOther: async (name: string, change: (body: Record<string, unknown>) => Record<string, unknown>) => {
      const idx = await other.index("ana-1");
      const cur = (await other.blocks("ana-1", [name])).blocks[name] as Record<string, unknown>;
      const d = idx.draft[name];
      await other.apply("ana-1", { set: { [name]: change(structuredClone(cur)) }, ifMatch: { [name]: d ? d.version : null } });
    },
    deleteAsOther: async (name: string) => {
      const idx = await other.index("ana-1");
      const d = idx.draft[name];
      await other.apply("ana-1", { delete: [name], ifMatch: { [name]: d ? d.version : null } });
    },
  };
}
