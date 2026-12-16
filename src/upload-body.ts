// The file of an `upload_asset` call, taken out of the JSON-RPC body. The file is base64 inside the JSON. Parsing a
// 20 MB one the simple way (JSON string, then atob, then Uint8Array.from) holds several copies and one array slot per
// byte: hundreds of MB, and a Worker has 128 MB. Here the base64 is decoded over the body's own bytes, so the peak is
// one copy of the body.

export interface RpcBody {
  id?: unknown;
  method?: string;
  params?: Record<string, unknown>;
}

const QUOTE = 0x22;
const COLON = 0x3a;
const BACKSLASH = 0x5c;
const isSpace = (b: number | undefined) => b === 0x20 || b === 0x0a || b === 0x0d || b === 0x09;

/** 0–63 for a base64 character, 64 for white space (atob ignores it too), 255 for the rest. */
const VALUES = new Uint8Array(256).fill(255);
for (const [i, ch] of [..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"].entries()) VALUES[ch.charCodeAt(0)] = i;
for (const ch of " \t\r\n\f") VALUES[ch.charCodeAt(0)] = 64;

/** The next `"data": "…"` in the JSON text: where its string starts and ends (without the quotes). */
function dataString(bytes: Buffer, from: number): { start: number; end: number } | null {
  // A quote inside a JSON string is escaped, so `"data"` is always a whole string: a key when a colon follows.
  for (let at = bytes.indexOf('"data"', from); at >= 0; at = bytes.indexOf('"data"', at + 6)) {
    let i = at + 6;
    while (isSpace(bytes[i])) i++;
    if (bytes[i++] !== COLON) continue;
    while (isSpace(bytes[i])) i++;
    if (bytes[i] !== QUOTE) continue;
    // Base64 has no quote, so the first one ends it (an escaped one fails in decodeInPlace).
    const end = bytes.indexOf('"', i + 1);
    return end < 0 ? null : { start: i + 1, end };
  }
  return null;
}

/** Decodes the base64 of `bytes[start, end)` over itself. Null when it is not base64. */
function decodeInPlace(bytes: Uint8Array, start: number, end: number): Uint8Array | null {
  let out = start;
  let bits = 0;
  let count = 0;
  let pad = 0;
  for (let i = start; i < end; i++) {
    let b = bytes[i]!;
    if (b === BACKSLASH) {
      // The JSON escapes that base64 can have: \/ and line breaks.
      const next = bytes[++i];
      if (next === 0x2f) b = 0x2f;
      else if (next === 0x6e || next === 0x72 || next === 0x74) continue;
      else return null;
    }
    if (b === 0x3d) {
      pad++;
      continue;
    }
    const v = VALUES[b]!;
    if (v === 64) continue;
    if (v === 255 || pad) return null;
    bits = ((bits << 6) | v) & 0xffffff;
    if (++count % 4 === 0) {
      bytes[out++] = bits >> 16;
      bytes[out++] = bits >> 8;
      bytes[out++] = bits;
    }
  }
  const rest = count % 4;
  if (rest === 1 || (pad && (rest + pad) !== 4)) return null;
  if (rest === 2) bytes[out++] = bits >> 4;
  if (rest === 3) {
    bytes[out++] = bits >> 10;
    bytes[out++] = bits >> 2;
  }
  return bytes.subarray(start, out);
}

/**
 * The JSON-RPC body. For `upload_asset`, `file` is the decoded `data` argument (null when it is missing or not
 * base64) and the parsed arguments have no `data`. Null when the body is not JSON.
 */
export function parseRpcBody(raw: ArrayBuffer): { body: RpcBody | null; file: Uint8Array | null } {
  const bytes = Buffer.from(raw);
  const parse = (b: Buffer) => {
    try {
      return JSON.parse(b.toString("utf8")) as RpcBody | null;
    } catch {
      return null;
    }
  };
  if (!bytes.includes('"upload_asset"')) return { body: parse(bytes), file: null };
  for (let found = dataString(bytes, 0); found; found = dataString(bytes, found.end + 1)) {
    const { start, end } = found;
    // The body with null in place of the string: cheap to parse, and it says whose `data` it was.
    const body = parse(Buffer.concat([bytes.subarray(0, start - 1), Buffer.from("null"), bytes.subarray(end + 1)]));
    if (body?.method !== "tools/call" || body.params?.name !== "upload_asset") break;
    const args = body.params.arguments as Record<string, unknown> | undefined;
    if (args?.data !== null) continue;
    delete args.data;
    return { body, file: decodeInPlace(bytes, start, end) };
  }
  return { body: parse(bytes), file: null };
}
