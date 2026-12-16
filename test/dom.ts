// A DOM for one test file, and the `createRoot` to use with it: React DOM looks for `document` when it loads, so it loads
// after the DOM.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, mock } from "bun:test";
import { useLayoutEffect } from "react";

GlobalRegistrator.register({ url: "http://localhost/" });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// `bun test` loads a module once for all files, and Radix turns its layout effects off when it loads without a DOM.
void mock.module("@radix-ui/react-use-layout-effect", () => ({ useLayoutEffect }));

export const { createRoot } = await import("react-dom/client");

afterAll(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });
  await GlobalRegistrator.unregister();
});
