import { describe, expect, test } from "bun:test";
import { healthLevel, mapCapped, nextCampaign, peopleOf, personOf, siteStatus, type Answer, type StatusReads } from "../src/site-status";

const NOW = Date.parse("2026-12-07T12:00:00Z");
const ok = (body: unknown): Answer => ({ status: 200, body });

function reads(over: Partial<Record<string, (args: Record<string, unknown>) => Answer | Promise<Answer>>> = {}): StatusReads & { calls: string[] } {
  const calls: string[] = [];
  const base: Record<string, (args: Record<string, unknown>) => Answer | Promise<Answer>> = {
    list_drafts: () =>
      ok({
        drafts: [
          { name: "old", createdBy: "bia@x.com", createdAt: "2026-12-01T00:00:00Z" },
          { name: "new", createdBy: "ana@x.com", createdAt: "2026-12-06T00:00:00Z" },
        ],
      }),
    list_releases: () =>
      ok({
        live: "r2",
        revisions: [
          { id: "r2", status: "current", author: "gimenes@x.com", date: "2026-12-05T10:00:00Z" },
          { id: "r1", status: "listed", author: "x", date: "2026-11-01T00:00:00Z" },
        ],
      }),
    content_rpc: (a) => {
      const changes = a.draft === "new" ? { home: {}, footer: {} } : {};
      const results: unknown[] = [{ result: { revision: "x", changes } }];
      if ((a.calls as unknown[]).length > 1)
        results.push({ result: { blocks: { campaigns: { __resolveType: "calendar", bf: { start: "2026-12-08T09:00:00Z" }, past: { start: "2026-12-01T00:00:00Z" } } } } });
      return ok({ results });
    },
    "site/data": () => ok({ current: { requests: 1000, errorRate: 0.001, p95Ms: 420 } }),
    ...over,
  };
  return {
    calls,
    tool: async (name, args) => {
      calls.push(`${name}:${String(args.draft ?? "")}`);
      return base[name]!(args);
    },
    monitor: async (path, query) => {
      calls.push(`${path}:${query.range}`);
      return base[path]!(query);
    },
  };
}

describe("site status", () => {
  test("reads drafts, the live release, health and the next campaign", async () => {
    const r = reads();
    const s = await siteStatus("shop", r, NOW);
    expect(s).toEqual({
      site: "shop",
      draft: { changes: 2, by: [{ name: null, email: "ana@x.com", image: null }] },
      published: { at: "2026-12-05T10:00:00Z", by: { name: null, email: "gimenes@x.com", image: null } },
      health: { level: "ok", availability: 0.999, p95Ms: 420, requests: 1000 },
      next: { name: "bf", at: "2026-12-08T09:00:00Z" },
      activityAt: "2026-12-06T00:00:00Z",
    });
    expect(r.calls).toContain("site/data:24h");
  });

  test("a part that fails or is refused is null; the rest still shows", async () => {
    const s = await siteStatus(
      "shop",
      reads({
        list_drafts: () => ({ status: 403, body: { error: "forbidden" } }),
        "site/data": () => {
          throw new Error("down");
        },
      }),
      NOW,
    );
    expect(s.draft).toBeNull();
    expect(s.next).toBeNull();
    expect(s.health).toBeNull();
    expect(s.published?.by?.email).toBe("gimenes@x.com");
    expect(s.activityAt).toBe("2026-12-05T10:00:00Z");
  });

  test("no traffic is no health; no drafts is no draft line", async () => {
    const s = await siteStatus("shop", reads({ list_drafts: () => ok({ drafts: [] }), "site/data": () => ok({ current: { requests: 0, errorRate: 0 } }) }), NOW);
    expect(s.health).toBeNull();
    expect(s.draft).toBeNull();
  });

  test("authors given as Studio user ids are named from the org's members, read once; unknown ids are never shown", async () => {
    let memberReads = 0;
    const members = peopleOf({
      members: [
        { userId: "usr_ana", user: { id: "usr_ana", name: "Ana Lima", email: "ana@x.com" } },
        { userId: "usr_gim", user: { id: "usr_gim", name: "", email: "gimenes@x.com", image: "https://img/g.png" } },
      ],
    });
    const people = async () => (memberReads++, members);
    const r = reads({
      list_drafts: () =>
        ok({
          drafts: [
            { name: "new", createdBy: "usr_ana", createdAt: "2026-12-06T00:00:00Z" },
            { name: "old", createdBy: "usr_ghost", createdAt: "2026-12-01T00:00:00Z" },
          ],
        }),
      content_rpc: (a) => ok({ results: [{ result: { changes: { home: {} } } }, { result: { blocks: {} } }].slice(0, (a.calls as unknown[]).length) }),
      list_releases: () => ok({ live: "r2", revisions: [{ id: "r2", status: "current", author: "usr_gim", date: "2026-12-05T10:00:00Z" }] }),
    });
    const s = await siteStatus("shop", r, NOW, people);
    expect(s.published?.by).toEqual({ name: null, email: "gimenes@x.com", image: "https://img/g.png" });
    expect(s.draft).toEqual({ changes: 2, by: [{ name: "Ana Lima", email: "ana@x.com", image: null }] });
    expect(JSON.stringify(s)).not.toContain("usr_");
    expect(personOf("usr_ghost", members)).toBeNull();
    expect(personOf("ana@x.com", members)?.name).toBe("Ana Lima");
    expect(memberReads).toBe(1);
  });

  test("health levels", () => {
    expect(healthLevel(0, 300)).toBe("ok");
    expect(healthLevel(0.02, 300)).toBe("warn");
    expect(healthLevel(0, 2000)).toBe("warn");
    expect(healthLevel(0.06, null)).toBe("bad");
  });

  test("next campaign skips past, invalid and meta keys", () => {
    expect(nextCampaign({ __resolveType: "calendar", a: { start: "bad" }, b: { start: "2026-12-10T00:00:00Z" }, c: { start: "2026-12-09T00:00:00Z" } }, NOW)).toEqual({
      name: "c",
      at: "2026-12-09T00:00:00Z",
    });
    expect(nextCampaign(null, NOW)).toBeNull();
  });

  test("mapCapped keeps order and the cap", async () => {
    let running = 0;
    let peak = 0;
    const out = await mapCapped([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      peak = Math.max(peak, ++running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
      return n * 2;
    });
    expect(out).toEqual([2, 4, 6, 8, 10, 12, 14]);
    expect(peak).toBe(3);
  });
});

describe("GET /api/:org/sites/status", async () => {
  const { Hono } = await import("hono");
  const { api } = await import("../src/api");
  const app = new Hono().route("/api", api);
  const env = { SESSION_SECRET: "s", STUDIO_ORIGIN: "https://studio.test" } as never;
  test("refuses a missing, wrong or too long site list before reading anything", async () => {
    for (const q of ["", "?sites=", "?sites=Bad_Slug", `?sites=${Array.from({ length: 61 }, (_, i) => `s${i}`).join(",")}`]) {
      expect((await app.request(`https://editor.test/api/acme/sites/status${q}`, {}, env)).status).toBe(400);
    }
  });
  test("needs a session", async () => {
    expect((await app.request("https://editor.test/api/acme/sites/status?sites=a,b", {}, env)).status).toBe(401);
  });
});
