// Where the preview frame imports Studio's modules (/studio-modules/v1/*.js) from: the editor Worker's origin.
// The standalone SPA is served by the Worker, so it is location.origin. Inside deco Studio the MCP app runs in a
// sandboxed srcdoc iframe whose origin is opaque ("null"), so the Worker writes its origin into the page instead
// (<meta name="deco-editor-origin">, see src/mcp.ts). Null when neither is an http(s) origin: no modules then.
export const EDITOR_ORIGIN_META = "deco-editor-origin";

/** The editor's public address, where every link to it goes. A page that knows no origin of its own has the production one. */
export const editorOrigin = (...at: Parameters<typeof studioModulesOrigin>): string => studioModulesOrigin(...at) ?? "https://editor.decocms.com";

const httpOrigin = (value: string | null | undefined): string | null => {
  if (!value) return null;
  try {
    const u = new URL(value);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null;
  } catch {
    return null;
  }
};

export function studioModulesOrigin(
  doc: Pick<Document, "querySelector"> = document,
  origin: string = location.origin,
): string | null {
  return httpOrigin(doc.querySelector(`meta[name="${EDITOR_ORIGIN_META}"]`)?.getAttribute("content")) ?? httpOrigin(origin);
}
