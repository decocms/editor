import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AVAILABILITY_QUERY, availability, checkAvailability, MonitorProvider, MonitorTabs, type MonitorTransport } from "../web/editor/monitor";

describe("monitoring availability", () => {
  test("no telemetry is off, with the setup empty state", () => {
    expect(availability(200, { available: true, view: "summary", data: null, reason: "no_telemetry" })).toEqual({ kind: "off", title: expect.stringContaining("No telemetry"), setup: true });
    expect(availability(200, { available: true, data: null, reason: "server_metric_missing" }).kind).toBe("off");
  });
  test("plan, unavailable and access answers are off", () => {
    expect(availability(403, { code: "feature_not_in_plan" })).toMatchObject({ kind: "off", setup: true });
    expect(availability(200, { available: false, reason: "no-source" })).toMatchObject({ kind: "off", setup: true });
    expect(availability(403, {})).toMatchObject({ kind: "off", setup: false });
  });
  test("data, or only no requests in the period, is on", () => {
    expect(availability(200, { available: true, data: { current: {}, previous: {} } })).toEqual({ kind: "on" });
    expect(availability(200, { available: true, data: null, reason: "no_requests" })).toEqual({ kind: "on" });
  });
  test("one request per site, shared by every caller", async () => {
    const calls: unknown[] = [];
    const call: MonitorTransport = async (path, query) => (calls.push([path, query]), { status: 200, body: { available: true, data: {} } });
    const [a, b] = await Promise.all([checkAvailability(call), checkAvailability(call)]);
    await checkAvailability(call);
    expect(a).toEqual({ kind: "on" });
    expect(b).toBe(a);
    expect(calls).toEqual([["site/data", { ...AVAILABILITY_QUERY }]]);
  });
  test("off is asked again later; a transport failure lets the tabs show their errors", async () => {
    let n = 0;
    const off: MonitorTransport = async (path) => (n++, path === "site/data" ? { status: 200, body: { available: true, data: null, reason: "no_telemetry" } } : { status: 200, body: { available: false, reason: "no-source" } });
    expect((await checkAvailability(off)).kind).toBe("off");
    await Promise.resolve();
    await checkAvailability(off);
    expect(n).toBe(4);
    expect(await checkAvailability(async () => Promise.reject(new Error("net")))).toEqual({ kind: "on" });
  });

  test("an audience source opens Traffic even when server metrics are missing", async () => {
    for (const reason of ["no_telemetry", "server_metric_missing"]) {
      const calls: unknown[] = [];
      const call: MonitorTransport = async (path, query) => {
        calls.push([path, query]);
        return path === "site/data" ? { status: 200, body: { available: true, data: null, reason } } : { status: 200, body: { available: true, data: { summary: { visitors: 1, pageviews: 2 } } } };
      };
      const [a, b] = await Promise.all([checkAvailability(call), checkAvailability(call)]);
      expect(a).toMatchObject({ kind: "audience-only", title: expect.any(String) });
      expect(b).toBe(a);
      expect(calls).toEqual([["site/data", { ...AVAILABILITY_QUERY }], ["audience", { ...AVAILABILITY_QUERY }]]);
      await checkAvailability(call);
      expect(calls).toHaveLength(4);
    }
  });

  test("a missing audience source keeps the telemetry setup state", async () => {
    const call: MonitorTransport = async (path) => path === "site/data" ? { status: 200, body: { available: true, data: null, reason: "no_telemetry" } } : { status: 200, body: { available: false, reason: "no-source" } };
    expect(await checkAvailability(call)).toMatchObject({ kind: "off", setup: true, title: expect.stringContaining("No telemetry") });
  });

  test("a plan or access denial must not probe the audience source", async () => {
    for (const denied of [{ status: 403, body: { code: "feature_not_in_plan" } }, { status: 403, body: {} }, { status: 404, body: {} }, { status: 401, body: {} }]) {
      const calls: string[] = [];
      const call: MonitorTransport = async (path) => (calls.push(path), denied);
      expect(await checkAvailability(call)).toEqual(availability(denied.status, denied.body));
      expect(calls).toEqual(["site/data"]);
    }
  });

  test("a plan or access denial from the independent audience source keeps the refusal", async () => {
    for (const denied of [{ status: 403, body: { code: "feature_not_in_plan" } }, { status: 403, body: {} }]) {
      const call: MonitorTransport = async (path) => path === "site/data" ? { status: 200, body: { available: true, data: null, reason: "no_telemetry" } } : denied;
      expect(await checkAvailability(call)).toEqual(availability(denied.status, denied.body));
    }
  });

  test("partial setup keeps Traffic and shows the telemetry setup prompt", () => {
    const call: MonitorTransport = async () => ({ status: 200, body: {} });
    const html = renderToStaticMarkup(<MonitorProvider call={call}><MonitorTabs telemetrySetup="No telemetry yet" /></MonitorProvider>);
    expect(html).toContain('data-skeleton="audience"');
    expect(html).toContain("No telemetry yet");
    expect(html).toContain("Copy prompt");
    expect(html).toContain("Traffic");
    expect(html).not.toContain("Requests &amp; errors");
  });

  test("while the check runs: header and Overview skeletons, every control inert, no spinner", () => {
    const html = renderToStaticMarkup(<MonitorTabs pending />);
    expect(html).toContain("Monitoring");
    for (const t of ["Requests &amp; errors", "Pages", "Runtime", "Overview", "Logs", "Traffic"]) expect(html).toContain(t);
    for (const t of ["Traffic &amp; releases", "Errors by section / loader", ">Errors<"]) expect(html).not.toContain(t);
    expect(html).toContain('aria-busy="true"');
    expect(html).not.toContain("animate-spin");
    const buttons = html.match(/<button[^>]*>/g) ?? [];
    expect(buttons.length).toBeGreaterThanOrEqual(7);
    for (const b of buttons) expect(b).toContain("disabled");
  });
});
