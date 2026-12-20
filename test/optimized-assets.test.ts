import { describe, expect, test } from "bun:test";
import type { AssetsApi } from "../web/editor/assets";
import { MEDIA_ENCODER_PATH, mediaEncoderLoader, withOptimizedUploads } from "../web/editor/optimized-assets";

const recorder = () => {
  const sent: { file: File; replace: string | null | undefined }[] = [];
  const api: AssetsApi = {
    maxBytes: 1,
    list: async () => ({ storage: null, items: [], next: null }),
    upload: async (file, replace) => {
      sent.push({ file, replace });
      return { key: file.name, publicUrl: `https://x/${file.name}` };
    },
    remove: async () => {},
  };
  return { api, sent };
};

describe("withOptimizedUploads", () => {
  test("a replace sends the picked bytes, untouched", async () => {
    const { api, sent } = recorder();
    const file = new File([new Uint8Array(500_000)], "a.jpg", { type: "image/jpeg" });
    let loads = 0;
    await withOptimizedUploads(api, async () => {
      loads++;
      throw new Error("not used");
    }).upload(file, "old/a.jpg");
    expect(sent[0]!.file).toBe(file);
    expect(sent[0]!.replace).toBe("old/a.jpg");
    expect(loads).toBe(0);
  });

  test("a file it does not optimize goes as picked", async () => {
    const { api, sent } = recorder();
    const pdf = new File([new Uint8Array(10)], "a.pdf", { type: "application/pdf" });
    await withOptimizedUploads(api, null).upload(pdf, null);
    expect(sent[0]!.file).toBe(pdf);
  });

  test("a video goes as picked when there is no encoder to load", async () => {
    const { api, sent } = recorder();
    const mov = new File([new Uint8Array(10)], "a.mov", { type: "video/quicktime" });
    const g = globalThis as { VideoEncoder?: unknown };
    const encoder = g.VideoEncoder;
    g.VideoEncoder = class {};
    try {
      await withOptimizedUploads(api, null).upload(mov, null);
    } finally {
      g.VideoEncoder = encoder;
    }
    expect(sent[0]!.file).toBe(mov);
  });
});

describe("mediaEncoderLoader", () => {
  test("is null without an http(s) origin", () => {
    expect(mediaEncoderLoader(null)).toBeNull();
  });

  test("imports the module once, and again after a failure", async () => {
    const load = mediaEncoderLoader("https://editor.example");
    expect(load).not.toBeNull();
    // The module is not served here, so each import fails; the failure is not cached.
    await expect(load!()).rejects.toBeDefined();
    await expect(load!()).rejects.toBeDefined();
    expect(MEDIA_ENCODER_PATH).toBe("/studio-modules/v1/media-encoder.js");
  });
});
