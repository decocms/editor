// The one variant control of the Editor panel's header: the page's variants at the panel's root, the open section's
// inside it (see variants.ts). The pill names the variant being edited and shown; its menu switches variant, adds one,
// opens the manage screen or removes them all. The manage screen is Studio's variants list and rule editor
// (MultivariateFieldWrapper, vendored), around the page's or section's variants block.
import { tr } from "@/i18n/use-t.ts";
import { MultivariateFieldWrapper, RootVariantFocusProvider } from "@/components/sections-editor/fields/multivariate-field-wrapper";
import { BlocksSiteEditorProvider } from "@/components/sections-editor/blocks-site-editor";
import type { LiveMeta, SchemaProperty } from "@/components/sections-editor/resolve-schema";
import { planVariantMatcherRename, type VariantMatcherOps } from "@/components/sections-editor/variant-matcher-rename";
import { buildMatcherBlockReference } from "@/components/sections-editor/matcher-rules";
import { updateVariantRule, type MultivariateWrapper } from "@/components/sections-editor/fields/media-variants";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@decocms/ui/components/dropdown-menu.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { ChevronDown, CreditCardSearch, Plus, Settings01, Trash01 } from "@untitledui/icons";
import { toast } from "sonner";
import { NamedRuleSupport } from "./named-rules";
import { FormProviders } from "./schema-form";
import type { Multivariate, VariantEntry } from "./variants";

type Obj = Record<string, unknown>;

function LiveDot({ live }: { live: boolean }) {
  return <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", live ? "bg-success shadow-[0_0_6px] shadow-success" : "bg-muted-foreground/50")} />;
}

/** The header's outline pill: "+ variant" and "SEO" share it. */
const PILL_OUTLINE = "inline-flex h-7 shrink-0 items-center gap-1 rounded-full border border-border bg-background px-2.5 text-xs text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground disabled:pointer-events-none disabled:opacity-50";

/** The header's "⋯" in the same outline, as a round icon button. */
export const PILL_ICON_OUTLINE = "size-7 rounded-full border border-border bg-background text-muted-foreground hover:border-foreground/30 hover:bg-background hover:text-foreground";

/** "SEO": opens the page's SEO form, as Studio's "Edit SEO"; the tooltip shows the page's effective title. */
export function SeoPill({ title, onOpen }: { title?: string; onOpen(): void }) {
  return (
    <button type="button" onClick={onOpen} className={PILL_OUTLINE} title={title ? `${tr("content.seo")}: ${title}` : tr("content.editSeo")} aria-label={tr("content.editSeo")}>
      <CreditCardSearch className="size-3.5" />
      {tr("content.seo")}
    </button>
  );
}

/** "+ variant": the slot's control when the page or section has no variants. */
export function AddVariantPill({ onAdd, disabled }: { onAdd(): void; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onAdd}
      disabled={disabled}
      className={PILL_OUTLINE}
    >
      <Plus className="size-3.5" />
      {tr("variantPill.variant")}
    </button>
  );
}

/** The pill: live dot, the active variant's name, its rule, how many others, and the menu. */
export function VariantPill({
  entries,
  active,
  onSelect,
  onAdd,
  onManage,
  onRemoveAll,
  readOnly,
}: {
  readOnly?: boolean;
  entries: VariantEntry[];
  active: number;
  onSelect(index: number): void;
  onAdd(): void;
  onManage(): void;
  onRemoveAll(): void;
}) {
  const a = entries[active];
  if (!a) return <AddVariantPill onAdd={onAdd} disabled={readOnly} />;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={tr("variantPill.variant2", { label: a.label })}
          data-testid="variant-pill"
          className="inline-flex h-7 max-w-[180px] min-w-0 shrink items-center gap-1.5 rounded-full border border-border bg-background pr-1.5 pl-2.5 text-xs whitespace-nowrap transition-colors hover:border-foreground/30"
        >
          <LiveDot live={a.live} />
          <span className="min-w-0 truncate font-medium text-brand-foreground dark:text-brand">{a.label}</span>
          {a.rule && <span className="min-w-0 truncate text-[10.5px] text-muted-foreground">{a.rule}</span>}
          {entries.length > 1 && <span className="shrink-0 rounded-full bg-muted px-1.5 text-[10.5px] text-muted-foreground tabular-nums">+{entries.length - 1}</span>}
          <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">{tr("variantPill.variants")}</DropdownMenuLabel>
        {entries.map((v, i) => (
          <DropdownMenuItem key={i} onSelect={() => onSelect(i)} className={cn("gap-2", i === active && "bg-accent")}>
            <LiveDot live={v.live} />
            <span className={cn("min-w-0 truncate", i === active && "font-medium text-brand-foreground dark:text-brand")}>{v.label}</span>
            {v.rule && <span className="ml-auto min-w-0 truncate text-[10.5px] text-muted-foreground">{v.rule}</span>}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={readOnly} onSelect={onAdd}>
          <Plus className="size-3.5" /> {tr("variantPill.variant")}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onManage}>
          <Settings01 className="size-3.5" /> {tr("variantPill.manageVariants")}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" disabled={readOnly} onSelect={onRemoveAll}>
          <Trash01 className="size-3.5" /> {tr("variantPill.removeAll")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const NO_SCHEMA = {} as SchemaProperty;

/** The manage screen: Studio's variants list (select, rename, duplicate, delete, reorder, add, remove all) and the
 * open variant's rule. `onChange` gets the new block, or the plain value "Remove all" leaves. */
export function VariantManager({
  listKey,
  value,
  index,
  onIndex,
  onChange,
  meta,
  decofile,
  assetBase,
  onSaveBlock,
}: {
  listKey: string;
  value: Multivariate;
  index: number;
  onIndex(index: number): void;
  onChange(next: unknown): void;
  meta: LiveMeta;
  decofile: Obj;
  assetBase: string | null;
  onSaveBlock(key: string, body: Obj): void;
}) {
  // Rename names the variant's rule: a saved rule block (Studio's planVariantMatcherRename).
  const ops: VariantMatcherOps = {
    rename: async (wrapper, i, name) => {
      const rule = (wrapper as unknown as MultivariateWrapper).variants[i]?.rule;
      const plan = planVariantMatcherRename(rule, name, decofile, meta);
      if (plan.kind === "error") return void toast.error(plan.message ?? tr("variantPill.thisVariantsRuleCantBeNamed"));
      if (plan.kind === "inline") onChange(updateVariantRule(wrapper as unknown as MultivariateWrapper, i, plan.inlinedRule));
      else if (plan.kind === "updateBlock") onSaveBlock(plan.blockKey, plan.blockData);
      else if (plan.kind === "createBlock") {
        onSaveBlock(plan.blockId, plan.blockData);
        onChange(updateVariantRule(wrapper as unknown as MultivariateWrapper, i, plan.reference));
      }
    },
    selectGlobal: async (wrapper, i, key) => onChange(updateVariantRule(wrapper as unknown as MultivariateWrapper, i, buildMatcherBlockReference(key))),
  };
  return (
    <FormProviders assetBase={assetBase}>
      <BlocksSiteEditorProvider value>
        <RootVariantFocusProvider value={{ index, remember: onIndex }}>
          <NamedRuleSupport meta={meta}>
          <div className="py-2">
            <MultivariateFieldWrapper
              key={listKey}
              multivariateResolveType={value.__resolveType}
              schema={NO_SCHEMA}
              value={value}
              onChange={onChange}
              path=""
              label={tr("variantPill.variants")}
              meta={meta}
              decofile={decofile}
              onSaveReferencedBlock={onSaveBlock}
              onVariantMatcherOp={ops}
              renderInnerField={() => null}
            />
          </div>
          </NamedRuleSupport>
        </RootVariantFocusProvider>
      </BlocksSiteEditorProvider>
    </FormProviders>
  );
}
