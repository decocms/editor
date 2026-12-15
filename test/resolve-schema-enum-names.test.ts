import { describe, expect, test } from "bun:test";
import { resolveSchema } from "../web/studio/components/sections-editor/resolve-schema";

// `@options [{"value":…,"label":…}]` in @decocms/blocks 8 emits `enum` + `enumNames`: the select shows the label
// and saves the value.
function meta(sort: Record<string, unknown>) {
  return {
    manifest: { blocks: { sections: { "site/sections/Listing.tsx": { $ref: "#/definitions/Props" } } } },
    schema: {
      definitions: {
        Props: {
          type: "object",
          properties: {
            searchParams: { type: "object", properties: { sort } },
          },
        },
      },
    },
  };
}

describe("resolveSchema: enumNames", () => {
  test("an optional enum keeps its labels next to its values", () => {
    const s = resolveSchema(
      "site/sections/Listing.tsx",
      meta({
        type: "string",
        enum: ["orders_desc", "price_asc"],
        enumNames: ["Mais vendidos", "Menor preço"],
        nullable: true,
        title: "Ordenação inicial",
        default: "orders_desc",
      }) as never,
    );
    const sort = s?.properties?.searchParams?.properties?.sort;
    expect(sort?.enum).toEqual(["orders_desc", "price_asc"]);
    expect(sort?.enumNames).toEqual(["Mais vendidos", "Menor preço"]);
  });

  test("an enum without labels has no enumNames", () => {
    const s = resolveSchema("site/sections/Listing.tsx", meta({ type: "string", enum: ["a", "b"] }) as never);
    expect(s?.properties?.searchParams?.properties?.sort?.enumNames).toBeUndefined();
  });
});
