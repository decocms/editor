import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot, useDom } from "./dom";
import { MonitorProvider, MonitorTabs, type MonitorTransport } from "../web/editor/monitor";

useDom();
let root: Root | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  document.body.innerHTML = "";
});

describe("the refresh button of Monitoring", () => {
  test("asks for a fresh answer; opening the tab does not", async () => {
    const queries: Array<Record<string, string>> = [];
    const call: MonitorTransport = async (_path, query) => (queries.push(query), { status: 200, body: { available: true, data: null } });
    const el = document.body.appendChild(document.createElement("div"));
    root = createRoot(el);
    await act(async () => root!.render(<MonitorProvider call={call}><MonitorTabs /></MonitorProvider>));
    const opened = queries.splice(0);
    expect(opened.length).toBeGreaterThan(0);
    expect(opened.some((q) => "fresh" in q)).toBe(false);
    await act(async () => el.querySelector<HTMLButtonElement>('button[aria-label="Refresh"]')!.click());
    expect(queries).toEqual(opened.map((q) => ({ ...q, fresh: "1" })));
  });
});
