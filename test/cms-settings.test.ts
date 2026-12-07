import { expect, test } from "bun:test";
import { isCollectorUrl, percentToRate, rateToPercent, readField, withField } from "../web/editor/cms-settings";

test("missing block reads the defaults and is created on save", () => {
  expect(readField(undefined, "telemetry.errorSampleRate")).toEqual({ value: 0.05, isDefault: true });
  expect(readField(undefined, "telemetry.traceSampleRate")).toEqual({ value: 0, isDefault: true });
  expect(readField(undefined, "telemetry.enabled")).toEqual({ value: true, isDefault: true });
  expect(readField(undefined, "analytics.collector")).toEqual({ value: "", isDefault: true });
  expect(withField(undefined, "telemetry.errorSampleRate", 0.2)).toEqual({ __resolveType: "cms-settings", telemetry: { errorSampleRate: 0.2 } });
});

test("saving keeps the rest of the block", () => {
  const b = { __resolveType: "cms-settings", analytics: { enabled: false }, telemetry: { enabled: true, traceSampleRate: 0.1 } };
  expect(withField(b, "telemetry.metrics", false)).toEqual({ ...b, telemetry: { enabled: true, traceSampleRate: 0.1, metrics: false } });
  expect(readField(b, "analytics.enabled")).toEqual({ value: false, isDefault: false });
});

test("removing a field drops an emptied section", () => {
  const b = { __resolveType: "cms-settings", analytics: { collector: "https://x.test" } };
  expect(withField(b, "analytics.collector", undefined)).toEqual({ __resolveType: "cms-settings" });
});

test("variants and other kinds are read-only", () => {
  expect(readField({ telemetry: { __resolveType: "multivariate" } }, "telemetry.errorSampleRate")).toBeNull();
  expect(readField({ telemetry: { errorSampleRate: { __resolveType: "x" } } }, "telemetry.errorSampleRate")).toBeNull();
  expect(readField({ analytics: { enabled: "yes" } }, "analytics.enabled")).toBeNull();
});

test("conversions", () => {
  expect(rateToPercent(0.05)).toBe(5);
  expect(percentToRate("2,5")).toBe(0.025);
  expect(percentToRate("101")).toBeNull();
  expect(isCollectorUrl("")).toBe(true);
  expect(isCollectorUrl("https://c.test/events")).toBe(true);
  expect(isCollectorUrl("ftp://x")).toBe(false);
});
