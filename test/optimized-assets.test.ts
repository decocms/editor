import { describe, expect, test } from "bun:test";
import type { AssetsApi } from "../web/editor/assets";
import { MEDIA_ENCODER_PATH, mediaEncoderLoader, withOptimizedUploads } from "../web/editor/optimized-assets";

const recorder = (vtexMediaUpload?: boolean) => {
  const sent: { file: File; replace: string | null | undefined }[] = [];
  const api: AssetsApi = {
    maxBytes: 1,
    list: async () => ({ storage: null, items: [], next: null, vtexMediaUpload }),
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

  // WebM goes as picked to a bucket and is converted for VTEX, so whether the encoder loads tells the destination.
  const encoderLoadsFor = async (vtexMediaUpload: boolean | undefined, listFirst: boolean) => {
    const { api } = recorder(vtexMediaUpload);
    let loads = 0;
    const wrapped = withOptimizedUploads(api, async () => {
      loads++;
      throw new Error("not used");
    });
    if (listFirst) await wrapped.list({});
    const g = globalThis as { VideoEncoder?: unknown };
    const encoder = g.VideoEncoder;
    g.VideoEncoder = class {};
    try {
      await wrapped.upload(new File([new Uint8Array(10)], "a.webm", { type: "video/webm" }), null);
    } finally {
      g.VideoEncoder = encoder;
    }
    return loads;
  };

  test("the destination follows the listed page: a bucket without VTEX media uploads", async () => {
    expect(await encoderLoadsFor(false, true)).toBe(0);
    expect(await encoderLoadsFor(true, true)).toBe(1);
  });

  test("before any page is listed it lists one; when the page does not say, the VTEX rules apply", async () => {
    expect(await encoderLoadsFor(false, false)).toBe(0);
    expect(await encoderLoadsFor(true, false)).toBe(1);
    expect(await encoderLoadsFor(undefined, true)).toBe(1);
  });
});

// Bun has no canvas: a stub decodes any image to opaque pixels and encodes it to a tiny blob of the asked type, so the
// uploaded type tells the destination (bucket → WebP, VTEX → JPEG).
const stubCanvas = async <T,>(run: () => Promise<T>) => {
  const g = globalThis as { createImageBitmap?: unknown; OffscreenCanvas?: unknown };
  const saved = { createImageBitmap: g.createImageBitmap, OffscreenCanvas: g.OffscreenCanvas };
  g.createImageBitmap = async () => ({ width: 10, height: 10, close() {} });
  g.OffscreenCanvas = class {
    getContext() {
      return { drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(400).fill(255) }) };
    }
    async convertToBlob({ type }: { type: string }) {
      return new Blob([new Uint8Array(1000)], { type });
    }
  };
  try {
    return await run();
  } finally {
    Object.assign(g, saved);
  }
};
const photo = (type: string) => new File([new Uint8Array(500_000)], "a.img", { type });

const uploadedImageType = async (type: string, list: AssetsApi["list"] | null) => {
  const { api, sent } = recorder();
  if (list) api.list = list;
  const wrapped = withOptimizedUploads(api, null);
  if (list) await wrapped.list({}).catch(() => {});
  await stubCanvas(() => wrapped.upload(photo(type), null));
  return sent[0]!.file.type;
};

describe("withOptimizedUploads: images", () => {
  const page = (vtexMediaUpload?: boolean): AssetsApi["list"] => async () => ({ storage: null, items: [], next: null, vtexMediaUpload });

  test("without VTEX media uploads a photo goes to the bucket as WebP", async () => {
    expect(await uploadedImageType("image/jpeg", page(false))).toBe("image/webp");
    expect(await uploadedImageType("image/webp", page(false))).toBe("image/webp");
  });

  test("with VTEX media uploads, an unknown flag, no list or a failed list, the VTEX rules apply", async () => {
    expect(await uploadedImageType("image/jpeg", page(true))).toBe("image/jpeg");
    expect(await uploadedImageType("image/webp", page(true))).toBe("image/jpeg");
    expect(await uploadedImageType("image/jpeg", page(undefined))).toBe("image/jpeg");
    expect(await uploadedImageType("image/jpeg", null)).toBe("image/jpeg");
    const failed: AssetsApi["list"] = async () => {
      throw new Error("list failed");
    };
    expect(await uploadedImageType("image/webp", failed)).toBe("image/jpeg");
  });

  // A file dropped on a field uploads before the gallery lists a page.
  const counted = (list: AssetsApi["list"]) => {
    const { api, sent } = recorder();
    let lists = 0;
    api.list = (opts) => {
      lists++;
      return list(opts);
    };
    return { wrapped: withOptimizedUploads(api, null), sent, lists: () => lists };
  };

  test("an upload before any list lists one page first, and goes to the bucket as WebP", async () => {
    const { wrapped, sent, lists } = counted(page(false));
    await stubCanvas(() => wrapped.upload(photo("image/webp"), null));
    expect(sent[0]!.file.type).toBe("image/webp");
    expect(lists()).toBe(1);
  });

  test("concurrent first uploads share one list", async () => {
    const { wrapped, sent, lists } = counted(page(false));
    await stubCanvas(() => Promise.all([wrapped.upload(photo("image/jpeg"), null), wrapped.upload(photo("image/webp"), null)]));
    expect(sent.map((s) => s.file.type)).toEqual(["image/webp", "image/webp"]);
    expect(lists()).toBe(1);
  });

  test("a failed first list uses the VTEX rules, and a later upload lists again", async () => {
    const { wrapped, sent, lists } = counted(async () => {
      throw new Error("list failed");
    });
    await stubCanvas(() => wrapped.upload(photo("image/webp"), null));
    expect(sent[0]!.file.type).toBe("image/jpeg");
    await stubCanvas(() => wrapped.upload(photo("image/webp"), null));
    expect(lists()).toBe(2);
  });

  test("a known destination is not listed again", async () => {
    const { wrapped, sent, lists } = counted(page(false));
    await wrapped.list({});
    await stubCanvas(() => wrapped.upload(photo("image/webp"), null));
    await stubCanvas(() => wrapped.upload(photo("image/webp"), null));
    expect(sent.map((s) => s.file.type)).toEqual(["image/webp", "image/webp"]);
    expect(lists()).toBe(1);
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
