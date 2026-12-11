/**
 * The value of the shared DateTimePicker: the same strings a native
 * `<input type="date">` ("2027-12-20") or `<input type="datetime-local">`
 * ("2027-12-20T09:00") would hold, read and written in the browser's clock.
 * Callers keep converting to and from their saved shape (ISO with offset,
 * UTC midnight, …) exactly as they did with the native inputs.
 */

const pad = (n: number) => String(n).padStart(2, "0");

const VALUE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?)?$/;

/** The day (local midnight) and "HH:mm" of a picker value; `null` when empty or unreadable. */
export function parsePickerValue(value: string): { date: Date; time: string } | null {
  const m = VALUE_RE.exec(value.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi] = m;
  const date = new Date(Number(y), Number(mo) - 1, Number(d));
  // Reject rollovers such as 2027-02-31.
  if (date.getFullYear() !== Number(y) || date.getMonth() !== Number(mo) - 1 || date.getDate() !== Number(d)) return null;
  if (h !== undefined && (Number(h) > 23 || Number(mi) > 59)) return null;
  return { date, time: h === undefined ? "00:00" : `${h}:${mi}` };
}

/** A picker value from a day and, for a date-time picker, an "HH:mm" time. */
export function formatPickerValue(date: Date, time: string | null): string {
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  if (time === null) return day;
  return `${day}T${/^\d{2}:\d{2}$/.test(time) ? time : "00:00"}`;
}

/** The picker value after picking a day: keeps the current time (midnight when there is none). */
export function pickDay(current: string, day: Date, withTime: boolean): string {
  if (!withTime) return formatPickerValue(day, null);
  return formatPickerValue(day, parsePickerValue(current)?.time ?? "00:00");
}

/** The picker value after changing the time: keeps the day (today when there is none). Empty time keeps the value. */
export function pickTime(current: string, time: string, today = new Date()): string {
  if (!/^\d{2}:\d{2}$/.test(time)) return current;
  const day = parsePickerValue(current)?.date ?? today;
  return formatPickerValue(day, time);
}

/**
 * The button text of a picker value: a short date ("14 Dec 2026", in the browser's locale) and, for a date-time, the
 * "HH:mm" apart, so a narrow button can cut the date and still show the time.
 */
export function pickerLabel(value: string, withTime: boolean, locale?: string): { date: string; time: string | null } | null {
  const p = parsePickerValue(value);
  if (!p) return null;
  return { date: p.date.toLocaleDateString(locale, { day: "numeric", month: "short", year: "numeric" }), time: withTime ? p.time : null };
}
