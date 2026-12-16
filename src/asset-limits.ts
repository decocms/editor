// The size limits of an uploaded file. Apart from src/assets.ts because the browser reads them too.

/** The standalone app: the raw file in one request. Studio's own upload limit (upload-policy.ts). */
export const ASSET_MAX_BYTES = 100 * 1024 * 1024;

/**
 * Through MCP, so inside deco Studio (Gimenes, 2026-12-16). The file is base64 in one JSON message, so it is about
 * 27 MB on each hop: the app, deco Studio's page, its API and this Worker (src/upload-body.ts).
 */
export const MCP_ASSET_MAX_BYTES = 20 * 1024 * 1024;

export const limitLabel = (bytes: number) => `${Math.round(bytes / (1024 * 1024))} MB`;
