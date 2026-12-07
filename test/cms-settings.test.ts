import { expect, test } from "bun:test";
import { percentToRate, rateToPercent, readRate, withRate } from "../web/editor/cms-settings";

test("missing block reads the defaults and is created on save", () => {
  expect(readRate(undefined, "errorSampleRate")).toEqual({ value: 0.05, isDefault: true });
  expect(readRate(undefined, "traceSampleRate")).toEqual({ value: 0, isDefault: true });
  expect(withRate(undefined, "errorSampleRate", 0.2)).toEqual({ __resolveType: "cms-settings", telemetry: { errorSampleRate: 0.2 } });
});

test("saving keeps the rest of the block", () => {
  const b = { __resolveType: "cms-settings", analytics: { enabled: false }, telemetry: { enabled: true, traceSampleRate: 0.1 } };
  expect(withRate(b, "errorSampleRate", 0.01)).toEqual({ ...b, telemetry: { enabled: true, traceSampleRate: 0.1, errorSampleRate: 0.01 } });
  expect(readRate(b, "traceSampleRate")).toEqual({ value: 0.1, isDefault: false });
});

test("variants are read-only", () => {
  expect(readRate({ telemetry: { __resolveType: "multivariate" } }, "errorSampleRate")).toBeNull();
  expect(readRate({ telemetry: { errorSampleRate: { __resolveType: "x" } } }, "errorSampleRate")).toBeNull();
});

test("percent conversion", () => {
  expect(rateToPercent(0.05)).toBe(5);
  expect(percentToRate("2,5")).toBe(0.025);
  expect(percentToRate("101")).toBeNull();
  expect(percentToRate("")).toBeNull();
});
