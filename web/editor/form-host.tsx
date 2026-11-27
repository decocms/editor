// What Studio's form needs from the editor around it, for the shims under web/studio (see web/studio/README.md):
// where relative asset paths load from, and how to load saved blocks the form opens.
import { createContext, useContext } from "react";

export interface FormHost {
  /** The site's origin, for `/assets/...` paths (thumbnails). */
  assetBase: string | null;
  /** Saved blocks whose bodies are loaded. */
  loaded(name: string): boolean;
  /** Load saved blocks' bodies (the form shows a spinner until they are). */
  load(names: string[]): Promise<void>;
}

const Ctx = createContext<FormHost>({ assetBase: null, loaded: () => true, load: async () => {} });
export const FormHostProvider = Ctx.Provider;
export const useFormHost = () => useContext(Ctx);
