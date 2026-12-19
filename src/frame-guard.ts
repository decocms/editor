// Pages of this origin are not framed by other sites. Only `/app` is made to be framed (by deco Studio): it sends its own
// CSP with `frame-ancestors` (src/app-page.ts), which this module never overrides.
//
// Two places apply it: the Worker (the consent page at /authorize and the other pages it serves, `denyFraming`) and the
// static SPA, which Workers Assets serves without running the Worker (`dist/_headers`, `staticHeaders`).

/** The headers that refuse framing: the CSP for current browsers, X-Frame-Options for the ones that ignore it. */
export const FRAME_DENY_HEADERS = {
  "content-security-policy": "frame-ancestors 'none'",
  "x-frame-options": "DENY",
} as const;

/** The Worker's HTML answer, with framing refused unless it already carries its own CSP. */
export function denyFraming(res: Response): Response {
  if (res.headers.has("content-security-policy")) return res;
  if (!(res.headers.get("content-type") ?? "").toLowerCase().startsWith("text/html")) return res;
  // A Response from `ASSETS.fetch` has immutable headers: copy it.
  const out = new Response(res.body, res);
  for (const [name, value] of Object.entries(FRAME_DENY_HEADERS)) out.headers.set(name, value);
  return out;
}

/** `dist/_headers`: framing refused on every static file, and the CORS the studio modules need on their own path. */
export const staticHeaders = (): string =>
  [
    "/*",
    ...Object.entries(FRAME_DENY_HEADERS).map(([name, value]) => `  ${name}: ${value}`),
    "",
    "/studio-modules/*",
    "  Access-Control-Allow-Origin: *",
    "  Cache-Control: no-cache",
    "",
  ].join("\n");
