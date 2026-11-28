// SHIM (deco Editor): type augmentations Studio's app gets from modules not vendored here (see README.md).
import type {} from "@tiptap/extension-highlight";

// The Worker's types (@cloudflare/workers-types, for src/) declare HTMLRewriter's `Element.append(content)`, which hides
// the DOM's `append(...nodes)` that Studio's preview modules (studio-modules/) use. Restore the DOM overload.
declare global {
  interface Element {
    append(...nodes: (Node | string)[]): void;
  }
}
