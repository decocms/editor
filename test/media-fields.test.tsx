// The image and file fields: no URL in the form, the actions over the preview, and what their picker dialog takes.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { acceptsUrl, pickable, type Asset } from "../web/editor/assets";
import { FileField } from "../web/studio/components/sections-editor/fields/file-field";
import { ImageField } from "../web/studio/components/sections-editor/fields/image-field";
import { mediaName } from "../web/studio/components/sections-editor/fields/media-filename";

const DIR = "https://assets.example.com/loja/";
const ID = "1f3a91c2-5b7e-4d18-9c60-2ab8e47d1015-";

const render = (format: "image-uri" | "video-uri" | "file-uri", value: unknown) => {
  const Field = format === "image-uri" ? ImageField : FileField;
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <Field schema={{ type: "string", format }} value={value} onChange={() => {}} path="banner.media" label="Media" />
    </QueryClientProvider>,
  );
};
const labels = (html: string) => [...html.matchAll(/aria-label="([^"]+)"/g)].map((m) => m[1]);
/** The text a person reads: no tags, so no `src`. */
const text = (html: string) => html.replace(/<[^>]+>/g, " ");

describe("media fields in the form", () => {
  test("an image: its name, no URL, and every action", () => {
    const html = render("image-uri", `${DIR}${ID}verao.webp?quality=low`);
    expect(html).not.toContain("<input");
    expect(text(html)).toContain("verao.webp");
    expect(text(html)).not.toContain("https:");
    expect(text(html)).not.toContain(ID);
    expect(labels(html)).toEqual(["Replace image", "Replace image", "Copy URL", "Media options", "Remove image"]);
  });
  test("a video has the same actions", () => {
    const html = render("video-uri", `${DIR}${ID}demo.mp4`);
    expect(html).not.toContain("<input");
    expect(labels(html)).toEqual(["Replace video", "Replace video", "Copy URL", "Media options", "Remove file"]);
  });
  test("a file is a card, without the options of images and videos", () => {
    const html = render("file-uri", `${DIR}${ID}guia.pdf`);
    expect(html).not.toContain("<input");
    expect(text(html)).toContain("guia.pdf");
    expect(text(html)).not.toContain("https:");
    expect(labels(html)).toEqual(["Replace file", "Replace file", "Copy URL", "Remove file"]);
  });
  test("an image that can't be shown keeps its actions", () => {
    const html = render("image-uri", "blob:https://example.com/1");
    expect(text(html)).toContain("Preview unavailable");
    expect(labels(html)).toContain("Copy URL");
    expect(labels(html)).toContain("Remove image");
  });
  test("an empty field has no actions, and its label names the button", () => {
    for (const format of ["image-uri", "video-uri", "file-uri"] as const) {
      const html = render(format, "");
      expect(labels(html)).toEqual([]);
      expect(html).toContain('for="banner.media"');
      expect(html).toContain('id="banner.media"');
    }
  });
});

describe("mediaName", () => {
  test("the uploaded name without the upload's id, query or hash", () => {
    expect(mediaName(`${DIR}${ID}a%20b.PNG?v=1#x`)).toEqual({ name: "a b.PNG", ext: "png" });
    expect(mediaName("/assets/logo.svg?v=2")).toEqual({ name: "logo.svg", ext: "svg" });
  });
  test("nothing for inline data or no value", () => {
    expect(mediaName("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>")).toEqual({ name: "", ext: "" });
    expect(mediaName("")).toEqual({ name: "", ext: "" });
  });
});

describe("the picker dialog", () => {
  test("an image field takes every address its input took", () => {
    for (const url of ["https://x.com/a.png", "http://x.com/a", "/assets/a.png", "assets/a.png", "//cdn.x.com/a.png", "{{ image }}", "data:image/png;base64,AA"]) expect(acceptsUrl(url, true)).toBe(true);
    for (const url of ["", "  ", "javascript:alert(1)", "blob:https://x.com/1", "data:text/html,x"]) expect(acceptsUrl(url, true)).toBe(false);
  });
  test("a file field takes any text", () => {
    for (const url of ["https://x.com/a.pdf", "/a.pdf", "{{ file }}", "blob:https://x.com/1"]) expect(acceptsUrl(url)).toBe(true);
    expect(acceptsUrl(" ")).toBe(false);
  });
  test("an image field lists only images; a widget's video request only videos", () => {
    const files: Asset[] = ["a.png", "b.pdf", "c.mp4", "d.SVG", "e.MOV"].map((key) => ({ key, size: 1, lastModified: null, publicUrl: DIR + key }));
    expect(pickable(files, "image").map((f) => f.key)).toEqual(["a.png", "d.SVG"]);
    expect(pickable(files, "video").map((f) => f.key)).toEqual(["c.mp4", "e.MOV"]);
    expect(pickable(files)).toEqual(files);
  });
});
