import { describe, expect, test } from "bun:test";
import { resolveSectionGalleryImage } from "../web/studio/components/sections-editor/section-preview-image";

const SHELF = "site/sections/ProductShelf.tsx";
const SHELF_IMAGE = "https://example.com/shelf.png";
const OWN_IMAGE = "https://example.com/own.png";

const meta = {
  blocksMajor: 8,
  manifest: { blocks: { sections: { [SHELF]: {} } } },
  schema: {
    definitions: {
      [btoa(SHELF)]: { image: SHELF_IMAGE, type: "object", properties: {} },
      [btoa("Own Global")]: { image: OWN_IMAGE, type: "object", properties: {} },
    },
  },
} as never;

const decofile = {
  "Shelf Global": { __resolveType: SHELF },
  "Own Global": { __resolveType: SHELF },
  "Shelf Alias": { __resolveType: "Shelf Global" },
  "Loop A": { __resolveType: "Loop B" },
  "Loop B": { __resolveType: "Loop A" },
};

describe("resolveSectionGalleryImage", () => {
  test("a section type uses its own @image", () => {
    expect(resolveSectionGalleryImage(SHELF, meta, decofile)).toBe(SHELF_IMAGE);
  });

  test("a global section with no image uses its section type's image", () => {
    expect(resolveSectionGalleryImage("Shelf Global", meta, decofile)).toBe(SHELF_IMAGE);
  });

  test("a global section with its own image keeps it", () => {
    expect(resolveSectionGalleryImage("Own Global", meta, decofile)).toBe(OWN_IMAGE);
  });

  test("a chain of saved blocks resolves to the section type's image", () => {
    expect(resolveSectionGalleryImage("Shelf Alias", meta, decofile)).toBe(SHELF_IMAGE);
  });

  test("a cycle of saved blocks stops with no image", () => {
    expect(resolveSectionGalleryImage("Loop A", meta, decofile)).toBeUndefined();
  });

  test("without a decofile a global section has no image", () => {
    expect(resolveSectionGalleryImage("Shelf Global", meta)).toBeUndefined();
  });
});
