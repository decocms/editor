// A field whose type points at itself and can be null (`child: Node | null`) keeps its inner fields.
import { describe, expect, test } from "bun:test";
import { expandRecursiveSchema } from "../web/studio/components/sections-editor/fields/resolved-schema-cache";
import { resolveSchema, type LiveMeta } from "../web/studio/components/sections-editor/resolve-schema";

const NODE = "#/definitions/Node";
const meta = {
  manifest: { blocks: { sections: { "site/sections/Tree.tsx": { $ref: "#/definitions/Tree" } } } },
  schema: {
    definitions: {
      Tree: { type: "object", properties: { root: { $ref: NODE } } },
      Node: { type: "object", properties: { label: { type: "string" }, child: { anyOf: [{ $ref: NODE }, { type: "null" }] } } },
    },
  },
} as unknown as LiveMeta;

describe("resolveSchema: a nullable field of its own type", () => {
  const child = () => resolveSchema("site/sections/Tree.tsx", meta)?.properties?.root?.properties?.child;

  test("is marked to expand on demand, not an empty object", () => {
    expect(child()?.type).toBe("object");
    expect(child()?.properties).toBeUndefined();
    expect(child()?.recursiveRef).toBe(NODE);
  });

  test("each level the form opens has the inner fields", () => {
    let node = child();
    for (let level = 0; level < 5; level++) {
      node = expandRecursiveSchema(node, meta);
      expect(Object.keys(node?.properties ?? {})).toEqual(["label", "child"]);
      node = node!.properties!.child;
    }
  });
});
