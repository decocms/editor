// The JSON of the open block in a Monaco editor, as Studio's "View JSON": a panel beside the form. Edits are saved into
// the draft when the JSON is valid (Save, or Cmd/Ctrl+S). Monaco is self-hosted under /monaco/vs (scripts/build.ts);
// where it can't load (the MCP app's sandboxed frame), the panel falls back to a plain text area.
import { Button } from "@decocms/ui/components/button.tsx";
import { Textarea } from "@decocms/ui/components/textarea.tsx";
import { Check, Copy01, X } from "@untitledui/icons";
import Editor, { loader } from "@monaco-editor/react";
import { useEffect, useState } from "react";

let configured = false;
function configure(vs: string) {
  if (configured) return;
  configured = true;
  loader.config({ paths: { vs } });
  (globalThis as { MonacoEnvironment?: unknown }).MonacoEnvironment = { getWorkerUrl: () => `${vs}/base/worker/workerMain.js` };
}

const dark = () => typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;

export function JsonPanel({
  title,
  value,
  onSave,
  onClose,
  monacoPath,
}: {
  title: string;
  value: unknown;
  onSave?(next: unknown): void;
  onClose?(): void;
  /** Where Monaco's `vs` folder is served, or null to use a text area. */
  monacoPath: string | null;
}) {
  const initial = JSON.stringify(value ?? null, null, 2);
  const [text, setText] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  // A save elsewhere (the form) changes the block: show it unless there are unsaved edits here.
  const [base, setBase] = useState(initial);
  useEffect(() => {
    if (initial !== base) {
      if (text === base) setText(initial);
      setBase(initial);
    }
  }, [initial]);
  if (monacoPath) configure(monacoPath);
  const dirty = text !== base;
  const save = () => {
    if (!onSave || !dirty) return;
    try {
      const next = JSON.parse(text);
      setError(null);
      onSave(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Not valid JSON");
    }
  };
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-3">
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{title} · JSON</span>
        {error && <span className="max-w-64 truncate text-xs text-destructive" title={error}>{error}</span>}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Copy"
          onClick={() => {
            void navigator.clipboard.writeText(text);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? <Check size={14} /> : <Copy01 size={14} />}
        </Button>
        {onSave && (
          <Button size="sm" disabled={!dirty} onClick={save}>
            Save
          </Button>
        )}
        {onClose && (
          <Button variant="ghost" size="icon-sm" aria-label="Close" onClick={onClose}>
            <X size={16} />
          </Button>
        )}
      </div>
      <div
        className="min-h-0 flex-1"
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "s") {
            e.preventDefault();
            save();
          }
        }}
      >
        {monacoPath ? (
          <Editor
            language="json"
            value={text}
            onChange={(v) => setText(v ?? "")}
            theme={dark() ? "vs-dark" : "vs"}
            options={{ minimap: { enabled: false }, fontSize: 12, scrollBeyondLastLine: false, tabSize: 2, readOnly: !onSave, automaticLayout: true, wordWrap: "on" }}
          />
        ) : (
          <Textarea className="size-full resize-none rounded-none border-0 font-mono text-xs" value={text} readOnly={!onSave} onChange={(e) => setText(e.target.value)} />
        )}
      </div>
    </div>
  );
}
