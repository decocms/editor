// The shared DateTimePicker's values: the strings a native date / datetime-local input held, so every caller keeps
// its saved shape (ISO with offset for campaigns, UTC midnight for date fields, an instant for date-time fields).
import { describe, expect, test } from "bun:test";
import { formatPickerValue, parsePickerValue, pickDay, pickerLabel, pickTime } from "../web/ui/lib/date-time-value";
import { isoToLocalInput, localInputToIso, windowFromInputs } from "../web/studio/components/sections-editor/named-rule-picker";
import { dateInputToIso, dateTimeInputToIso, isoToDateInput, isoToDateTimeInput } from "../web/studio/components/sections-editor/fields/string-field";

describe("picker value", () => {
  test("parses date and date-time values in the local clock", () => {
    const p = parsePickerValue("2027-12-20T09:05")!;
    expect([p.date.getFullYear(), p.date.getMonth(), p.date.getDate(), p.date.getHours()]).toEqual([2027, 11, 20, 0]);
    expect(p.time).toBe("09:05");
    expect(parsePickerValue("2027-12-20")!.time).toBe("00:00");
    expect(parsePickerValue("2027-12-20T09:05:30")!.time).toBe("09:05");
  });
  test("refuses empty, garbage and rolled-over values", () => {
    for (const v of ["", "soon", "2027-02-31", "2027-13-01", "2027-12-20T24:00", "2027-12-20T10:60"]) expect(parsePickerValue(v)).toBeNull();
  });
  test("formats a day with or without a time", () => {
    const d = new Date(2027, 0, 5);
    expect(formatPickerValue(d, null)).toBe("2027-01-05");
    expect(formatPickerValue(d, "07:30")).toBe("2027-01-05T07:30");
    expect(formatPickerValue(d, "bad")).toBe("2027-01-05T00:00");
  });
  test("picking a day keeps the time; picking a time keeps the day", () => {
    expect(pickDay("2027-12-20T09:00", new Date(2027, 11, 24), true)).toBe("2027-12-24T09:00");
    expect(pickDay("", new Date(2027, 11, 24), true)).toBe("2027-12-24T00:00");
    expect(pickDay("2027-12-20", new Date(2027, 11, 24), false)).toBe("2027-12-24");
    expect(pickTime("2027-12-20T09:00", "18:45")).toBe("2027-12-20T18:45");
    expect(pickTime("", "18:45", new Date(2027, 0, 2))).toBe("2027-01-02T18:45");
    expect(pickTime("2027-12-20T09:00", "")).toBe("2027-12-20T09:00");
  });
});

describe("button label", () => {
  test("a short date with the time apart, so a narrow button keeps the time", () => {
    expect(pickerLabel("2026-12-14T09:30", true, "en-GB")).toEqual({ date: "14 Dec 2026", time: "09:30" });
    expect(pickerLabel("2026-12-14T09:30", true, "en-US")).toEqual({ date: "Dec 14, 2026", time: "09:30" });
    expect(pickerLabel("2026-12-14", false, "en-GB")).toEqual({ date: "14 Dec 2026", time: null });
    expect(pickerLabel("", true)).toBeNull();
  });
});

describe("campaign windows round-trip through the picker", () => {
  test("ISO with offset ↔ picker value", () => {
    const iso = localInputToIso("2027-12-20T09:00")!;
    expect(iso).toMatch(/^2027-12-20T09:00:00[+-]\d{2}:\d{2}$/);
    expect(isoToLocalInput(iso)).toBe("2027-12-20T09:00");
    expect(localInputToIso(pickTime("2027-12-20T09:00", "10:30"))).toMatch(/^2027-12-20T10:30:00/);
    expect(localInputToIso("")).toBeNull();
    // On the way to 2026.
    for (const y of ["0002", "0020", "0202"]) expect(localInputToIso(`${y}-12-26T00:00`)).toBeNull();
  });
  test("an end before the start is refused", () => {
    expect(windowFromInputs("2027-12-20T09:00", "2027-12-20T08:00")).toEqual({ problem: "end-before-start" });
    expect("window" in windowFromInputs("2027-12-20T09:00", "2027-12-21T09:00")).toBe(true);
  });
});

describe("string field date formats", () => {
  test("format date stays a UTC-midnight ISO", () => {
    expect(isoToDateInput("2027-12-20T00:00:00.000Z")).toBe("2027-12-20");
    expect(dateInputToIso(pickDay("", new Date(2027, 11, 20), false))).toBe("2027-12-20T00:00:00.000Z");
    expect(dateInputToIso("")).toBe("");
  });
  test("format date-time stays an instant", () => {
    const iso = dateTimeInputToIso("2027-12-20T09:00");
    expect(new Date(iso).getTime()).toBe(new Date(2027, 11, 20, 9, 0).getTime());
    expect(isoToDateTimeInput(iso)).toBe("2027-12-20T09:00");
  });
});
