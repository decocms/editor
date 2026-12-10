import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AVAILABILITY_QUERY, availability, checkAvailability, MonitorTabs, type MonitorTransport } from "../web/editor/monitor";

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
    const off: MonitorTransport = async () => (n++, { status: 200, body: { available: true, data: null, reason: "no_telemetry" } });
    expect((await checkAvailability(off)).kind).toBe("off");
    await Promise.resolve();
    await checkAvailability(off);
    expect(n).toBe(2);
    expect(await checkAvailability(async () => Promise.reject(new Error("net")))).toEqual({ kind: "on" });
  });

  test("while the check runs: header and Overview skeletons, every control inert, no spinner", () => {
    const html = renderToStaticMarkup(<MonitorTabs pending />);
    expect(html).toContain("Monitoring");
    for (const t of ["Requests &amp; erros", "Pages", "Runtime", "Overview", "Logs", "Tráfego"]) expect(html).toContain(t);
    for (const t of ["Traffic &amp; releases", "Errors by section / loader", ">Errors<"]) expect(html).not.toContain(t);
    expect(html).toContain('aria-busy="true"');
    expect(html).not.toContain("animate-spin");
    const buttons = html.match(/<button[^>]*>/g) ?? [];
    expect(buttons.length).toBeGreaterThanOrEqual(7);
    for (const b of buttons) expect(b).toContain("disabled");
  });
});
