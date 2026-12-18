// The editor's side of the edit inside the preview (./preview-edit-protocol.ts): the session with the preview's frames,
// fed with the selected section (./section-form.ts `previewEditOf`), and the asset picker that the page's edit opens.
import { useStableCallback } from "@/hooks/use-stable-callback";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLocale } from "../i18n/locale-store";
import { AssetPicker, useAssetUpload } from "./assets";
import {
  createPreviewEditSession,
  type EditFrame,
  type EditTarget,
} from "./preview-edit-protocol";
import { FormProviders } from "./schema-form";
import type { WidgetAssetKind } from "./site-widget-protocol";
import { useEditor } from "./store";

/** The selected section for the page's edit: a target, a saved block to load first, "hold" (its block is read again:
 * the page keeps its edit), or null (none: the page's edit stops). */
export type PreviewEditState = EditTarget | { load: string } | "hold" | null;

/** Runs the edit with the preview's `frames`. `editing()` is the section a page edits now; `picker` goes in the tree. */
export function usePreviewEdit(
  frames: () => EditFrame[],
  state: PreviewEditState,
): { editing(): number | null; picker: ReactNode } {
  const ed = useEditor();
  const readOnly = !ed.canWrite;
  const locale = useLocale();
  const liveFrames = useStableCallback(frames);

  // The page's request for an asset: the picker is open while one is pending, and it ends with a URL or null.
  const [picking, setPicking] = useState(false);
  const [kind, setKind] = useState<WidgetAssetKind>("file");
  const settle = useRef<((url: string | null) => void) | null>(null);
  const answer = useStableCallback((url: string | null) => {
    settle.current?.(url);
    settle.current = null;
    setPicking(false);
  });

  const [s] = useState(() =>
    createPreviewEditSession({
      frames: liveFrames,
      locale,
      readOnly,
      pickAsset: (accept, signal) =>
        new Promise((resolve) => {
          settle.current = resolve;
          signal.addEventListener("abort", () => answer(null));
          setKind(accept);
          setPicking(true);
        }),
    }),
  );
  useEffect(() => {
    const receive = (e: MessageEvent) => s.receive(e);
    window.addEventListener("message", receive);
    return () => {
      window.removeEventListener("message", receive);
      s.close();
    };
  }, [s]);
  useEffect(() => s.setReadOnly(readOnly), [s, readOnly]);
  useEffect(() => s.setLocale(locale), [s, locale]);
  const load =
    state && typeof state === "object" && "load" in state ? state.load : null;
  useEffect(() => {
    if (load) void ed.load([load]).catch(() => {});
  }, [load]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(
    () => s.setTarget(load ? "hold" : (state as EditTarget | "hold" | null)),
    [s, state, load],
  );

  const assetBase = ed.draft?.previewUrl
    ? new URL(ed.draft.previewUrl).origin
    : null;
  const picker = (
    <FormProviders assetBase={assetBase}>
      <EditAssetPicker open={picking} kind={kind} onAnswer={answer} />
    </FormProviders>
  );
  return { editing: s.editing, picker };
}

function EditAssetPicker({
  open,
  kind,
  onAnswer,
}: {
  open: boolean;
  kind: WidgetAssetKind;
  onAnswer(url: string | null): void;
}) {
  const upload = useAssetUpload(kind === "image");
  return (
    <AssetPicker
      open={open}
      onOpenChange={(o) => !o && onAnswer(null)}
      onPick={onAnswer}
      value=""
      only={kind === "file" ? undefined : kind}
      upload={upload}
    />
  );
}
