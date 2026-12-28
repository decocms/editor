// The answer of a tool call whose person must sign in to deco Studio again. The Worker writes it (src/mcp.ts) and the
// MCP app reads it (web/sign-in.tsx).
export const SIGNED_OUT = "signed_out";
export const STUDIO_SILENT_CODE = "studio_unavailable";

/** `expiresAt`: unix ms. */
export interface SignIn {
  url: string;
  expiresAt: number;
}

/** The sign-in of a signed-out answer; `undefined` when the result is anything else, null when it has no link. */
export function signInOf(r: { isError?: boolean; structuredContent?: unknown }): SignIn | null | undefined {
  const s = r.structuredContent as { code?: unknown; signIn?: Partial<SignIn> | null } | null | undefined;
  if (!r.isError || s?.code !== SIGNED_OUT) return undefined;
  const { url, expiresAt } = s.signIn ?? {};
  return typeof url === "string" && /^https?:\/\//.test(url) && typeof expiresAt === "number" ? { url, expiresAt } : null;
}
