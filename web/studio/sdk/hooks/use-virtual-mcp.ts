// SHIM (deco Editor): stands in for Studio's module of the same path; see web/studio/README.md.
// The project's metadata the form reads: its asset storage (the site's, "site", see hooks/use-file-configs) and the
// field-description preference (inline, Studio's default).
const PROJECT = { metadata: { assetStorageConfigId: "site", fieldDescriptionTooltips: false } as Record<string, any> };

export function useVirtualMCP(_virtualMcpId?: string | null): typeof PROJECT {
  return PROJECT;
}
