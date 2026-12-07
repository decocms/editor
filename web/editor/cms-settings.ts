// The site's CMS settings: the well-known saved block `CMS` of the built-in type `cms-settings` (@decocms/blocks).
// The fields and defaults follow the SDK's telemetrySection/analyticsSection and Studio's Settings page.
export const CMS_SETTINGS_BLOCK = "CMS";
export const CMS_SETTINGS_TYPE = "cms-settings";

export const FIELDS = {
  "telemetry.enabled": { kind: "boolean", default: true },
  "telemetry.metrics": { kind: "boolean", default: true },
  "telemetry.errorSampleRate": { kind: "rate", default: 0.05 },
  "telemetry.traceSampleRate": { kind: "rate", default: 0 },
  "analytics.enabled": { kind: "boolean", default: true },
  "analytics.collector": { kind: "url", default: "" },
} as const;
export type FieldId = keyof typeof FIELDS;
export type FieldValue = boolean | number | string;

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const split = (id: FieldId) => id.split(".") as [string, string];

function isPlain(id: FieldId, v: unknown): v is FieldValue {
  const k = FIELDS[id].kind;
  return k === "boolean" ? typeof v === "boolean" : k === "rate" ? typeof v === "number" && Number.isFinite(v) : typeof v === "string";
}

/** A field as the block holds it, its default when absent, or null when it isn't a plain value (variants). */
export function readField(block: unknown, id: FieldId): { value: FieldValue; isDefault: boolean } | null {
  const [section, key] = split(id);
  const s = isRecord(block) ? block[section] : undefined;
  if (s !== undefined && s !== null && (!isRecord(s) || typeof s.__resolveType === "string")) return null;
  const v = isRecord(s) ? s[key] : undefined;
  if (v === undefined || v === null) return { value: FIELDS[id].default, isDefault: true };
  return isPlain(id, v) ? { value: v, isDefault: false } : null;
}

/** The block with a field set (`undefined` removes it); every other key kept. A missing block is created with its type. */
export function withField(block: unknown, id: FieldId, value: FieldValue | undefined): Record<string, unknown> {
  const [section, key] = split(id);
  const b = isRecord(block) ? block : {};
  const s = { ...(isRecord(b[section]) ? (b[section] as Record<string, unknown>) : {}) };
  if (value === undefined) delete s[key];
  else s[key] = value;
  const next: Record<string, unknown> = { ...b, __resolveType: CMS_SETTINGS_TYPE, [section]: s };
  if (Object.keys(s).length === 0) delete next[section];
  return next;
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

/** Empty (the default collector) or an http(s) URL. */
export function isCollectorUrl(text: string): boolean {
  const s = text.trim();
  if (!s) return true;
  try {
    return ["http:", "https:"].includes(new URL(s).protocol);
  } catch {
    return false;
  }
}
