// SHIM (deco Editor): stands in for Studio's module of the same path; see web/studio/README.md.
// Only the keys the form uses.
export const KEYS = {
  sandboxInvoke: (sandboxKey: string, loaderKey: string) => ["sandbox-invoke", sandboxKey, loaderKey] as const,
  sandboxSprite: (sandboxKey: string) => ["sandbox-sprite", sandboxKey] as const,
} as const;
