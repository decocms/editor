// Tests and campaigns in a variant's rule, as Studio's sections editor offers them: the rule picker lists the site's
// A/B tests (the `experiments` block) and campaigns (the `campaigns` block) and creates a new one in place. Studio
// gives its vendored picker this through NamedRuleFieldProvider; here the blocks are read and saved through the
// editor's store (load, edit), like the Experiments and Campaigns views (rules.tsx).
import { NamedRuleFieldProvider, type NamedRuleFieldSupport } from "@/components/sections-editor/named-rule-step";
import { namedRulePickerKinds, planNamedRulePick, type NamedRulePick } from "@/components/sections-editor/named-rule-picker";
import { NAMED_RULE_BLOCKS, namedRuleKindInfo, readNamedRuleBlock, withNamedRuleEntry, type CampaignWindow, type NamedRuleKind } from "@/components/sections-editor/named-rules";
import type { LiveMeta } from "@/components/sections-editor/resolve-schema";
import { translate } from "@/i18n/use-t.ts";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { useEditor } from "./store";

type Obj = Record<string, unknown>;

/** The tests and campaigns blocks as far as they are loaded, and whether every one that exists is loaded. */
export function namedRuleBlocks(indexed: (key: string) => boolean, body: (key: string) => unknown): { decofile: Obj; ready: boolean; missing: string[] } {
  const decofile: Obj = {};
  const missing: string[] = [];
  for (const key of NAMED_RULE_BLOCKS) {
    const b = body(key);
    if (b !== undefined) decofile[key] = b;
    else if (indexed(key)) missing.push(key);
  }
  return { decofile, ready: missing.length === 0, missing };
}

/** Applies a pick: saves the new test or campaign (when it is new) with `save`, and gives the rule to put in the
 * variant. `null`, with a toast, when the block holds something else. */
export function applyNamedRulePick(decofile: Obj, pick: NamedRulePick, save: (key: string, body: Obj) => void): Obj | null {
  const plan = planNamedRulePick(decofile, pick);
  if (!plan.ok) {
    if (plan.reason === "conflict") toast.error(translate(pick.kind === "experiments" ? "sectionsEditor.namedRulePicker.conflictTests" : "sectionsEditor.namedRulePicker.conflictCampaigns"));
    return null;
  }
  if (plan.blockWrite) {
    save(plan.blockWrite.blockKey, plan.blockWrite.block);
    toast.success(
      translate(pick.kind === "experiments" ? "sectionsEditor.namedRulePicker.createdTest" : "sectionsEditor.namedRulePicker.createdCampaign", { name: pick.name.trim() }),
      { description: translate("sectionsEditor.namedRulePicker.createdHint") },
    );
  }
  return plan.rule;
}

/** Makes sure the kind's block exists (an empty one is saved when there is none). `false`: another block has its name. */
export function ensureNamedRuleBlock(decofile: Obj, kind: NamedRuleKind, save: (key: string, body: Obj) => void): boolean {
  const read = readNamedRuleBlock(decofile, kind);
  if (read.kind === "conflict") return false;
  if (read.kind === "absent") save(namedRuleKindInfo(kind).blockKey, read.block);
  return true;
}

/** A test's share or a campaign's dates as saved in its block; undefined when the block or the name isn't there. */
export function namedRuleEntryValue(decofile: Obj, kind: NamedRuleKind, name: string): number | CampaignWindow | undefined {
  const read = readNamedRuleBlock(decofile, kind);
  if (read.kind === "conflict") return undefined;
  return Object.hasOwn(read.values, name) ? read.values[name] : undefined;
}

/** Saves a test's share or a campaign's dates into its block (`experiments`, `campaigns`), keeping the other names.
 * `false`, with nothing saved, when the block holds something else or the value doesn't fit the kind. */
export function saveNamedRuleEntry(decofile: Obj, kind: NamedRuleKind, name: string, value: number | CampaignWindow, save: (key: string, body: Obj) => void): boolean {
  const read = readNamedRuleBlock(decofile, kind);
  if (read.kind === "conflict" || !name || name.startsWith("__")) return false;
  if (kind === "experiments") {
    if (typeof value !== "number" || !Number.isFinite(value)) return false;
    save(namedRuleKindInfo(kind).blockKey, withNamedRuleEntry(read.block, "experiments", name, Math.min(100, Math.max(0, Math.round(value)))));
    return true;
  }
  if (typeof value !== "object" || value === null) return false;
  const window: CampaignWindow = { ...(value.start ? { start: value.start } : {}), ...(value.end ? { end: value.end } : {}) };
  save(namedRuleKindInfo(kind).blockKey, withNamedRuleEntry(read.block, "campaigns", name, window));
  return true;
}

/** The picker's support for the open draft; null when the site's schema has neither tests nor campaigns. */
export function useNamedRuleSupport(meta: LiveMeta | null): NamedRuleFieldSupport | null {
  const ed = useEditor();
  const [wanted, setWanted] = useState(false);
  const [failed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);
  const indexed = (k: string) => !!ed.index?.entries[k] && ed.index.draft[k]?.operation !== "delete";
  const { decofile, ready, missing } = namedRuleBlocks(indexed, (k) => ed.blocks[k]?.body);
  const missingKey = missing.join("|");
  useEffect(() => {
    if (!wanted || !missing.length) return;
    setFailed(false);
    ed.load(missing).catch(() => setFailed(true));
  }, [wanted, missingKey, tries]);
  return useMemo(() => {
    const kinds = namedRulePickerKinds(meta, decofile);
    if (!kinds.length) return null;
    const save = (key: string, body: Obj) => ed.edit(key, body);
    return {
      kinds,
      load: { ready: wanted && ready, failed, retry: () => setTries((n) => n + 1), request: () => setWanted(true) },
      prepare: async (pick) => applyNamedRulePick(decofile, pick, save),
      ensureBlock: async (kind) => ensureNamedRuleBlock(decofile, kind, save),
      entry: {
        value: (kind, n) => namedRuleEntryValue(decofile, kind, n),
        save: (kind, n, value) => void saveNamedRuleEntry(decofile, kind, n, value, save),
      },
    };
    // The two blocks, not `ed.blocks`: every variant rule on screen reads this context.
  }, [meta, ...NAMED_RULE_BLOCKS.map((k) => ed.blocks[k]?.body), missingKey, wanted, ready, failed, ed.edit]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** Gives the vendored variant rule picker the site's tests and campaigns. */
export function NamedRuleSupport({ meta, children }: { meta: LiveMeta | null; children: ReactNode }) {
  const support = useNamedRuleSupport(meta);
  return <NamedRuleFieldProvider value={support}>{children}</NamedRuleFieldProvider>;
}
