// A DOM for one test file. Import it first: React looks for `document` when it loads.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, mock } from "bun:test";
import { useLayoutEffect } from "react";

GlobalRegistrator.register({ url: "http://localhost/" });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// `bun test` loads a module once for all files, and Radix turns its layout effects off when it loads without a DOM.
void mock.module("@radix-ui/react-use-layout-effect", () => ({ useLayoutEffect }));

afterAll(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });
  await GlobalRegistrator.unregister();
});
