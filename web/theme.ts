// Theme for the editor pages. Studio's dark theme is the `dark` class on <html> (web/ui/styles/global.css); the ext-apps
// SDK's applyDocumentTheme only sets data-theme and color-scheme, so we set all three here.
import { applyHostStyleVariables, type McpUiHostContext } from "@modelcontextprotocol/ext-apps";

export type Theme = "light" | "dark";
type Root = Pick<HTMLElement, "classList" | "dataset" | "style">;
type DarkQuery = Pick<MediaQueryList, "matches" | "addEventListener" | "removeEventListener">;

const root = (): Root => document.documentElement;

export function applyTheme(theme: Theme, el: Root = root()): void {
  el.classList.toggle("dark", theme === "dark");
  el.dataset.theme = theme;
  el.style.colorScheme = theme;
}

/** Follows prefers-color-scheme until the returned stop function is called. */
export function followSystemTheme(el: Root = root(), query: DarkQuery = matchMedia("(prefers-color-scheme: dark)")): () => void {
  const apply = () => applyTheme(query.matches ? "dark" : "light", el);
  apply();
  query.addEventListener("change", apply);
  return () => query.removeEventListener("change", apply);
}

/**
 * Follows an MCP host's context: its theme (once the host sends one, the system setting stops applying) and its style
 * variables. Call with every context the host sends (ui/initialize, then each host-context-changed).
 */
export function hostThemeFollower(el: Root = root(), query?: DarkQuery) {
  let stopSystem: (() => void) | null = followSystemTheme(el, query);
  return (ctx: Partial<Pick<McpUiHostContext, "theme" | "styles">> | undefined) => {
    if (ctx?.theme === "light" || ctx?.theme === "dark") {
      stopSystem?.();
      stopSystem = null;
      applyTheme(ctx.theme, el);
    }
    if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables, el as HTMLElement);
  };
}
