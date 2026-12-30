"use client";

import { localeTag, tr } from "@/i18n/use-t.ts";
import { useState } from "react";
import { Calendar as CalendarIcon, XClose } from "@untitledui/icons";
import { Button } from "./button.tsx";
import { Calendar } from "./calendar.tsx";
import { Input } from "./input.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "./popover.tsx";
import { cn } from "../lib/utils.ts";
import { parsePickerValue, pickDay, pickTime, pickerLabel } from "../lib/date-time-value.ts";

export type DateTimePickerProps = Readonly<{
  /** "YYYY-MM-DD" (date) or "YYYY-MM-DDTHH:mm" (date-time), in the browser's clock; "" for no value. */
  value: string;
  onChange: (value: string) => void;
  /** Adds a time input under the calendar. */
  withTime?: boolean;
  id?: string;
  placeholder?: string;
  /** Shows a clear button when there is a value. */
  clearable?: boolean;
  disabled?: boolean;
  invalid?: boolean;
  size?: "default" | "sm";
  className?: string;
  "aria-label"?: string;
  /** Portal target, for a picker inside a dialog or another popover. */
  container?: HTMLElement | null;
}>;

/**
 * The one date / date-time picker of the editor: a button showing the value,
 * opening the Calendar in a popover, with a time input for date-times. The
 * value is the string a native date or datetime-local input would hold.
 */
export function DateTimePicker({
  value,
  onChange,
  withTime = false,
  id,
  placeholder,
  clearable = true,
  disabled,
  invalid,
  size = "default",
  className,
  "aria-label": ariaLabel,
  container,
}: DateTimePickerProps) {
  const [open, setOpen] = useState(false);
  const parsed = parsePickerValue(value);
  const shown = pickerLabel(value, withTime, localeTag());
  const label = shown
    ? [shown.date, shown.time].filter(Boolean).join(", ")
    : (placeholder ?? (withTime ? tr("ui.pickADateAndTime") : tr("ui.pickADate")));
  return (
    <div data-slot="date-time-picker" className={cn("flex min-w-0 items-center gap-1", className)}>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            id={id}
            type="button"
            variant="outline"
            disabled={disabled}
            aria-label={ariaLabel ? `${ariaLabel}: ${parsed ? label : tr("ui.notSet")}` : undefined}
            aria-invalid={invalid || undefined}
            title={shown ? label : undefined}
            className={cn(
              "min-w-0 flex-1 justify-start gap-2 font-normal tabular-nums max-[640px]:min-h-11",
              size === "sm" ? "h-8 px-2.5 text-xs" : "h-[var(--studio-control-height,2.25rem)]",
              !parsed && "text-muted-foreground",
              invalid && "border-destructive text-destructive",
            )}
          >
            <CalendarIcon className="size-4 shrink-0 opacity-70" />
            {shown ? (
              <>
                {/* Only the date gives way when the button is narrow: the time stays readable. */}
                <span className="min-w-0 truncate">{shown.time ? `${shown.date},` : shown.date}</span>
                {shown.time && <span className="shrink-0">{shown.time}</span>}
              </>
            ) : (
              <span className="truncate">{label}</span>
            )}
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-auto p-0" align="start" container={container ?? undefined}>
          <Calendar
            mode="single"
            selected={parsed?.date}
            defaultMonth={parsed?.date}
            onSelect={(day) => {
              if (!day) return;
              onChange(pickDay(value, day, withTime));
              if (!withTime) setOpen(false);
            }}
            initialFocus
          />
          {withTime && (
            <div className="flex items-center gap-2 border-t border-border p-3">
              <label htmlFor={id ? `${id}-time` : undefined} className="text-xs text-muted-foreground">
                {tr("ui.time")}
              </label>
              <Input
                id={id ? `${id}-time` : undefined}
                type="time"
                size="sm"
                className="flex-1 dark:scheme-dark"
                value={parsed?.time ?? ""}
                onChange={(e) => onChange(pickTime(value, e.target.value))}
              />
              <Button type="button" size="sm" variant="outline" onClick={() => setOpen(false)}>
                {tr("common.done")}
              </Button>
            </div>
          )}
        </PopoverContent>
      </Popover>
      {clearable && parsed && !disabled && (
        <Button type="button" variant="ghost" size="icon-sm" className="max-[640px]:size-11" aria-label={tr("ui.clearDate")} onClick={() => onChange("")}>
          <XClose className="size-3.5" />
        </Button>
      )}
    </div>
  );
}
