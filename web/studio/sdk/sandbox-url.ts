// SHIM (deco Editor): stands in for Studio's module of the same path; see web/studio/README.md.
// No sandboxes here; the form only reaches this with a sandbox config, which deco Editor never passes.
export interface SandboxProxyRef {
  orgSlug: string;
  virtualMcpId: string;
  branch: string;
  threadId: string | null;
}
export function buildSandboxUrl(ref: SandboxProxyRef, path: string, search?: Record<string, string | undefined>): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(search ?? {})) if (v !== undefined) params.set(k, v);
  const q = params.toString();
  return `/api/${ref.orgSlug}/sandbox/${encodeURIComponent(ref.virtualMcpId)}/${encodeURIComponent(ref.branch)}/${path}${q ? `?${q}` : ""}`;
}
