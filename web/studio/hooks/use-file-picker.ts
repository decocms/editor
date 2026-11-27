// SHIM (deco Editor): stands in for Studio's module of the same path; see web/studio/README.md.
// Uploads go to the site's storage through deco Editor' assets API.
import { useState } from "react";
import { useAssets } from "../../editor/assets";

export interface UploadResult {
  key: string;
  publicUrl: string;
}

export function useFilePickerUpload() {
  const api = useAssets();
  const [isPending, setPending] = useState(false);
  return {
    isPending,
    mutateAsync: async (input: { configId: string; file: File; replaceKey?: string }): Promise<UploadResult> => {
      if (!api) throw new Error("Assets are not available here.");
      setPending(true);
      try {
        return await api.upload(input.file, input.replaceKey ?? null);
      } finally {
        setPending(false);
      }
    },
  };
}
