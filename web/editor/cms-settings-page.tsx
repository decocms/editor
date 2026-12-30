// The site's Settings (Content → Settings): Studio's CmsSettingsPage (apps/web/src/components/sandbox/content/
// cms-settings-page.tsx), ported. The page, its rows, strings and rules are Studio's; only the save differs: an edit goes
// into the open draft through the editor's autosave (Studio: useDebouncedSaveBlock), published with Review changes.
import { tr } from "@/i18n/use-t.ts";
import { type ReactNode, useId, useState } from "react";
import { Badge } from "@decocms/ui/components/badge.tsx";
import { Button } from "@decocms/ui/components/button.tsx";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  Input,
} from "@decocms/ui/components/input.tsx";
import { Label } from "@decocms/ui/components/label.tsx";
import { Switch } from "@decocms/ui/components/switch.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import {
  SettingsCard,
  SettingsCardItem,
  SettingsSection,
} from "@/components/settings/settings-section";
import { useT } from "@/i18n/use-t.ts";
import { SaveStatus } from "@/components/sandbox/content/blog/save-status";
import {
  applyCmsSettingsEdits,
  CMS_SETTINGS_BLOCK_KEY,
  type CmsSettingsEdits,
  type CmsSettingsFieldId,
  type CmsSettingsFieldState,
  isCollectorUrl,
  isUnchangedCmsSettingsEdit,
  percentToRate,
  rateToPercent,
  readCmsSettingsField,
} from "@/components/sandbox/content/cms-settings";
import { DraftFailed } from "./draft-bar";
import { lockedByLink, useEditor } from "./store";
import { useEffect } from "react";
import { Skeleton } from "@decocms/ui/components/skeleton.tsx";
import { hasCmsSettingsType, readCmsSettingsBlock } from "@/components/sandbox/content/cms-settings";
import { BlockEditor, type Screen } from "./content";

type Props = {
  /** The `CMS` block, or a stand-in holding only its type when absent. */
  block: Record<string, unknown>;
  /** The block's generic form, for what this page shows read-only. */
  onOpenForm: () => void;
};

/**
 * The site's Settings as a page of their own: telemetry and analytics, one
 * card each, a row per field. Only the fields changed here are written
 * (the rest of the block, defaults included, stays as saved), and a field
 * set with variants shows read-only with the way to the block's form.
 * A new draft (or a discard, which reloads the block) starts the form again.
 */
export function CmsSettingsPage(props: Props) {
  const ed = useEditor();
  return <CmsSettingsPageForm key={ed.draft?.name ?? ""} {...props} />;
}

function CmsSettingsPageForm({ block, onOpenForm }: Props) {
  const t = useT();
  const ed = useEditor();
  const isPending = ed.save.kind === "saving";
  // What was changed here, field by field: the only fields a save writes.
  const [edits, setEdits] = useState<CmsSettingsEdits>({});

  const stateOf = (id: CmsSettingsFieldId): CmsSettingsFieldState => {
    const saved = readCmsSettingsField(block, id);
    if (saved.kind === "locked" || !Object.hasOwn(edits, id)) return saved;
    const edited = edits[id];
    return edited === undefined
      ? readCmsSettingsField({}, id)
      : {
          kind: "value",
          value: edited as boolean | number | string,
          isDefault: false,
        };
  };
  // The block as the page opened it: a field it left out and set back to
  // its default is left out again, not written.
  const [opened] = useState(block);
  const edit = (id: CmsSettingsFieldId, input: unknown) => {
    const was = readCmsSettingsField(opened, id);
    const value =
      was.kind === "value" && was.isDefault && input === was.value
        ? undefined
        : input;
    const next = { ...edits, [id]: value };
    // Back to what is saved (off and on again): nothing to write for it.
    if (isUnchangedCmsSettingsEdit(block, id, value)) delete next[id];
    setEdits(next);
    // No edit left: the block as saved (a block not saved yet is not created).
    if (Object.keys(next).length > 0) {
      ed.edit(CMS_SETTINGS_BLOCK_KEY, applyCmsSettingsEdits(block, next));
    } else if (ed.blocks[CMS_SETTINGS_BLOCK_KEY]) {
      ed.edit(CMS_SETTINGS_BLOCK_KEY, block);
    }
  };
  // A switch that is off (or set with variants: on for some) turns off what
  // depends on it only when it is plainly off.
  const isOff = (id: CmsSettingsFieldId) => {
    const state = stateOf(id);
    return state.kind === "value" && state.value === false;
  };
  const telemetryOff = isOff("telemetry.enabled");
  const analyticsOff = isOff("analytics.enabled");

  /** A field's row: its control, or read-only when set with variants. */
  const field = (
    id: CmsSettingsFieldId,
    render: (state: FieldValue, rowProps: RowProps) => ReactNode,
    disabled = false,
  ) => {
    const state = stateOf(id);
    const rowProps: RowProps = {
      label: t(`sandbox.cmsSettingsPage.${id}.label`),
      help: t(`sandbox.cmsSettingsPage.${id}.help`),
      disabled: disabled || !ed.canWrite,
    };
    if (state.kind === "locked") {
      return (
        <SettingsCardItem
          key={id}
          title={
            <span className="flex items-center gap-2">
              {rowProps.label}
              <Badge variant="muted" size="sm">
                {t("sandbox.cmsSettingsPage.variants")}
              </Badge>
            </span>
          }
          description={t(
            state.reason === "variants"
              ? "sandbox.cmsSettingsPage.locked.variants"
              : "sandbox.cmsSettingsPage.locked.other",
          )}
          action={
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onOpenForm}
            >
              {t("sandbox.cmsSettingsPage.openForm")}
            </Button>
          }
        />
      );
    }
    return render(state, rowProps);
  };

  return (
    <div className="flex flex-col gap-8" data-testid="cms-settings-page">
      {/* Studio's view intro and save status, as a row of the Settings section (its header holds the draft bar). */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4">
        <p className="min-w-0 flex-1 text-sm text-muted-foreground">{t("sandbox.cmsSettingsPage.intro")}</p>
        <SaveStatus isPending={isPending} isError={ed.save.kind === "error"} />
        {lockedByLink(ed) && <p role="note" className="w-full text-sm text-muted-foreground">{tr("linked.settingsLocked")}</p>}
      </div>
          <SettingsSection
            title={t("sandbox.cmsSettingsPage.telemetry.title")}
            description={t("sandbox.cmsSettingsPage.telemetry.description")}
          >
            <SettingsCard>
              {field("telemetry.enabled", (state, row) => (
                <SwitchRow
                  key="telemetry.enabled"
                  {...row}
                  checked={state.value === true}
                  onChange={(v) => edit("telemetry.enabled", v)}
                />
              ))}
              {field(
                "telemetry.metrics",
                (state, row) => (
                  <SwitchRow
                    key="telemetry.metrics"
                    {...row}
                    checked={state.value === true}
                    onChange={(v) => edit("telemetry.metrics", v)}
                  />
                ),
                telemetryOff,
              )}
              {RATE_FIELDS.map((id) =>
                field(
                  id,
                  (state, row) => (
                    <RateRow
                      key={id}
                      {...row}
                      rate={state.value as number}
                      onChange={(rate) => edit(id, rate)}
                    />
                  ),
                  telemetryOff,
                ),
              )}
            </SettingsCard>
          </SettingsSection>
          <SettingsSection
            title={t("sandbox.cmsSettingsPage.analytics.title")}
            description={t("sandbox.cmsSettingsPage.analytics.description")}
          >
            <SettingsCard>
              {field("analytics.enabled", (state, row) => (
                <SwitchRow
                  key="analytics.enabled"
                  {...row}
                  checked={state.value === true}
                  onChange={(v) => edit("analytics.enabled", v)}
                />
              ))}
              {field(
                "analytics.collector",
                (state, row) => (
                  <CollectorRow
                    key="analytics.collector"
                    {...row}
                    value={state.value as string}
                    // Empty: the default collector, so the field is removed.
                    onChange={(url) =>
                      edit("analytics.collector", url === "" ? undefined : url)
                    }
                  />
                ),
                analyticsOff,
              )}
            </SettingsCard>
          </SettingsSection>
    </div>
  );
}

const RATE_FIELDS = [
  "telemetry.errorSampleRate",
  "telemetry.traceSampleRate",
] as const;

type FieldValue = Extract<CmsSettingsFieldState, { kind: "value" }>;

interface RowProps {
  label: string;
  help: string;
  /** Off while the switch it depends on is off. */
  disabled: boolean;
}

/** A row's ids: its control, and the help and error that describe it. */
function useRowIds() {
  const id = useId();
  return { control: id, help: `${id}-help`, error: `${id}-error` };
}
type RowIds = ReturnType<typeof useRowIds>;

/** What a row's control is described by: its help, and its error when shown. */
function describedBy(ids: RowIds, error: string | null | undefined) {
  return error ? `${ids.help} ${ids.error}` : ids.help;
}

function FieldRow({
  ids,
  label,
  help,
  disabled,
  error,
  control,
}: RowProps & {
  ids: RowIds;
  error?: string | null;
  control: ReactNode;
}) {
  return (
    <SettingsCardItem
      className={cn(disabled && "opacity-60")}
      title={<Label htmlFor={ids.control}>{label}</Label>}
      description={<span id={ids.help}>{help}</span>}
      action={control}
    >
      {error && (
        <p
          id={ids.error}
          role="alert"
          className="mt-1 text-xs text-destructive"
        >
          {error}
        </p>
      )}
    </SettingsCardItem>
  );
}

function SwitchRow({
  checked,
  onChange,
  ...row
}: RowProps & { checked: boolean; onChange: (checked: boolean) => void }) {
  const ids = useRowIds();
  return (
    <FieldRow
      {...row}
      ids={ids}
      control={
        <Switch
          id={ids.control}
          aria-describedby={describedBy(ids, null)}
          checked={checked}
          disabled={row.disabled}
          onCheckedChange={onChange}
        />
      }
    />
  );
}

/**
 * A sample rate as a percentage: 0.05 shows as 5, and what is typed is
 * stored as a rate (5 → 0.05) once it is a number from 0 to 100.
 */
function RateRow({
  rate,
  onChange,
  ...row
}: RowProps & { rate: number; onChange: (rate: number) => void }) {
  const t = useT();
  const ids = useRowIds();
  // What is typed, until the field is left (a half-typed "0." stays).
  const [text, setText] = useState<string | null>(null);
  const shown = text ?? String(rateToPercent(rate));
  // Emptied to type a new number: not an error, and leaving it empty
  // brings the saved percentage back.
  const invalid =
    text !== null && text.trim() !== "" && percentToRate(text) === null;
  const error = invalid ? t("sandbox.cmsSettingsPage.invalidRate") : null;
  return (
    <FieldRow
      {...row}
      ids={ids}
      error={error}
      control={
        <InputGroup size="sm" className="w-28">
          <InputGroupInput
            id={ids.control}
            aria-describedby={describedBy(ids, error)}
            type="number"
            inputMode="decimal"
            min={0}
            max={100}
            step={0.1}
            value={shown}
            disabled={row.disabled}
            aria-invalid={invalid || undefined}
            className="text-right tabular-nums"
            onChange={(e) => {
              const next = e.target.value;
              setText(next);
              const parsed = percentToRate(next);
              if (parsed !== null && parsed !== rate) onChange(parsed);
            }}
            onBlur={() => {
              if (!invalid) setText(null);
            }}
          />
          <InputGroupAddon className="pr-2 text-muted-foreground">
            %
          </InputGroupAddon>
        </InputGroup>
      }
    />
  );
}

function CollectorRow({
  value,
  onChange,
  ...row
}: RowProps & { value: string; onChange: (url: string) => void }) {
  const t = useT();
  const ids = useRowIds();
  // What is typed: saved once it is empty or a full address.
  const [text, setText] = useState<string | null>(null);
  const shown = text ?? value;
  const invalid = !isCollectorUrl(shown);
  const error = invalid ? t("sandbox.cmsSettingsPage.invalidUrl") : null;
  return (
    <FieldRow
      {...row}
      ids={ids}
      error={error}
      control={
        <Input
          id={ids.control}
          aria-describedby={describedBy(ids, error)}
          type="url"
          size="sm"
          className="w-64"
          value={shown}
          disabled={row.disabled}
          aria-invalid={invalid || undefined}
          placeholder={t(
            "sandbox.cmsSettingsPage.analytics.collector.placeholder",
          )}
          onChange={(e) => {
            const next = e.target.value;
            setText(next);
            if (isCollectorUrl(next) && next.trim() !== value) {
              onChange(next.trim());
            }
          }}
        />
      }
    />
  );
}

/**
 * Studio's CmsSettingsEditor (standalone), inside the editor's Settings: the page, a conflict message, or the block's
 * generic form for what the page shows read-only. Nothing when the site's framework has no `cms-settings` type.
 */
export function CmsSettings() {
  const ed = useEditor();
  const [form, setForm] = useState(false);
  const [screen, setScreen] = useState<Screen>({ kind: "list" });
  const saved = !!ed.index && (Object.hasOwn(ed.index.entries, CMS_SETTINGS_BLOCK_KEY) || Object.hasOwn(ed.index.draft, CMS_SETTINGS_BLOCK_KEY));
  const loaded = ed.blocks[CMS_SETTINGS_BLOCK_KEY];
  useEffect(() => {
    void ed.ensureDraft({ auto: true }).catch(() => {});
  }, [ed.ensureDraft]);
  useEffect(() => {
    if (saved && !loaded) void ed.load([CMS_SETTINGS_BLOCK_KEY]).catch(() => {});
  }, [saved, loaded, ed.load]);
  if (!hasCmsSettingsType(ed.meta ?? undefined) && !saved) return null;
  if (!ed.index && ed.draftFailed) return <DraftFailed size="inline" />;
  if (!ed.index || ed.draftStatus !== "ready" || (saved && !loaded))
    return (
      <div className="flex flex-col gap-2 px-4">
        <Skeleton className="h-5 w-32" />
        <Skeleton className="h-40" />
      </div>
    );
  const target = readCmsSettingsBlock(loaded ? { [CMS_SETTINGS_BLOCK_KEY]: loaded.body } : {});
  if (target.kind === "conflict")
    return (
      <SettingsSection title={tr("cmsSettings.cmsSettingsUnavailable")}>
        <p className="px-4 text-sm text-muted-foreground">
          {tr("cmsSettings.aBlockNamedCmsAlreadyExists", { resolveType: target.resolveType || "?" })}
        </p>
      </SettingsSection>
    );
  if (form && target.kind === "saved")
    return (
      <SettingsSection
        title={CMS_SETTINGS_BLOCK_KEY}
        actions={
          <Button type="button" variant="outline" size="sm" onClick={() => setForm(false)}>
            {tr("cmsSettings.backToSettings")}
          </Button>
        }
      >
        <SettingsCard>
          <div className="flex min-h-96 flex-col">
            <BlockEditor name={CMS_SETTINGS_BLOCK_KEY} isPage={false} screen={screen} setScreen={setScreen} onTrail={() => {}} />
          </div>
        </SettingsCard>
      </SettingsSection>
    );
  return <CmsSettingsPage block={target.block} onOpenForm={() => setForm(true)} />;
}
