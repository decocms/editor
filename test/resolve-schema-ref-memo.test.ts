import { describe, expect, test } from "bun:test";
import { resolveSchema } from "../web/studio/components/sections-editor/resolve-schema";

// A DAG, not a cycle: L0 has 10 fields that all `$ref` L1, L1 has 10 fields that all `$ref` L2, … The cycle guard
// never fires, so without memoization resolving L0 builds 10^LEVELS nodes.
const LEVELS = 8;
const FANOUT = 10;

function fanoutMeta() {
  const definitions: Record<string, unknown> = {};
  for (let l = 0; l < LEVELS; l++) {
    const properties: Record<string, unknown> = {};
    for (let i = 0; i < FANOUT; i++) {
      properties[`f${i}`] = l + 1 < LEVELS ? { $ref: `#/definitions/L${l + 1}` } : { type: "string" };
    }
    definitions[`L${l}`] = { type: "object", title: `L${l}`, properties };
  }
  let lookups = 0;
  const counted = new Proxy(definitions, {
    get(target, key) {
      if (typeof key === "string" && key.startsWith("L")) lookups++;
      return Reflect.get(target, key);
    },
  });
  const meta = {
    manifest: { blocks: { sections: { "site/sections/Fanout.tsx": { $ref: "#/definitions/L0" } } } },
    schema: { definitions: counted },
  };
  return { meta, lookups: () => lookups };
}

describe("resolveSchema: per-node memoization", () => {
  test("a fanout the cycle guard misses resolves in bounded work", () => {
    const { meta, lookups } = fanoutMeta();
    const s = resolveSchema("site/sections/Fanout.tsx", meta as never);
    let node = s;
    for (let l = 1; l < LEVELS; l++) node = node?.properties?.f9;
    expect(node?.properties?.f3?.type).toBe("string");
    // Each level's def is resolved a handful of times, not 10^level.
    expect(lookups()).toBeLessThan(LEVELS * 50);
  });
});
