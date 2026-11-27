// SHIM (deco Editor): stands in for Studio's module of the same path; see web/studio/README.md.
import { useCallback, useState } from "react";

function read<T>(key: string, initializer: T | ((existing: T | undefined) => T)): T {
  let existing: T | undefined;
  try {
    const raw = localStorage.getItem(key);
    existing = raw === null ? undefined : (JSON.parse(raw) as T);
  } catch {}
  return typeof initializer === "function" ? (initializer as (e: T | undefined) => T)(existing) : (existing ?? initializer);
}

export function useLocalStorage<T>(key: string, initializer: T | ((existing: T | undefined) => T)): [T, (value: T | ((prev: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => read(key, initializer));
  const set = useCallback(
    (updater: T | ((prev: T) => T)) =>
      setValue((prev) => {
        const next = typeof updater === "function" ? (updater as (p: T) => T)(prev) : updater;
        try {
          localStorage.setItem(key, JSON.stringify(next));
        } catch {}
        return next;
      }),
    [key],
  );
  return [value, set];
}
