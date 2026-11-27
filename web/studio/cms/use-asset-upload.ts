// SHIM (deco Editor): stands in for Studio's module of the same path; see web/studio/README.md.
// No `deco serve` here: uploads go to the site's storage (see hooks/use-file-picker), and `/assets/...` paths load
// from the site's own origin.
import type { SandboxConfig } from "@/components/sections-editor/fields/field-props";
import { useFormHost } from "../../editor/form-host";

export function useServeAssetUpload(_sandbox: SandboxConfig | null | undefined): ((file: File) => Promise<string>) | null {
  return null;
}

export function useServeAssetSrc(_sandbox: SandboxConfig | null | undefined, path: string): string {
  const { assetBase } = useFormHost();
  return assetBase && path.startsWith("/") && !path.startsWith("//") ? new URL(path, assetBase).href : path;
}
