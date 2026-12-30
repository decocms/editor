// The segmented control of the editor: the views of a section (Monitoring's tabs, the Calendar's Calendar | List) and
// small choices inside a section (a range, a mode). A section's views go in `SectionHeader`'s `views` slot, so every
// section shows them in the same place. On a phone it fills its row, 44px high.
import { cn } from "@decocms/ui/lib/utils.ts";
import { useEffect, useState, type ReactNode } from "react";
import { usePill } from "../pill";

export type SegmentedOption<T extends string> = [value: T, label: ReactNode];

export function Segmented<T extends string>({
  value,
  onChange,
  options,
  disabled,
  label,
}: {
  value: T;
  onChange(v: T): void;
  options: Array<SegmentedOption<T>>;
  disabled?: boolean;
  /** The accessible name of the group. */
  label?: string;
}) {
  const phone = usePill() !== null;
  return (
    <div role="group" aria-label={label} className={cn("flex rounded-lg bg-muted p-0.5 text-sm", phone && "h-11 rounded-[14px] bg-foreground/6 p-[3px] text-[15px]")}>
      {options.map(([v, text]) => (
        <button
          key={v}
          type="button"
          aria-pressed={value === v}
          disabled={disabled}
          className={cn("inline-flex items-center gap-1.5 rounded-md px-3 py-1 disabled:pointer-events-none disabled:opacity-60", value === v ? "bg-background font-medium text-foreground shadow-xs" : "text-muted-foreground", phone && value === v && "dark:bg-foreground/15", phone && "relative flex-1 justify-center rounded-[11px] px-1 after:absolute after:inset-x-0 after:-inset-y-[3px] focus-ring")}
          onClick={() => onChange(v)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

/** localStorage that never throws: storage can be off (a sandboxed iframe, private mode, a full quota). */
export const safeStorage = {
  get(key: string): string | null {
    try {
      return globalThis.localStorage?.getItem(key) ?? null;
    } catch {
      return null;
    }
  },
  set(key: string, value: string): void {
    try {
      globalThis.localStorage?.setItem(key, value);
    } catch {
      // Not saved: the choice holds until the page closes.
    }
  },
};

/** A choice from `values` kept in this browser (per person) under `key`; `fallback` when nothing valid is saved. */
export function useStoredChoice<T extends string>(key: string, values: readonly T[], fallback: T): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(() => {
    const saved = safeStorage.get(key);
    return values.includes(saved as T) ? (saved as T) : fallback;
  });
  const set = (v: T) => {
    setValue(v);
    safeStorage.set(key, v);
  };
  return [value, set];
}

/** True when a key press goes to a field (input, textarea, select, contenteditable), where a letter is text. */
export function typingIn(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.closest !== "function") return false;
  return !!el.closest("input, textarea, select, [contenteditable=''], [contenteditable='true'], [role='textbox']");
}

/** Calls `run` when the bare `key` is pressed outside a field (no modifier). */
export function useKey(key: string, run: () => void, enabled = true) {
  useEffect(() => {
    if (!enabled) return;
    const on = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat || e.defaultPrevented || e.key.toLowerCase() !== key || typingIn(e.target)) return;
      e.preventDefault();
      run();
    };
    addEventListener("keydown", on);
    return () => removeEventListener("keydown", on);
  }, [key, run, enabled]);
}
