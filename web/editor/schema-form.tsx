// The block form: Studio's own SchemaForm (web/studio/components/sections-editor, vendored unchanged), around the value
// of one block against the schema of its `__resolveType`. This file only gives it what Studio's editor gives it: the
// saved blocks (the decofile, with index stubs until loaded), the drill-down breadcrumb, a query client and toasts.
import { BlocksSiteEditorProvider } from "@/components/sections-editor/blocks-site-editor";
import { tr } from "@/i18n/use-t.ts";
import { InlineBreadcrumb } from "@/components/sections-editor/inline-breadcrumb";
import { resolveSchema, type LiveMeta, type SchemaProperty } from "@/components/sections-editor/resolve-schema";
import type { ObjectFieldExpansionStore } from "@/components/sections-editor/object-field-expansion";
import { SchemaForm } from "@/components/sections-editor/schema-form";
import { InheritedValuesContext } from "@/components/sections-editor/fields/inherited-value";
import type { Crumb } from "@/components/sections-editor/schema-form-breadcrumb";
import { useStableCallback } from "@/hooks/use-stable-callback";
import { Textarea } from "@decocms/ui/components/textarea.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { FieldLinkProvider } from "@/components/sections-editor/content-link";
import { fieldDeepLinkTarget, revealField } from "@/components/sections-editor/field-deep-link";
import { useContentLink, useLinkScope, usePendingField } from "./content-link";
import { useDecofile } from "./decofile";
import { FormHostProvider, type FormHost } from "./form-host";
import { NamedRuleSupport } from "./named-rules";
import { useEditor } from "./store";
import { OneToaster } from "./toaster";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });

/** The form's host: a new one when a block loads or goes away, not on each edit (every field that reads it would be drawn
 * again). */
function useFormHostValue(assetBase: string | null): FormHost {
  const ed = useEditor();
  const load = useStableCallback(ed.load);
  const loaded = Object.keys(ed.blocks).join("\n");
  const readOnly = !ed.canWrite;
  return useMemo(() => {
    const names = new Set(loaded.split("\n"));
    return { assetBase, loaded: (n) => names.has(n), load, readOnly };
  }, [assetBase, loaded, load, readOnly]);
}

/** What Studio's form pieces read around them here (a query client, the asset host), for one used outside BlockForm. */
export function FormProviders({ assetBase, children }: { assetBase: string | null; children: ReactNode }) {
  const host = useFormHostValue(assetBase);
  return (
    <QueryClientProvider client={queryClient}>
      <FormHostProvider value={host}>{children}</FormHostProvider>
    </QueryClientProvider>
  );
}

/** A whole block (a section, or a page's own fields) against the schema of its `__resolveType`. */
/** The form's drill-down trail, owned by the panel header when it provides this (the Editor's one breadcrumb). Without
 * it, the form keeps its own trail and shows it inline. */
export const FormCrumbs = createContext<{ crumbs: Crumb[]; setCrumbs(next: Crumb[]): void } | null>(null);

/** What the form's place is made of (its trail and open groups), kept by the panel around it: it outlives the form, which
 * is made again when its block is read again. */
export const FormPlace = createContext<{ crumbs: Crumb[]; setCrumbs(next: Crumb[]): void; expansion: ObjectFieldExpansionStore } | null>(null);

export function BlockForm({
  block,
  value,
  onChange,
  meta,
  assetBase,
  savedBlocks,
  omit = [],
  only,
  inherited,
  expanded,
}: {
  /** The saved block that `value` is, or is a part of: an edit of it alone does not draw the other fields again. */
  block?: string;
  value: Obj;
  onChange(v: Obj): void;
  meta: LiveMeta;
  assetBase: string | null;
  savedBlocks: string[];
  /** Top-level keys drawn elsewhere (a page's `sections`). */
  omit?: string[];
  /** Only these top-level keys (a page's `seo`). */
  only?: string[];
  /** Values the empty top-level fields inherit, shown as hints and never saved (a page's SEO: the global SEO). */
  inherited?: Obj;
  /** The groups that are open at the start. */
  expanded?: readonly string[];
}) {
  const ed = useEditor();
  const rt = typeof value.__resolveType === "string" ? value.__resolveType : "";
  const omitKey = omit.join("|") + "#" + (only?.join("|") ?? "");
  const schema = useMemo(() => {
    const s = rt ? resolveSchema(rt, meta) : null;
    if (!s?.properties || (!omit.length && !only)) return s;
    const properties: Record<string, SchemaProperty> = { ...s.properties };
    for (const k of Object.keys(properties)) if (omit.includes(k) || (only && !only.includes(k))) properties[k] = { ...properties[k]!, hidden: true };
    return { ...s, properties };
  }, [rt, meta, omitKey]);

  // Like Studio's hosted decofile: loaded bodies, and index stubs (type and refs) for the rest.
  const decofile = useDecofile(savedBlocks, block ?? null, true);

  const host = useFormHostValue(assetBase);
  const shared = useContext(FormCrumbs);
  const [ownCrumbs, setOwnCrumbs] = useState<Crumb[]>([]);
  const place = useContext(FormPlace);
  const crumbs = (shared ?? place)?.crumbs ?? ownCrumbs;
  const setCrumbs = (shared ?? place)?.setCrumbs ?? setOwnCrumbs;
  const change = useCallback((v: unknown) => isObj(v) && onChange(v), [onChange]);
  const saveReferenced = useCallback((key: string, data: Obj) => ed.edit(key, data), [ed.edit]);
  // A content link's field (./content-link.tsx): the trail and open groups that show it, taken on the first draw.
  const pending = usePendingField();
  const [target] = useState(() => (pending && schema?.properties ? fieldDeepLinkTarget(pending.path, schema, value, meta) : null));
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!pending || !target) return;
    setCrumbs(target.crumbs);
    const ex = place?.expansion;
    if (ex) for (const p of target.expandedPaths) if (!ex.isExpanded(p)) ex.toggle(p);
    revealField(() => box.current, pending.path);
    pending.done();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Each field's gutter button copies a link to it, where a link can open this form.
  const scope = useLinkScope();
  const linkOf = useContentLink();
  const fieldLink = useMemo(() => (scope && linkOf ? (field: string) => linkOf({ ...scope, field }) : null), [scope?.block, scope?.section, !!linkOf]); // eslint-disable-line react-hooks/exhaustive-deps
  const inheritedValue = useMemo(() => (inherited && Object.keys(inherited).length ? { values: inherited } : null), [inherited]);

  if (!schema || !schema.properties) return <JsonField value={value} onChange={change} />;
  return (
    <QueryClientProvider client={queryClient}>
      <FormHostProvider value={host}>
        <OneToaster />
        <div ref={box} className="flex min-w-0 flex-col gap-3">
          {!shared && <InlineBreadcrumb path={crumbs} onNavigate={setCrumbs} label={tr("schemaForm.formBreadcrumb")} backTitle={tr("schemaForm.upOneLevel")} />}
          {/* The Editor edits Blocks v8 sites only: without this the fields read a hidden list item as v7 does, so it shows
              as open with no image and an empty required field, and the eye wraps it again (variant-pill.tsx does the same). */}
          <BlocksSiteEditorProvider value>
          <NamedRuleSupport meta={meta}>
          <InheritedValuesContext.Provider value={inheritedValue}>
          <FieldLinkProvider value={fieldLink}>
          <SchemaForm
            schema={schema}
            value={value}
            onChange={change}
            persistDefaults={false}
            basePath=""
            breadcrumbPath={crumbs}
            onBreadcrumbChange={setCrumbs}
            meta={meta}
            decofile={decofile}
            onSaveReferencedBlock={saveReferenced}
            previewBaseUrl={assetBase}
            expansion={place?.expansion}
            initialExpandedPaths={place?.expansion ? undefined : target?.expandedPaths ?? expanded}
          />
          </FieldLinkProvider>
          </InheritedValuesContext.Provider>
          </NamedRuleSupport>
          </BlocksSiteEditorProvider>
        </div>
      </FormHostProvider>
    </QueryClientProvider>
  );
}

/** A block whose type has no schema here: its JSON. */
function JsonField({ value, onChange }: { value: unknown; onChange(v: unknown): void }) {
  const [text, setText] = useState(() => JSON.stringify(value ?? null, null, 2));
  const [bad, setBad] = useState(false);
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-xs text-muted-foreground">{bad ? tr("schemaForm.notValidJsonYet") : tr("schemaForm.noSchemaForThisBlocksType")}</p>
      <Textarea
        className={cn("font-mono text-xs", bad && "border-destructive")}
        rows={Math.min(24, text.split("\n").length + 1)}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          try {
            onChange(JSON.parse(e.target.value));
            setBad(false);
          } catch {
            setBad(true);
          }
        }}
      />
    </div>
  );
}
