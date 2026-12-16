// A DOM for the test files that call `useDom()`, and the `createRoot` to use with it: React DOM looks for `document` when
// it loads, so it loads after the DOM.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, mock } from "bun:test";
import { useLayoutEffect } from "react";

/** The global names that the DOM adds or replaces, as they were without it and with it. */
const names = new Map<PropertyKey, { without: PropertyDescriptor | undefined; with: PropertyDescriptor | undefined }>();
const before = Object.getOwnPropertyDescriptors(globalThis) as Record<PropertyKey, PropertyDescriptor>;
GlobalRegistrator.register({ url: "http://localhost/" });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const after = Object.getOwnPropertyDescriptors(globalThis) as Record<PropertyKey, PropertyDescriptor>;
for (const k of new Set([...Reflect.ownKeys(before), ...Reflect.ownKeys(after)])) {
  const [a, b] = [before[k], after[k]];
  if (!a || !b || a.value !== b.value || a.get !== b.get) names.set(k, { without: a, with: b });
}
const put = (side: "with" | "without") => {
  for (const [k, d] of names) {
    if (d[side]) Object.defineProperty(globalThis, k, d[side]);
    else Reflect.deleteProperty(globalThis, k);
  }
};

// `bun test` loads a module once for all files, and Radix turns its layout effects off when it loads without a DOM.
void mock.module("@radix-ui/react-use-layout-effect", () => ({ useLayoutEffect }));

export const { createRoot } = await import("react-dom/client");

/** Call it once at the top of the file. Every file gets the same DOM (React and Radix keep it), and the files between do
 * not see it. */
export function useDom(): void {
  put("with");
  afterAll(() => put("without"));
}
