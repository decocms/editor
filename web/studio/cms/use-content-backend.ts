// SHIM (deco Editor): stands in for Studio's module of the same path; see web/studio/README.md.
// deco Editor edits v8 sites on Studio's hosted CMS only: always the protocol backend.
export interface ContentBackendShim {
  kind: "protocol" | "legacy" | "unavailable" | "detecting";
  source: "hosted";
  describe: { readOnly: false; assets?: { maxBytes: number } };
}
const HOSTED: ContentBackendShim = { kind: "protocol", source: "hosted", describe: { readOnly: false } };

export function useContentBackend(_virtualMcpId?: string | null, _branch?: string | null): ContentBackendShim {
  return HOSTED;
}
