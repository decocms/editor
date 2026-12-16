// Values a form's empty top-level fields inherit from elsewhere (the Editor's page SEO: the global SEO block). A field
// shows the value as a hint and never writes it. Not in Studio: added by the Editor.
import { createContext, useContext, type ReactNode } from "react";
import { useT } from "@/i18n/use-t.ts";

export interface InheritedValues {
  /** By field path (top-level key). */
  values: Record<string, unknown>;
}

export const InheritedValuesContext = createContext<InheritedValues | null>(null);

const isEmpty = (v: unknown) => v === undefined || v === null || (typeof v === "string" && v.trim() === "");

/** The value the field at `path` inherits while it is empty; undefined when it has its own. */
export function useInherited(path: string, value: unknown): unknown {
  const ctx = useContext(InheritedValuesContext);
  if (!ctx || !isEmpty(value)) return undefined;
  return ctx.values[path];
}

/** "Inherited from global SEO" under an empty field, with the image when it is one. */
export function InheritedNote({ path, value }: { path: string; value: unknown }) {
  const t = useT();
  const inherited = useInherited(path, value);
  if (inherited === undefined) return null;
  const image = typeof inherited === "string" && /^https?:\/\//.test(inherited) && path === "image";
  return (
    <p className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground" data-inherited={path}>
      {image && <img src={inherited} alt="" className="size-8 shrink-0 rounded border border-border object-cover" />}
      <span className="truncate">
        {typeof inherited === "boolean"
          ? t("sectionsEditor.inherited.boolean", { value: inherited ? t("sectionsEditor.inherited.on") : t("sectionsEditor.inherited.off") })
          : t("sectionsEditor.inherited.fromGlobalSeo")}
      </span>
    </p>
  );
}

/** A field and, while it is empty and inherits a value, the note under it (one block, so the form's spacing holds). */
export function WithInherited({ path, value, children }: { path: string; value: unknown; children: ReactNode }) {
  if (useInherited(path, value) === undefined) return <>{children}</>;
  return (
    <div className="space-y-2">
      {children}
      <InheritedNote path={path} value={value} />
    </div>
  );
}
