// The site's CMS settings: the well-known saved block `CMS` of the built-in type `cms-settings` (@decocms/blocks).
// Studio edits it in its content Settings page; the editor edits its telemetry sample rates here.
export const CMS_SETTINGS_BLOCK = "CMS";
export const CMS_SETTINGS_TYPE = "cms-settings";

/** What @decocms/blocks uses when the block saves no rate (TELEMETRY_DEFAULTS). */
export const RATE_DEFAULTS = { errorSampleRate: 0.05, traceSampleRate: 0 } as const;
export type RateField = keyof typeof RATE_DEFAULTS;

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** A rate as the block holds it: a number, its default when absent, or null when it isn't a plain number (variants). */
export function readRate(block: unknown, field: RateField): { value: number; isDefault: boolean } | null {
  const t = isRecord(block) ? block.telemetry : undefined;
  if (t !== undefined && t !== null && (!isRecord(t) || typeof t.__resolveType === "string")) return null;
  const v = isRecord(t) ? t[field] : undefined;
  if (v === undefined || v === null) return { value: RATE_DEFAULTS[field], isDefault: true };
  return typeof v === "number" && Number.isFinite(v) ? { value: v, isDefault: false } : null;
}

/** The block with a rate set; every other key kept. A missing block is created with its type. */
export function withRate(block: unknown, field: RateField, rate: number): Record<string, unknown> {
  const b = isRecord(block) ? block : {};
  const t = isRecord(b.telemetry) ? b.telemetry : {};
  return { ...b, __resolveType: CMS_SETTINGS_TYPE, telemetry: { ...t, [field]: rate } };
}

/** 0.05 → 5. */
export const rateToPercent = (rate: number) => Number((rate * 100).toFixed(4));

/** "5" → 0.05; null unless a number from 0 to 100. */
export function percentToRate(text: string): number | null {
  const s = text.trim().replace(",", ".");
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 && n <= 100 ? Number((n / 100).toFixed(6)) : null;
}
