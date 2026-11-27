// The block form: renders a value against its resolved JSON schema (Studio's resolveSchema), with the same field kinds
// as Studio's sections editor (string formats, number, boolean, enum, object, array, block-ref, inline union, lazy).
import { applySchemaDefaults } from "@/components/sections-editor/schema-defaults";
import { isLazyFieldSchema, unwrapLazy, wrapLazy } from "@/components/sections-editor/lazy-value";
import { resolveSchema, resolveSchemaRef, type LiveMeta, type SchemaProperty } from "@/components/sections-editor/resolve-schema";
import { Button } from "@decocms/ui/components/button.tsx";
import { Input } from "@decocms/ui/components/input.tsx";
import { Label } from "@decocms/ui/components/label.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@decocms/ui/components/select.tsx";
import { Switch } from "@decocms/ui/components/switch.tsx";
import { Textarea } from "@decocms/ui/components/textarea.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { ArrowDown, ArrowUp, ChevronRight, Plus, Trash01 } from "@untitledui/icons";
import { AssetPicker, useAssets } from "./assets";
import { createContext, useContext, useMemo, useState, type ReactNode } from "react";

interface FormEnv {
  meta: LiveMeta;
  /** Origin that relative asset paths (`/img/x.webp`) load from, for thumbnails. */
  assetBase: string | null;
  /** Saved block names, offered in block-ref pickers. */
  savedBlocks: string[];
}

const Env = createContext<FormEnv | null>(null);
const useEnv = () => useContext(Env)!;

const HIDDEN_KEYS = new Set(["__resolveType", "@type"]);
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/** A whole block (a section, or a page's own fields) against the schema of its `__resolveType`. */
export function BlockForm({
  value,
  onChange,
  meta,
  assetBase,
  savedBlocks,
  omit = [],
}: {
  value: Obj;
  onChange(v: Obj): void;
  meta: LiveMeta;
  assetBase: string | null;
  savedBlocks: string[];
  /** Top-level keys drawn elsewhere (a page's `sections`). */
  omit?: string[];
}) {
  const rt = typeof value.__resolveType === "string" ? value.__resolveType : "";
  const schema = useMemo(() => (rt ? resolveSchema(rt, meta) : null), [rt, meta]);
  const env = useMemo(() => ({ meta, assetBase, savedBlocks }), [meta, assetBase, savedBlocks]);
  if (!schema || schema.type !== "object" || !schema.properties) {
    return (
      <Env.Provider value={env}>
        <JsonField label="Value" value={value} onChange={(v) => isObj(v) && onChange(v)} />
      </Env.Provider>
    );
  }
  return (
    <Env.Provider value={env}>
      <ObjectFields schema={schema} value={value} onChange={onChange} omit={omit} />
    </Env.Provider>
  );
}

function ObjectFields({ schema, value, onChange, omit = [] }: { schema: SchemaProperty; value: Obj; onChange(v: Obj): void; omit?: string[] }) {
  const props = Object.entries(schema.properties ?? {}).filter(([k, s]) => !HIDDEN_KEYS.has(k) && !s.hidden && !omit.includes(k));
  return (
    <div className="flex flex-col gap-4">
      {props.map(([key, s]) => (
        <Field
          key={key}
          name={key}
          schema={s}
          required={schema.required?.includes(key)}
          value={value[key]}
          onChange={(v) => {
            const next = { ...value };
            if (v === undefined) delete next[key];
            else next[key] = v;
            onChange(next);
          }}
        />
      ))}
      {props.length === 0 && <p className="text-sm text-muted-foreground">This block has no fields.</p>}
    </div>
  );
}

interface FieldProps {
  name: string;
  schema: SchemaProperty;
  value: unknown;
  onChange(v: unknown): void;
  required?: boolean;
}

function titleOf(name: string, schema: SchemaProperty) {
  return schema.title || name.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[-_]/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

function FieldShell({ label, description, htmlFor, children, inline }: { label: string; description?: string; htmlFor?: string; children: ReactNode; inline?: boolean }) {
  if (inline)
    return (
      <div className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-1">
          <Label htmlFor={htmlFor}>{label}</Label>
          {description && <p className="text-xs text-muted-foreground">{description}</p>}
        </div>
        {children}
      </div>
    );
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {description && <p className="text-xs text-muted-foreground">{description}</p>}
    </div>
  );
}

let idSeq = 0;
const useId = () => useState(() => `f${++idSeq}`)[0];

function Field(p: FieldProps): ReactNode {
  const { meta } = useEnv();
  let { schema } = p;
  if (schema.recursiveRef && !schema.properties) schema = { ...resolveSchemaRef(schema.recursiveRef, meta), title: schema.title };
  const label = titleOf(p.name, schema);

  // Lazy<T>: the form of T, stored as { __resolveType: "lazy", value }.
  if (isLazyFieldSchema(schema)) {
    const inner = schema.properties?.value ?? { type: "object" };
    return <Field {...p} schema={{ ...inner, title: schema.title ?? inner.title }} value={unwrapLazy(p.value)} onChange={(v) => p.onChange(wrapLazy(v))} />;
  }
  // A union that also accepts loaders, when the stored value is a reference: the picker.
  if (schema.loaderRef && isObj(p.value) && typeof p.value.__resolveType === "string") return <BlockRefField {...p} schema={schema.loaderRef} />;
  if (schema.type === "block-ref") return <BlockRefField {...p} />;
  if (schema.type === "inline-union") return <InlineUnionField {...p} />;
  if (schema.enum && schema.enum.length) return <EnumField {...p} schema={schema} label={label} />;
  switch (schema.type) {
    case "boolean":
      return <BooleanField {...p} schema={schema} label={label} />;
    case "number":
    case "integer":
      return <NumberField {...p} schema={schema} label={label} />;
    case "string":
      return <StringField {...p} schema={schema} label={label} />;
    case "object":
      return <ObjectField {...p} schema={schema} label={label} />;
    case "array":
      return <ArrayField {...p} schema={schema} label={label} />;
    default:
      return <JsonField label={label} value={p.value} onChange={p.onChange} description={schema.description} />;
  }
}

function StringField({ schema, value, onChange, label }: FieldProps & { label: string }) {
  const id = useId();
  const { assetBase } = useEnv();
  const v = typeof value === "string" ? value : value == null ? "" : String(value);
  const set = (s: string) => onChange(s === "" && !schema.default ? undefined : s);
  const f = schema.format ?? "";
  if (["textarea", "markdown", "rich-text", "rich-text-inline", "html", "code", "css"].includes(f))
    return (
      <FieldShell label={label} description={schema.description} htmlFor={id}>
        <Textarea id={id} value={v} rows={f === "rich-text-inline" ? 2 : 4} onChange={(e) => set(e.target.value)} className={cn(f === "code" || f === "css" ? "font-mono text-xs" : "")} />
      </FieldShell>
    );
  if (f === "color" || f === "color-input")
    return (
      <FieldShell label={label} description={schema.description} htmlFor={id}>
        <div className="flex items-center gap-2">
          <input type="color" aria-label={label} value={/^#[0-9a-f]{6}$/i.test(v) ? v : "#000000"} onChange={(e) => set(e.target.value)} className="h-8 w-10 rounded border border-border bg-transparent" />
          <Input id={id} value={v} onChange={(e) => set(e.target.value)} placeholder="#000000" />
        </div>
      </FieldShell>
    );
  if (f === "image-uri" || f === "video-uri" || f === "file-uri")
    return <MediaField id={id} label={label} description={schema.description} value={v} onChange={set} kind={f} assetBase={assetBase} />;
  const type = f === "date" ? "date" : f === "date-time" ? "datetime-local" : f === "uri" || f === "url" ? "url" : "text";
  return (
    <FieldShell label={label} description={schema.description} htmlFor={id}>
      <Input id={id} type={type} value={v} onChange={(e) => set(e.target.value)} />
    </FieldShell>
  );
}

function MediaField({ id, label, description, value, onChange, kind, assetBase }: { id: string; label: string; description?: string; value: string; onChange(v: string): void; kind: string; assetBase: string | null }) {
  const assets = useAssets();
  const [open, setOpen] = useState(false);
  const src = value && assetBase && value.startsWith("/") ? new URL(value, assetBase).toString() : value;
  return (
    <FieldShell label={label} description={description} htmlFor={id}>
      <div className="flex items-center gap-2">
        {kind === "image-uri" && (
          <button type="button" className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-muted" onClick={() => assets && setOpen(true)} aria-label="Choose an image">
            {src && <img src={src} alt="" className="size-full object-cover" />}
          </button>
        )}
        <Input id={id} value={value} onChange={(e) => onChange(e.target.value)} placeholder="https://… or /path/to/file" />
        {assets && (
          <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
            Choose
          </Button>
        )}
      </div>
      {assets && <AssetPicker open={open} onOpenChange={setOpen} onPick={onChange} />}
    </FieldShell>
  );
}

function NumberField({ schema, value, onChange, label }: FieldProps & { label: string }) {
  const id = useId();
  return (
    <FieldShell label={label} description={schema.description} htmlFor={id}>
      <Input
        id={id}
        type="number"
        value={typeof value === "number" ? value : ""}
        onChange={(e) => onChange(e.target.value === "" ? undefined : schema.type === "integer" ? parseInt(e.target.value, 10) : Number(e.target.value))}
      />
    </FieldShell>
  );
}

function BooleanField({ schema, value, onChange, label }: FieldProps & { label: string }) {
  const id = useId();
  return (
    <FieldShell label={label} description={schema.description} htmlFor={id} inline>
      <Switch id={id} checked={value === true} onCheckedChange={(c) => onChange(c)} />
    </FieldShell>
  );
}

function EnumField({ schema, value, onChange, label, required }: FieldProps & { label: string }) {
  const options = schema.enum ?? [];
  const NONE = "\u0000none";
  return (
    <FieldShell label={label} description={schema.description}>
      <Select value={value === undefined ? NONE : JSON.stringify(value)} onValueChange={(s) => onChange(s === NONE ? undefined : JSON.parse(s))}>
        <SelectTrigger className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {!required && <SelectItem value={NONE}>None</SelectItem>}
          {options.map((o) => (
            <SelectItem key={JSON.stringify(o)} value={JSON.stringify(o)}>
              {String(o)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </FieldShell>
  );
}

/** A collapsible group, closed by default after the first level (like Studio's object rows). */
function Group({ label, summary, children, defaultOpen = false, actions }: { label: string; summary?: string; children: ReactNode; defaultOpen?: boolean; actions?: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="rounded-lg border border-border">
      <div className="flex items-center gap-1 pr-1">
        <button type="button" className="flex min-w-0 flex-1 items-center gap-2 px-3 py-2 text-left text-sm" onClick={() => setOpen(!open)} aria-expanded={open}>
          <ChevronRight size={14} className={cn("shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
          <span className="font-medium text-foreground">{label}</span>
          {summary && !open && <span className="min-w-0 truncate text-xs text-muted-foreground">{summary}</span>}
        </button>
        {actions}
      </div>
      {open && <div className="border-t border-border p-3">{children}</div>}
    </div>
  );
}

function summaryOf(v: unknown, schema?: SchemaProperty): string {
  if (!isObj(v)) return typeof v === "string" ? v : "";
  if (schema?.titleBy && typeof v[schema.titleBy] === "string") return v[schema.titleBy] as string;
  for (const k of ["title", "label", "name", "text", "alt", "href"]) if (typeof v[k] === "string" && v[k]) return v[k] as string;
  return "";
}

function ObjectField({ schema, value, onChange, label }: FieldProps & { label: string }) {
  const { meta } = useEnv();
  const obj = isObj(value) ? value : {};
  if (!schema.properties || Object.keys(schema.properties).length === 0) return <JsonField label={label} value={value} onChange={onChange} description={schema.description} />;
  return (
    <Group label={label} summary={summaryOf(obj, schema)}>
      <ObjectFields schema={schema} value={(applySchemaDefaults(schema, obj, meta) as Obj) ?? obj} onChange={onChange} />
    </Group>
  );
}

function ArrayField({ schema, value, onChange, label }: FieldProps & { label: string }) {
  const { meta } = useEnv();
  const items = Array.isArray(value) ? value : [];
  const item = schema.items ?? { type: "string" };
  const set = (next: unknown[]) => onChange(next);
  const blank = (): unknown =>
    item.type === "object" ? applySchemaDefaults(item, {}, meta) : item.type === "string" ? "" : item.type === "number" ? 0 : item.type === "boolean" ? false : {};
  return (
    <Group label={label} summary={`${items.length} item${items.length === 1 ? "" : "s"}`} defaultOpen={items.length > 0 && items.length <= 3}>
      <div className="flex flex-col gap-2">
        {items.map((v, i) => {
          const controls = (
            <div className="flex shrink-0 items-center">
              <Button type="button" variant="ghost" size="icon-xs" aria-label="Move up" disabled={i === 0} onClick={() => set(move(items, i, i - 1))}>
                <ArrowUp size={12} />
              </Button>
              <Button type="button" variant="ghost" size="icon-xs" aria-label="Move down" disabled={i === items.length - 1} onClick={() => set(move(items, i, i + 1))}>
                <ArrowDown size={12} />
              </Button>
              <Button type="button" variant="ghost" size="icon-xs" aria-label="Remove" onClick={() => set(items.filter((_, j) => j !== i))}>
                <Trash01 size={12} />
              </Button>
            </div>
          );
          if (item.type === "object" || item.type === "block-ref" || item.type === "inline-union" || isLazyFieldSchema(item))
            return (
              <Group key={i} label={summaryOf(unwrapLazy(v), item) || `${titleOf("item", item)} ${i + 1}`} actions={controls}>
                <Field name={`${i}`} schema={{ ...item, title: " " }} value={v} onChange={(nv) => set(items.map((x, j) => (j === i ? nv : x)))} />
              </Group>
            );
          return (
            <div key={i} className="flex items-end gap-1">
              <div className="min-w-0 flex-1">
                <Field name={`${label} ${i + 1}`} schema={item} value={v} onChange={(nv) => set(items.map((x, j) => (j === i ? nv : x)))} />
              </div>
              {controls}
            </div>
          );
        })}
        <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => set([...items, blank()])}>
          <Plus size={14} /> Add
        </Button>
      </div>
    </Group>
  );
}

function move<T>(a: T[], from: number, to: number): T[] {
  const next = a.slice();
  const [x] = next.splice(from, 1);
  next.splice(to, 0, x as T);
  return next;
}

/** A union of block types (sections, loaders, matchers) or saved blocks: pick one, then fill its form. */
function BlockRefField({ name, schema, value, onChange }: FieldProps) {
  const { meta, savedBlocks } = useEnv();
  const label = titleOf(name, schema);
  const v = isObj(value) ? value : null;
  const rt = typeof v?.__resolveType === "string" ? v.__resolveType : "";
  const branches = schema.anyOfRefs ?? [];
  const branch = branches.find((b) => b.resolveType === rt);
  const isSaved = !branch && rt !== "" && savedBlocks.includes(rt);
  const branchSchema = branch?.schema ?? (rt && !isSaved ? resolveSchema(rt, meta) : null);
  const NONE = "\u0000none";
  const pick = (next: string) => {
    if (next === NONE) return onChange(undefined);
    if (savedBlocks.includes(next) && !branches.some((b) => b.resolveType === next)) return onChange({ __resolveType: next });
    const b = branches.find((x) => x.resolveType === next);
    const base: Obj = { __resolveType: next };
    if (schema.discriminatorKey && b?.discriminatorValue) base[schema.discriminatorKey] = b.discriminatorValue;
    onChange(applySchemaDefaults(b?.schema ?? resolveSchema(next, meta), base, meta));
  };
  const selector = (
    <Select value={rt || NONE} onValueChange={pick}>
      <SelectTrigger className="w-full">
        <SelectValue placeholder="Choose…" />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NONE}>None</SelectItem>
        {branches.map((b) => (
          <SelectItem key={b.resolveType} value={b.resolveType}>
            {b.title || b.resolveType}
          </SelectItem>
        ))}
        {rt && !branch && (
          <SelectItem value={rt}>
            {isSaved ? `Saved block: ${rt}` : rt}
          </SelectItem>
        )}
      </SelectContent>
    </Select>
  );
  const body =
    branchSchema && branchSchema.type === "object" && branchSchema.properties && v ? (
      <ObjectFields schema={branchSchema} value={v} onChange={(nv) => onChange({ ...nv, __resolveType: rt })} />
    ) : isSaved ? (
      <p className="text-xs text-muted-foreground">Uses the saved block “{rt}”. Edit it from the block list.</p>
    ) : null;
  return (
    <Group label={label} summary={branch?.title ?? rt} defaultOpen={!schema.title?.trim()}>
      <div className="flex flex-col gap-3">
        {selector}
        {body}
      </div>
    </Group>
  );
}

function InlineUnionField({ name, schema, value, onChange }: FieldProps) {
  const label = titleOf(name, schema);
  const branches = schema.inlineUnionBranches ?? [];
  const v = isObj(value) ? value : {};
  const matches = (b: (typeof branches)[number]) => Object.entries(b.discriminators ?? {}).every(([k, d]) => v[k] === d);
  const idx = Math.max(0, branches.findIndex(matches));
  const branch = branches[idx];
  return (
    <Group label={label} summary={branch?.title}>
      <div className="flex flex-col gap-3">
        <Select value={String(idx)} onValueChange={(s) => onChange({ ...(branches[Number(s)]?.discriminators ?? {}) })}>
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {branches.map((b, i) => (
              <SelectItem key={i} value={String(i)}>
                {b.title}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {branch?.schema?.properties && <ObjectFields schema={branch.schema} value={v} onChange={onChange} />}
      </div>
    </Group>
  );
}

/** The fallback for a value the schema does not describe: edit it as JSON. */
function JsonField({ label, value, onChange, description }: { label: string; value: unknown; onChange(v: unknown): void; description?: string }) {
  const id = useId();
  const [text, setText] = useState(() => JSON.stringify(value ?? null, null, 2));
  const [bad, setBad] = useState(false);
  return (
    <FieldShell label={label} description={bad ? "Not valid JSON yet." : description} htmlFor={id}>
      <Textarea
        id={id}
        className={cn("font-mono text-xs", bad && "border-destructive")}
        rows={Math.min(12, text.split("\n").length + 1)}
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
    </FieldShell>
  );
}
