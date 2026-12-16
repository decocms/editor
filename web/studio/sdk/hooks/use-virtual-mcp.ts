// SHIM (deco Editor): stands in for Studio's module of the same path; see web/studio/README.md.
// The project's metadata the form reads: the field-description preference (inline, Studio's default).
const PROJECT = { metadata: { fieldDescriptionTooltips: false } as Record<string, any> };

export function useVirtualMCP(_virtualMcpId?: string | null): typeof PROJECT {
  return PROJECT;
}
