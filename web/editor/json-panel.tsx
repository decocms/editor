// The JSON of the open block in a Monaco editor, in place of the form (the Form | JSON switch). Valid edits go into the
// draft with the form's autosave. Monaco is self-hosted under /monaco/vs (scripts/build.ts);
// where it can't load (the MCP app's sandboxed frame, or `/app`, whose CSP refuses the loader script), the panel falls
// back to a plain text area.
import { tr } from "@/i18n/use-t.ts";
import { Button } from "@decocms/ui/components/button.tsx";
import { Textarea } from "@decocms/ui/components/textarea.tsx";
import { Check, Copy01 } from "@untitledui/icons";
import Editor, { loader } from "@monaco-editor/react";
import { useEffect, useState } from "react";

let configured = false;
function configure(vs: string) {
  if (configured) return;
  configured = true;
  loader.config({ paths: { vs } });
  (globalThis as { MonacoEnvironment?: unknown }).MonacoEnvironment = { getWorkerUrl: () => `${vs}/base/worker/workerMain.js` };
}

/** Whether Monaco loaded, for every panel: a failed load is not tried again. */
let monacoLoad: "pending" | "ready" | "failed" = "pending";

function useMonacoLoad(vs: string | null): "pending" | "ready" | "failed" {
  const [state, setState] = useState(monacoLoad);
  useEffect(() => {
    if (!vs || monacoLoad !== "pending") return;
    const init = loader.init();
    init.then(
      () => setState((monacoLoad = "ready")),
      (e: { type?: string } | undefined) => {
        if (e?.type !== "cancelation") setState((monacoLoad = "failed"));
      },
    );
    return () => init.cancel();
  }, [vs]);
  return state;
}

const dark = () => typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;

/** Edits go into the draft as you type, like the form's (the draft saves a second after the last one), but only while
 * the JSON is valid: while it isn't, the error shows and nothing is saved. */
export function JsonPanel({
  value,
  onSave,
  monacoPath,
}: {
  value: unknown;
  onSave?(next: unknown): void;
  /** Where Monaco's `vs` folder is served, or null to use a text area. */
  monacoPath: string | null;
}) {
  const initial = JSON.stringify(value ?? null, null, 2);
  const [text, setText] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  // A change from elsewhere (the form, another tab's save) replaces the text, unless it is what this text already
  // says (our own edit coming back) or the text is mid-edit and not valid JSON.
  useEffect(() => {
    let mine: string | null = null;
    try {
      mine = JSON.stringify(JSON.parse(text), null, 2);
    } catch {
      return;
    }
    if (mine !== initial) setText(initial);
  }, [initial]);
  if (monacoPath) configure(monacoPath);
  const monaco = useMonacoLoad(monacoPath);
  const change = (next: string) => {
    setText(next);
    let parsed: unknown;
    try {
      parsed = JSON.parse(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : tr("jsonPanel.notValidJson"));
      return;
    }
    setError(null);
    if (onSave && JSON.stringify(parsed, null, 2) !== initial) onSave(parsed);
  };
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border px-3 text-xs">
        <span className={error ? "min-w-0 flex-1 truncate text-destructive" : "min-w-0 flex-1 truncate text-muted-foreground"} title={error ?? undefined}>
          {error ? tr("jsonPanel.notSaved", { error }) : onSave ? tr("jsonPanel.changesSaveAutomatically") : tr("jsonPanel.readOnly")}
        </span>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={tr("common.copy")}
          onClick={() => {
            void navigator.clipboard.writeText(text);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? <Check size={14} /> : <Copy01 size={14} />}
        </Button>
      </div>
      <div className="min-h-0 flex-1">
        {monacoPath && monaco !== "failed" ? (
          <Editor
            language="json"
            value={text}
            onChange={(v) => change(v ?? "")}
            theme={dark() ? "vs-dark" : "vs"}
            options={{ minimap: { enabled: false }, fontSize: 12, scrollBeyondLastLine: false, tabSize: 2, readOnly: !onSave, automaticLayout: true, wordWrap: "on" }}
          />
        ) : (
          <Textarea className="size-full resize-none rounded-none border-0 font-mono text-xs" value={text} readOnly={!onSave} onChange={(e) => change(e.target.value)} />
        )}
      </div>
    </div>
  );
}
