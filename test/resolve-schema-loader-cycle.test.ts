import { describe, expect, test } from "bun:test";
import { resolveSchema } from "../web/studio/components/sections-editor/resolve-schema";
import meta from "./fixtures/zeedog-global-texts-schema.json";

// Trimmed from zeedog-singapore-tanstack's published schema (blocks 8.26.0): every nested field of the `globalTexts`
// prop is `Resolvable | <inline data> | $ref globalTexts.ts loader`, and that loader's own `texts` prop is the whole
// type again. Resolving the Checkout section used to recurse exponentially through the merged loader props and crash
// the Editor tab (renderer out of memory).
describe("resolveSchema: a loader that is a branch of its own return type's fields", () => {
  test("resolves quickly and finitely", () => {
    const start = performance.now();
    const s = resolveSchema("zeedog-ui/sections/Checkout.tsx", meta as never);
    expect(performance.now() - start).toBeLessThan(1000);
    expect(JSON.stringify(s).length).toBeLessThan(50_000);
    const header = s?.properties?.globalTexts?.properties?.header;
    expect(Object.keys(header?.properties ?? {})).toEqual(["languageSelector", "search", "account"]);
    expect(header?.properties?.search?.properties?.placeholder?.type).toBe("string");
  });
});
