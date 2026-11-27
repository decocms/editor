export interface Env {
  ASSETS: Fetcher;
  SITES_KV: KVNamespace;
  STUDIO_ORIGIN: string;
  /** Signs the session cookie. `wrangler secret put SESSION_SECRET` (and the preview base config). */
  SESSION_SECRET: string;
  /** Bearer token deco Studio's connection sends to /mcp. Spike only: the user comes from x-studio-token. */
  MCP_AUTH_TOKEN?: string;
}
