// Settings → Telemetry: the error and trace sample rates of the `CMS` block (cms-settings), edited in the open draft
// and published with the draft bar, like any other content edit.
import { Input } from "@decocms/ui/components/input.tsx";
import { Label } from "@decocms/ui/components/label.tsx";
import { useEffect, useState } from "react";
import { CMS_SETTINGS_BLOCK, percentToRate, rateToPercent, readRate, withRate, type RateField } from "./cms-settings";
import { DraftBar } from "./draft-bar";
import { useEditor } from "./store";

const FIELDS: { id: RateField; label: string; help: string }[] = [
  { id: "errorSampleRate", label: "Error sample rate", help: "Share of errors kept in telemetry. Default 5%." },
  { id: "traceSampleRate", label: "Trace sample rate", help: "Share of requests traced. Default 0%." },
];

export function TelemetrySettings() {
  const ed = useEditor();
  const exists = !!ed.index && (Object.hasOwn(ed.index.entries, CMS_SETTINGS_BLOCK) || Object.hasOwn(ed.index.draft, CMS_SETTINGS_BLOCK));
  const loaded = ed.blocks[CMS_SETTINGS_BLOCK];
  useEffect(() => {
    if (exists && !loaded) void ed.load([CMS_SETTINGS_BLOCK]).catch(() => {});
  }, [exists, loaded, ed.load]);
  const ready = !!ed.index && ed.draftStatus === "ready" && (!exists || !!loaded);
  const block = loaded?.body;
  return (
    <section className="divide-y divide-border rounded-xl border border-border bg-card" data-testid="telemetry-settings">
      <div className="flex items-start justify-between gap-4 p-4">
        <div className="flex flex-col gap-1">
          <span className="text-sm font-medium">Telemetry</span>
          <p className="text-xs text-muted-foreground">Saved in the draft; publish to apply on the site.</p>
        </div>
        <DraftBar />
      </div>
      {FIELDS.map((f) => (
        <RateRow key={f.id} field={f} ready={ready} block={block} onRate={(r) => ed.edit(CMS_SETTINGS_BLOCK, withRate(block, f.id, r))} />
      ))}
    </section>
  );
}

function RateRow({ field, ready, block, onRate }: { field: (typeof FIELDS)[number]; ready: boolean; block: unknown; onRate(r: number): void }) {
  const saved = readRate(block, field.id);
  const [text, setText] = useState<string | null>(null);
  const invalid = text !== null && text.trim() !== "" && percentToRate(text) === null;
  const id = `telemetry-${field.id}`;
  return (
    <div className="flex items-start justify-between gap-4 p-4">
      <div className="flex flex-col gap-1">
        <Label htmlFor={id}>{field.label}</Label>
        <p className="text-xs text-muted-foreground">{saved === null ? "Set with variants: edit the CMS block in Content." : field.help}</p>
        {invalid && <p role="alert" className="text-xs text-destructive">Enter a percentage from 0 to 100.</p>}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Input
          id={id}
          className="w-24 text-right tabular-nums"
          type="number"
          inputMode="decimal"
          min={0}
          max={100}
          step={0.1}
          disabled={!ready || saved === null}
          aria-invalid={invalid || undefined}
          value={text ?? (saved ? String(rateToPercent(saved.value)) : "")}
          onChange={(e) => {
            setText(e.target.value);
            const r = percentToRate(e.target.value);
            if (r !== null && saved && (saved.isDefault || r !== saved.value)) onRate(r);
          }}
          onBlur={() => !invalid && setText(null)}
        />
        <span className="text-sm text-muted-foreground">%</span>
      </div>
    </div>
  );
}
