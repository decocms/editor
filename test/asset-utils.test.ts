import { describe, expect, test } from "bun:test";
import { acceptFor, aspectRatioDiffers, assetColumnCount, assetKind, displayName, distributeIntoColumns, formatSize, previewUrl, sameFormat } from "../web/editor/asset-utils";

describe("asset utils", () => {
  test("kinds", () => {
    expect(assetKind("a/b.PNG")).toBe("image");
    expect(assetKind("clip.mov")).toBe("video");
    expect(assetKind("doc.pdf")).toBe("document");
  });
  test("display name drops the upload uuid", () => {
    expect(displayName("site/0f8fad5b-d9cb-469f-a165-70867728950e-hero.jpg")).toBe("hero.jpg");
    expect(displayName("plain.png")).toBe("plain.png");
    expect(displayName("assets/vtex.file-manager-graphql/videos/0f8fad5b-d9cb-469f-a165-70867728950e___0123456789abcdef0123456789abcdef.mp4")).toBe("0f8fad5b-d9cb-469f-a165-70867728950e.mp4");
  });
  test("replace keeps the format", () => {
    expect(sameFormat("a.jpeg", "b.JPG")).toBe(true);
    expect(sameFormat("a.png", "b.webp")).toBe(false);
    expect(acceptFor("a.jpg")).toBe(".jpg,.jpeg");
    expect(acceptFor("noext")).toBeUndefined();
  });
  test("preview url versions by lastModified", () => {
    expect(previewUrl("https://x/a.png", null)).toBe("https://x/a.png");
    expect(previewUrl("https://x/a.png?w=1", "2026-01-01T00:00:00Z")).toBe(`https://x/a.png?w=1&v=${Date.parse("2026-01-01T00:00:00Z")}`);
  });
  test("ratio, sizes, columns", () => {
    expect(aspectRatioDiffers({ width: 100, height: 100 }, { width: 200, height: 200 })).toBe(false);
    expect(aspectRatioDiffers({ width: 160, height: 90 }, { width: 100, height: 100 })).toBe(true);
    expect(formatSize(2048)).toBe("2.0 KB");
    expect(assetColumnCount(-1)).toBe(2);
    expect(assetColumnCount(1200)).toBe(5);
    expect(distributeIntoColumns([1, 2, 3, 4, 5], 2)).toEqual([[1, 3, 5], [2, 4]]);
  });
});
