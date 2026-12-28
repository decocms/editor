// Every new file of the Assets section and of the media fields is optimized in the browser before it is sent, as deco
// Studio does it (optimize-media.ts): photos capped and stripped of metadata, every video re-encoded to an H.264 MP4
// that starts to play before it is all downloaded. A replace keeps its bytes: the object it overwrites fixes the type.
import { tr } from "@/i18n/use-t.ts";
import { toast } from "sonner";
import { studioModulesOrigin } from "../studio-modules-origin";
import type { AssetsApi } from "./assets";
import { optimizeUpload, type LoadEncoder, type MediaEncoder } from "./optimize-media";

/** Where the build writes the encoder module (scripts/build.ts), next to Studio's modules: same CORS headers. */
export const MEDIA_ENCODER_PATH = "/studio-modules/v1/media-encoder.js";

/**
 * Imports the encoder module from this Worker on the first video, once (about 125 KB gzipped, so it stays out of the
 * app bundle). Inside deco Studio the app runs in an opaque-origin iframe, so the module comes from the editor origin
 * in the page's meta tag, which the app's CSP lists (`resourceDomains`, src/mcp.ts). Null without an origin: videos go
 * as picked.
 */
export function mediaEncoderLoader(origin: string | null = studioModulesOrigin()): LoadEncoder | null {
  if (!origin) return null;
  const url = new URL(MEDIA_ENCODER_PATH, origin);
  url.searchParams.set("v", process.env.EDITOR_BUILD ?? "");
  let loading: Promise<MediaEncoder> | null = null;
  return () =>
    (loading ??= (import(url.href) as Promise<MediaEncoder>).catch((e: unknown) => {
      loading = null;
      throw e;
    }));
}

const PROGRESS_TOAST = "asset-optimize";

/**
 * `api` with its uploads optimized first. The destination comes from the last listed page (`vtexMediaUpload`, which the
 * Worker sets from the project): a bucket gets WebP (decoims resizes it), the project's VTEX store gets JPEG or PNG
 * (never WebP, which vtexassets does not resize). An image or video uploaded before any page is listed (a file dropped on
 * a field) lists one page first, once for all uploads; if that fails or the page does not say, the VTEX rules apply,
 * which suit both. Videos go to MP4, the format every browser plays (a WebM stays WebM in a bucket). Any failure sends
 * the original.
 */
export function withOptimizedUploads(api: AssetsApi, loadEncoder: LoadEncoder | null = mediaEncoderLoader()): AssetsApi {
  let vtexMediaUpload: boolean | undefined;
  let learning: Promise<unknown> | null = null;
  const list: AssetsApi["list"] = async (opts) => {
    const page = await api.list(opts);
    if (typeof page.vtexMediaUpload === "boolean") vtexMediaUpload = page.vtexMediaUpload;
    return page;
  };
  return {
    ...api,
    list,
    upload: async (file, replace, signal) => {
      if (!replace) {
        if (vtexMediaUpload === undefined && /^(image|video)\//.test(file.type)) {
          // ponytail: a full first page (the API has no limit), only when the gallery has not listed yet.
          await (learning ??= list({}).catch(() => {
            learning = null;
          }));
          signal?.throwIfAborted();
        }
        let shown = -1;
        try {
          file = await optimizeUpload(
            file,
            vtexMediaUpload === false ? "bucket" : "vtex",
            (progress) => {
              const percent = Math.floor(progress * 100);
              if (percent === shown) return;
              shown = percent;
              toast.loading(tr("assets.optimizingVideo", { percent }), { id: PROGRESS_TOAST });
            },
            undefined,
            loadEncoder,
          );
        } finally {
          if (shown >= 0) toast.dismiss(PROGRESS_TOAST);
        }
      }
      return api.upload(file, replace, signal);
    },
  };
}
