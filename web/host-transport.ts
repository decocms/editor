// The postMessage transport to deco Studio when the app page has a real origin (served at /app, rendered by Studio
// with iframe src). The ext-apps SDK's default transport posts to window.parent with targetOrigin "*" and only checks
// event.source; on a real origin the page pins the host instead: the parent's origin must be one of the Studio
// origins the Worker wrote into <meta name="deco-studio-origins"> (the same list as the page's frame-ancestors), every
// message is posted to that exact origin and only messages from it (and from window.parent) are accepted.
// In a srcdoc iframe (opaque origin) or inside a host's sandbox proxy (*.apps.decocms.com) the SDK default is used.
import type { App } from "@modelcontextprotocol/ext-apps";

type Transport = NonNullable<Parameters<App["connect"]>[0]>;
type JSONRPCMessage = Parameters<Transport["send"]>[0];

const isJsonRpc = (data: unknown): data is JSONRPCMessage => !!data && typeof data === "object" && (data as { jsonrpc?: unknown }).jsonrpc === "2.0";

export const STUDIO_ORIGINS_META = "deco-studio-origins";

type Loc = { origin: string; ancestorOrigins?: { length: number; [i: number]: string } };

/** The parent's origin if it is an allowed Studio origin; null when it is not (or cannot be told). */
export function studioHostOrigin(doc: Pick<Document, "querySelector" | "referrer"> = document, loc: Loc = location): string | null {
  const allowed = (doc.querySelector(`meta[name="${STUDIO_ORIGINS_META}"]`)?.getAttribute("content") ?? "").split(/\s+/).filter(Boolean);
  const ancestor = loc.ancestorOrigins?.length ? loc.ancestorOrigins[0] : null;
  let parent = ancestor;
  if (!parent && doc.referrer) {
    try {
      parent = new URL(doc.referrer).origin;
    } catch {
      parent = null;
    }
  }
  return parent && allowed.includes(parent) ? parent : null;
}

const SANDBOX_PROXY = /^https:\/\/[a-z0-9-]+\.apps\.decocms\.com$/;

/**
 * True when the parent is an MCP host's sandbox proxy (spec "Rendering the MCP App"; deco.chat uses
 * https://<label>.apps.decocms.com/sandbox.html, which writes this page into a same-origin inner iframe). The proxy
 * checks the host's origin and relays JSON-RPC, so the SDK default transport to window.parent is right there.
 */
export function inSandboxProxy(doc: Pick<Document, "referrer"> = document, loc: Loc = location): boolean {
  let parent = loc.ancestorOrigins?.length ? loc.ancestorOrigins[0] : null;
  if (!parent && doc.referrer) {
    try {
      parent = new URL(doc.referrer).origin;
    } catch {
      parent = null;
    }
  }
  return !!parent && parent !== "null" && (parent === loc.origin || SANDBOX_PROXY.test(parent));
}

/** Same contract as the SDK's PostMessageTransport, pinned to one host origin. */
export class OriginPinnedTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;

  constructor(
    private readonly target: Pick<Window, "postMessage">,
    private readonly hostOrigin: string,
    private readonly events: Pick<Window, "addEventListener" | "removeEventListener"> = window,
  ) {}

  private readonly listener = (e: MessageEvent) => {
    if (e.origin !== this.hostOrigin || e.source !== this.target) return;
    if (isJsonRpc(e.data)) this.onmessage?.(e.data);
  };

  async start(): Promise<void> {
    this.events.addEventListener("message", this.listener);
  }

  async send(message: JSONRPCMessage): Promise<void> {
    this.target.postMessage(message, this.hostOrigin);
  }

  async close(): Promise<void> {
    this.events.removeEventListener("message", this.listener);
    this.onclose?.();
  }
}

/**
 * The transport for app.connect(): undefined (SDK default) in an opaque-origin srcdoc frame or a sandbox proxy; the pinned transport on a
 * real origin; throws on a real origin whose parent is not an allowed Studio origin (frame-ancestors should already
 * have stopped such an embed).
 */
export function hostTransport(): Transport | undefined {
  if (location.origin === "null" || window.parent === window || inSandboxProxy()) return undefined;
  const origin = studioHostOrigin();
  if (!origin) throw new Error("deco Editor: the host is not an allowed deco Studio origin");
  return new OriginPinnedTransport(window.parent, origin);
}
