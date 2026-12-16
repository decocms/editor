import { DateTimePicker } from "@decocms/ui/components/date-time-picker.tsx";
import { Input } from "@decocms/ui/components/input.tsx";
import { Textarea } from "@decocms/ui/components/textarea.tsx";
import { useT } from "@/i18n/use-t.ts";
import type { FieldProps } from "./field-props";
import { FieldLabel } from "./field-label";
import { RichTextField } from "./rich-text-field";
import { useInherited } from "./inherited-value";

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * The picker's value is the string a native date / datetime-local input would
 * hold. Deco persists ISO 8601 strings, so we convert at the edges.
 */
export function isoToDateInput(iso: string): string {
  if (!iso) return "";
  const datePart = iso.slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(datePart)) return datePart;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

export function dateInputToIso(dateValue: string): string {
  if (!dateValue) return "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateValue)) return "";
  return `${dateValue}T00:00:00.000Z`;
}

export function isoToDateTimeInput(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function dateTimeInputToIso(localValue: string): string {
  if (!localValue) return "";
  const d = new Date(localValue);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString();
}

/**
 * The shared DateTimePicker over an ISO string: date-only fields keep their
 * UTC-midnight ISO, date-times their instant, as before.
 */
type DatePickerInputProps = Readonly<{
  id: string;
  withTime: boolean;
  value: string;
  onChange: (iso: string) => void;
  calendarLabel?: string;
}>;

function DatePickerInput({
  id,
  withTime,
  value,
  onChange,
  calendarLabel,
}: DatePickerInputProps) {
  return (
    <DateTimePicker
      id={id}
      withTime={withTime}
      value={withTime ? isoToDateTimeInput(value) : isoToDateInput(value)}
      onChange={(next) =>
        onChange(withTime ? dateTimeInputToIso(next) : dateInputToIso(next))
      }
      aria-label={calendarLabel}
    />
  );
}

export function StringField({
  schema,
  value,
  onChange,
  path,
  label,
  sandbox,
}: FieldProps) {
  const t = useT();
  const strValue = typeof value === "string" ? value : "";
  // Editor: an empty field shows the value it inherits (page SEO), never saved.
  const inherited = useInherited(path, value);
  const placeholder = typeof inherited === "string" ? inherited : undefined;
  const format = schema.format;

  if (
    format === "rich-text" ||
    format === "rich-text-inline" ||
    format === "html"
  ) {
    return (
      <RichTextField
        schema={schema}
        value={value}
        onChange={onChange}
        path={path}
        label={label}
        sandbox={sandbox}
        inline={format === "rich-text-inline"}
      />
    );
  }

  if (format === "textarea" || format === "markdown") {
    return (
      <div className="space-y-2">
        <FieldLabel
          htmlFor={path}
          label={label}
          description={schema.description}
          virtualMcpId={sandbox?.virtualMcpId}
        />
        <Textarea
          id={path}
          value={strValue}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          rows={4}
        />
      </div>
    );
  }

  // "date-time" is JSON Schema canonical; "datetime" is a common variant.
  const isDateTime = format === "date-time" || format === "datetime";
  if (format === "date" || isDateTime) {
    return (
      <div className="space-y-2">
        <FieldLabel
          htmlFor={path}
          label={label}
          description={schema.description}
          virtualMcpId={sandbox?.virtualMcpId}
        />
        <DatePickerInput
          id={path}
          withTime={isDateTime}
          value={strValue}
          onChange={onChange}
          calendarLabel={t("sectionsEditor.stringField.openCalendar")}
        />
      </div>
    );
  }

  // "color" is the format emitted by @decocms/start's schema generator for the
  // `Color` widget alias; "color-input" is our own alias. Accept both.
  if (format === "color-input" || format === "color") {
    return (
      <div className="space-y-2">
        <FieldLabel
          htmlFor={path}
          label={label}
          description={schema.description}
          virtualMcpId={sandbox?.virtualMcpId}
        />
        <div className="flex items-center gap-2">
          <input
            type="color"
            value={strValue || "#000000"}
            onChange={(e) => onChange(e.target.value)}
            className="h-10 w-10 cursor-pointer rounded-lg border border-border bg-background p-1"
          />
          <Input
            id={path}
            value={strValue}
            onChange={(e) => onChange(e.target.value)}
            placeholder="#000000"
            className="h-10 flex-1"
          />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <FieldLabel
        htmlFor={path}
        label={label}
        description={schema.description}
        virtualMcpId={sandbox?.virtualMcpId}
      />
      <Input
        id={path}
        type={format === "url" ? "url" : "text"}
        value={strValue}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="h-10"
      />
    </div>
  );
}
