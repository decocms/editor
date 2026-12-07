// Settings → Telemetry and Analytics: the `CMS` block (cms-settings), edited in the open draft and published with the
// draft bar, like any other content edit. Mirrors Studio's content Settings page.
import { Input } from "@decocms/ui/components/input.tsx";
import { Label } from "@decocms/ui/components/label.tsx";
import { Switch } from "@decocms/ui/components/switch.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { useEffect, useState, type ReactNode } from "react";
import { CMS_SETTINGS_BLOCK, isCollectorUrl, percentToRate, rateToPercent, readField, withField, type FieldId, type FieldValue } from "./cms-settings";
import { DraftBar } from "./draft-bar";
import { useEditor } from "./store";

const TEXT: Record<FieldId, { label: string; help: string }> = {
  "telemetry.enabled": { label: "Telemetry", help: "Send errors, traces and metrics from the site." },
  "telemetry.metrics": { label: "Metrics", help: "Send request and block metrics." },
  "telemetry.errorSampleRate": { label: "Error sample rate", help: "Share of errors kept. Default 5%." },
  "telemetry.traceSampleRate": { label: "Trace sample rate", help: "Share of requests traced. Default 0%." },
  "analytics.enabled": { label: "Analytics", help: "Render the analytics script on the site." },
  "analytics.collector": { label: "Collector", help: "Where analytics events go. Empty: the hosted Deco CMS collector." },
};
const VARIANTS = "Set with variants: edit the CMS block in Content.";

export function TelemetrySettings() {
  const ed = useEditor();
  const exists = !!ed.index && (Object.hasOwn(ed.index.entries, CMS_SETTINGS_BLOCK) || Object.hasOwn(ed.index.draft, CMS_SETTINGS_BLOCK));
  const loaded = ed.blocks[CMS_SETTINGS_BLOCK];
  useEffect(() => {
    if (exists && !loaded) void ed.load([CMS_SETTINGS_BLOCK]).catch(() => {});
  }, [exists, loaded, ed.load]);
  const ready = !!ed.index && ed.draftStatus === "ready" && (!exists || !!loaded);
  const block = loaded?.body;
  const set = (id: FieldId, v: FieldValue | undefined) => {
    const was = readField(block, id);
    if (was && v !== undefined && v === was.value && !was.isDefault) return;
    // Back to the default on a field the block leaves out: nothing to write.
    if (was?.isDefault && (v === undefined || v === was.value)) return;
    ed.edit(CMS_SETTINGS_BLOCK, withField(block, id, v));
  };
  const off = (id: FieldId) => readField(block, id)?.value === false;
  const row = (id: FieldId, disabled: boolean) => {
    const state = readField(block, id);
    const p = { id, state, disabled: !ready || disabled || state === null, set: (v: FieldValue | undefined) => set(id, v) };
    if (id.endsWith("SampleRate")) return <RateRow key={id} {...p} />;
    if (id === "analytics.collector") return <CollectorRow key={id} {...p} />;
    return <SwitchRow key={id} {...p} />;
  };
  const tOff = off("telemetry.enabled");
  return (
    <>
      <section className="divide-y divide-border rounded-xl border border-border bg-card" data-testid="telemetry-settings">
        <div className="flex items-start justify-between gap-4 p-4">
          <div className="flex flex-col gap-1">
            <span className="text-sm font-medium">Telemetry and analytics</span>
            <p className="text-xs text-muted-foreground">Saved in the draft; publish to apply on the site.</p>
          </div>
          <DraftBar />
        </div>
        {row("telemetry.enabled", false)}
        {row("telemetry.metrics", tOff)}
        {row("telemetry.errorSampleRate", tOff)}
        {row("telemetry.traceSampleRate", tOff)}
      </section>
      <section className="divide-y divide-border rounded-xl border border-border bg-card" data-testid="analytics-settings">
        {row("analytics.enabled", false)}
        {row("analytics.collector", off("analytics.enabled"))}
      </section>
    </>
  );
}

type RowProps = { id: FieldId; state: ReturnType<typeof readField>; disabled: boolean; set(v: FieldValue | undefined): void };

function Row({ id, state, disabled, error, children }: { id: FieldId; state: RowProps["state"]; disabled: boolean; error?: string | null; children: ReactNode }) {
  return (
    <div className={cn("flex items-start justify-between gap-4 p-4", disabled && state !== null && "opacity-60")}>
      <div className="flex flex-col gap-1">
        <Label htmlFor={`cms-${id}`}>{TEXT[id].label}</Label>
        <p className="text-xs text-muted-foreground">{state === null ? VARIANTS : TEXT[id].help}</p>
        {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      </div>
      <div className="flex shrink-0 items-center gap-1">{children}</div>
    </div>
  );
}

function SwitchRow({ id, state, disabled, set }: RowProps) {
  return (
    <Row id={id} state={state} disabled={disabled}>
      <Switch id={`cms-${id}`} checked={state?.value === true} disabled={disabled} onCheckedChange={(v) => set(v)} />
    </Row>
  );
}

function RateRow({ id, state, disabled, set }: RowProps) {
  const [text, setText] = useState<string | null>(null);
  const invalid = text !== null && text.trim() !== "" && percentToRate(text) === null;
  return (
    <Row id={id} state={state} disabled={disabled} error={invalid ? "Enter a percentage from 0 to 100." : null}>
      <Input
        id={`cms-${id}`}
        className="w-24 text-right tabular-nums"
        type="number"
        inputMode="decimal"
        min={0}
        max={100}
        step={0.1}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        value={text ?? (state ? String(rateToPercent(state.value as number)) : "")}
        onChange={(e) => {
          setText(e.target.value);
          const r = percentToRate(e.target.value);
          if (r !== null) set(r);
        }}
        onBlur={() => !invalid && setText(null)}
      />
      <span className="text-sm text-muted-foreground">%</span>
    </Row>
  );
}

function CollectorRow({ id, state, disabled, set }: RowProps) {
  const [text, setText] = useState<string | null>(null);
  const invalid = text !== null && !isCollectorUrl(text);
  return (
    <Row id={id} state={state} disabled={disabled} error={invalid ? "Enter an http(s) address, or leave it empty." : null}>
      <Input
        id={`cms-${id}`}
        className="w-64"
        inputMode="url"
        placeholder="Hosted Deco CMS collector"
        disabled={disabled}
        aria-invalid={invalid || undefined}
        value={text ?? (state ? String(state.value) : "")}
        onChange={(e) => {
          setText(e.target.value);
          const url = e.target.value.trim();
          if (isCollectorUrl(url)) set(url === "" ? undefined : url);
        }}
        onBlur={() => !invalid && setText(null)}
      />
    </Row>
  );
}
