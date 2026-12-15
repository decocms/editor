import type { LiveMeta } from "./resolve-schema";
import { labelFromResolveType } from "./section-types";

export type RawSchema = Record<string, unknown>;

function schemaDefinitions(meta: LiveMeta): Record<string, RawSchema> {
  return (meta.schema?.definitions ?? meta.schema?.$defs ?? {}) as Record<
    string,
    RawSchema
  >;
}

/**
 * A section's own definition (`definitions[btoa(resolveType)]`) plus its
 * `allOf → Props` definition, in lookup order. deco emits `@field` metadata
 * (`@title`, `@image`, …) on either, so callers read their field off the first
 * schema in the chain that carries it.
 */
export function sectionSchemaChain(
  resolveType: string,
  meta: LiveMeta,
): RawSchema[] {
  const definitions = schemaDefinitions(meta);
  const schema = definitions[btoa(resolveType)];
  if (!schema) return [];

  const chain = [schema];
  if (Array.isArray(schema.allOf)) {
    const ref = (schema.allOf as RawSchema[]).find(
      (part) => typeof part.$ref === "string",
    )?.$ref;
    if (typeof ref === "string") {
      const propsSchema = definitions[ref.replace("#/definitions/", "")];
      if (propsSchema) chain.push(propsSchema);
    }
  }
  return chain;
}

/**
 * A section type's name: the first plain `@title` in its schema chain (the
 * block's own, e.g. "Prateleira de produtos"), else the file name. A Mustache
 * template is skipped here: it needs the section's props (`getSectionDisplayTitle`).
 */
export function sectionTypeTitle(
  resolveType: string,
  meta: LiveMeta | null | undefined,
): string {
  if (meta) {
    for (const schema of sectionSchemaChain(resolveType, meta)) {
      const title =
        typeof schema.title === "string" ? schema.title.trim() : "";
      if (title && !title.includes("{{")) return title;
    }
  }
  return labelFromResolveType(resolveType);
}
