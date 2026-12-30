// Monitoring on a phone (web/editor/monitor.tsx, monitor-viz.tsx): four numbers, the chart, and the pages as rows that
// open in the drawer, with the way to their logs.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot, useDom } from "./dom";
import { buttonNamed, click, FakeCms, longMeta, tick } from "./editor-harness";
import { SECTIONS } from "../web/editor";
import type { CmsClient } from "../web/editor/cms";
import { FocusFrame, FocusProvider } from "../web/editor/focus";
import { MonitorProvider, MonitorTabs, type MonitorTransport } from "../web/editor/monitor";
import { roundTicks } from "../web/editor/monitor-viz";
import { EditorProvider } from "../web/editor/store";

useDom();
let root: Root | null = null;
// The charts at their last frame: their animations do not end in this DOM.
const media = globalThis.matchMedia;
beforeAll(() => void (globalThis.matchMedia = ((q: string) => ({ matches: q.includes("reduced-motion"), addEventListener() {}, removeEventListener() {} })) as unknown as typeof media));
afterAll(() => void (globalThis.matchMedia = media));
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const H = 3600_000;
const T = Date.parse("2026-12-29T00:00:00Z");
const period = { requests: 120_000, errors5xx: 30, errorRate: 0.0003, p50Ms: 40, p95Ms: 210, cacheHitRate: null };
const stat = (route: string, page: string, requests: number, p95Ms: number) => ({ route, page, requests, p95Ms, p50Ms: 40, errors5xx: 1, errors4xx: 0, errorRate: 0.001, cacheHitRate: null, series: [] });
const DATA: Record<string, unknown> = {
  summary: { current: period, previous: { ...period, requests: 100_000 } },
  timeline: Array.from({ length: 24 }, (_, i) => ({ t: T + i * H, requests: 1000 + i * 260, "2xx": 900, "3xx": 0, "4xx": 40, "5xx": i % 5, p95Ms: 200 })),
  releases: [
    { release: "aaaaaaa1", firstSeenMs: T + 5 * H },
    { release: "bbbbbbb1", firstSeenMs: T + 5.2 * H },
  ],
  "site/pages": { pages: [stat("/", "Home", 42_000, 180), stat("/:slug/p", "", 31_800, 900), stat("/sale", "Winter sale", 900, 240)] },
};
async function show(answer: (path: string, view?: string) => unknown = (path, view) => DATA[view ?? path] ?? [], phone = true) {
  const asked: Array<Record<string, string>> = [];
  const call: MonitorTransport = async (path, query) => {
    asked.push({ path, ...query });
    const a = await answer(path, query.view);
    if (a instanceof Error) throw a;
    return path.endsWith("events") ? { status: 200, body: { total: 0, histogram: [], events: [], nextCursor: null } } : { status: 200, body: { available: true, data: a } };
  };
  const client = { ...new FakeCms({}, longMeta(1)).client(), releases: async () => ({ live: null, revisions: [], nextCursor: null }) } as unknown as CmsClient;
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root!.render(
      <EditorProvider org="acme" site="shop" client={client} person="ana@example.com" userId="ana" canWrite={false}>
        <FocusProvider on={phone}>
          <FocusFrame sections={SECTIONS} section="monitoring" onSection={() => {}} site={{ title: "Acme store", org: "Acme" }}>
            <MonitorProvider call={call}>
              <MonitorTabs />
            </MonitorProvider>
          </FocusFrame>
        </FocusProvider>
      </EditorProvider>,
    ),
  );
  for (let i = 0; i < 6; i++) await tick();
  return asked;
}
const front = () => document.querySelector<HTMLElement>("[data-pill] [data-front]");
const inFront = (name: string) => [...front()!.querySelectorAll("button")].find((b) => b.textContent === name)!;
const rows = () => [...document.querySelectorAll('section[aria-label="Pages"] button[aria-label]')].map((b) => b.getAttribute("aria-label")!).filter((l) => l.includes("/"));

describe("the overview of a phone", () => {
  test("has four numbers with their change, before the chart; a number that is not known is a dash", async () => {
    await show();
    const text = [...document.querySelectorAll("[data-numbers] > div")].map((d) => d.textContent);
    expect(text).toEqual(["Requests120k▲ 20%  better vs the period before", "Errors (5xx)0.03%same vs the period before", "p95210 mssame vs the period before", "Cache hit–"]);
    expect(document.querySelector("table")).toBeNull();
  });
  test("a page is a row; the order is asked in the drawer, and the row shows the number it is ordered by", async () => {
    await show();
    expect(rows()).toEqual(["Home, /, Requests: 42k", "/:slug/p, Requests: 32k", "Winter sale, /sale, Requests: 900"]);
    await click(buttonNamed("Sort by: Requests"));
    await tick();
    await click(inFront("p95"));
    await tick(20);
    expect(rows()).toEqual(["/:slug/p, p95: 900 ms", "Winter sale, /sale, p95: 240 ms", "Home, /, p95: 180 ms"]);
    await click(buttonNamed("Sort by: p95"));
    await tick();
    await click(inFront("Path"));
    await tick(20);
    expect(rows().map((r) => r.replace(/, Requests.*/, ""))).toEqual(["Home, /", "/:slug/p", "Winter sale, /sale"]);
  });
  test("a page opens in the drawer; Close gives the focus back; See logs opens its logs", async () => {
    const asked = await show();
    const row = buttonNamed("/:slug/p, Requests: 32k")!;
    await click(row);
    await tick();
    expect(front()!.querySelector("dl")!.textContent).toBe("Requests32kErrors (5xx)0.10%p5040 msp95900 ms");
    await click(inFront("Close"));
    await tick(20);
    expect([front(), document.activeElement === row]).toEqual([null, true]);
    await click(row);
    await tick();
    await click(inFront("See logs"));
    for (let i = 0; i < 4; i++) await tick();
    expect(asked.at(-1)).toMatchObject({ path: "site/route-events", route: "/:slug/p", range: "24h" });
    expect(front()).toBeNull();
    expect(buttonNamed("Clear filter: /:slug/p")).not.toBeNull();
  });
  test("more than 20 pages wait behind a button", async () => {
    const pages = Array.from({ length: 30 }, (_, i) => stat(`/p-${i}`, "", 100 - i, 1));
    await show((path, view) => (path === "site/pages" ? { pages } : DATA[view ?? path] ?? []));
    expect(rows().length).toBe(20);
    await click([...document.querySelectorAll("button")].find((b) => b.textContent === "Show 10 more")!);
    expect(rows().length).toBe(30);
  });
  test("the 5xx show first, alone; the 4xx come with a tap", async () => {
    await show();
    const bars = (color: string) => document.querySelectorAll(`[data-errors] rect[fill="var(--${color})"]`).length;
    const button = [...document.querySelectorAll("button")].find((b) => b.textContent === "4xx errors")!;
    expect([bars("destructive") > 0, bars("warning"), button.getAttribute("aria-pressed")]).toEqual([true, 0, "false"]);
    await click(button);
    expect([bars("warning"), button.getAttribute("aria-pressed")]).toEqual([24, "true"]);
  });
  test("releases that are close open together in the drawer", async () => {
    await show();
    await click([...document.querySelectorAll("button")].find((b) => b.getAttribute("aria-label")?.startsWith("2 releases"))!);
    await tick();
    expect(front()!.querySelectorAll("li").length).toBe(2);
    expect(front()!.textContent).toContain("aaaaaaa");
  });
  test("nothing in the period, and a read that failed, are said in the page", async () => {
    await show((path, view) => (view === "summary" ? { current: { ...period, requests: 0 }, previous: period } : path === "site/pages" ? { pages: [] } : []));
    expect(document.body.textContent).toContain("No requests in this period.");
    await act(async () => root!.unmount());
    const asked = await show(() => new Error("no answer"));
    expect(document.body.textContent).toContain("Couldn't load the monitoring");
    const n = asked.length;
    await click(buttonNamed("Retry"));
    expect(asked.length).toBeGreaterThan(n);
  });
  test("what is there stays while it is read again, and when that read fails; the open page has the new numbers", async () => {
    const pages = Array.from({ length: 30 }, (_, i) => stat(`/p-${i}`, "", 100 - i, 100 + i));
    let answer: "ok" | "wait" | "fail" = "ok";
    let open_gate = () => {};
    const asked = await show((path, view) => {
      if (answer === "wait") return new Promise((r) => (open_gate = () => r({ pages: pages.map((p) => ({ ...p, requests: p.requests + 7000 })) })));
      if (answer === "fail") return new Error("no answer");
      return path === "site/pages" ? { pages } : (DATA[view ?? path] ?? []);
    });
    await click(buttonNamed("Sort by: Requests"));
    await tick();
    await click(inFront("p95"));
    await click([...document.querySelectorAll("button")].find((b) => b.textContent === "Show 10 more")!);
    await click(buttonNamed("/p-29, p95: 129 ms"));
    await tick();
    const same = () => [front()?.getAttribute("aria-label"), rows().length, !!buttonNamed("Sort by: p95"), document.querySelectorAll("[data-skeleton]").length];
    const kept = ["/p-29", 30, true, 0] as const;
    for (const next of ["wait", "fail"] as const) {
      answer = next;
      const n = asked.length;
      await click(buttonNamed("Refresh"));
      await tick();
      expect(asked.length).toBeGreaterThan(n);
      expect(same()).toEqual([...kept]);
      if (next === "wait") {
        await act(async () => open_gate());
        await tick();
        expect(front()!.querySelector("dl")!.textContent).toContain("Requests7.1k");
      }
    }
  });
  test("another period starts again from its skeleton", async () => {
    let wait = false;
    await show((path, view) => (wait ? new Promise(() => {}) : (DATA[view ?? path] ?? [])));
    wait = true;
    await click(buttonNamed("Time range: Last 24 hours"));
    await tick();
    await click([...front()!.querySelectorAll("button")].find((b) => b.textContent === "Last 7 days")!);
    await tick();
    expect(document.querySelectorAll('[data-skeleton="pages"]').length).toBe(1);
    expect(rows()).toEqual([]);
  });
  test("a high 5xx or p95 says so in its row and in the drawer, whatever the order", async () => {
    await show((path, view) => (path === "site/pages" ? { pages: [{ ...stat("/a", "", 9, 3000), errorRate: 0.01 }, { ...stat("/b", "", 8, 200), errorRate: 0 }] } : (DATA[view ?? path] ?? [])));
    expect(rows()).toEqual(["/a, Requests: 9, Errors (5xx) 1.00%, high, p95 3.00 s, very high", "/b, Requests: 8"]);
    await click(buttonNamed(rows()[0]!));
    await tick();
    expect(front()!.querySelector("dl")!.textContent).toBe("Requests9Errors (5xx)1.00% highp5040 msp953.00 s very high");
  });
  test("the end of the chart is now only when its last point is", async () => {
    await show();
    expect(document.body.textContent).not.toContain("now");
    await act(async () => root!.unmount());
    const now = Date.now();
    await show((path, view) => (view === "timeline" ? (DATA.timeline as object[]).map((p, i) => ({ ...p, t: now - (23 - i) * H - H / 2 })) : (DATA[view ?? path] ?? [])));
    expect([...document.querySelectorAll("span")].some((s) => s.textContent === "now")).toBe(true);
  });
  test("7 days is the longest period: an empty one does not ask for more", async () => {
    await show((path, view) => (view === "summary" ? { current: { ...period, requests: 0 }, previous: period } : path === "site/pages" ? { pages: [] } : []));
    expect(document.body.textContent).toContain("Try a longer period");
    await click(buttonNamed("Time range: Last 24 hours"));
    await tick();
    await click([...front()!.querySelectorAll("button")].find((b) => b.textContent === "Last 7 days")!);
    for (let i = 0; i < 4; i++) await tick();
    expect(document.body.textContent).toContain("No requests in this period.");
    expect(document.body.textContent).not.toContain("Try a longer period");
  });
  test("a wide screen keeps its table and its totals", async () => {
    await show(undefined, false);
    expect(document.querySelectorAll("table tbody tr").length).toBe(3);
    expect(document.querySelector("[data-numbers]")).toBeNull();
  });
});

test("the marks of the axis are round, and at most four", () => {
  expect([7400, 400_000, 0].map(roundTicks)).toEqual([[2000, 4000, 6000], [100_000, 200_000, 300_000, 400_000], []]);
  // Not one mark alone.
  expect(roundTicks(88_000)).toEqual([25_000, 50_000, 75_000]);
  // With little traffic, no "1, 1, 2, 2".
  expect([1, 2, 5, 9, 11].map(roundTicks)).toEqual([[1], [1, 2], [2, 4], [3, 6, 9], [3, 6, 9]]);
});
