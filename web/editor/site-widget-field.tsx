// A field with a site widget (`@widget <name>` in the site's schema): the site's own editor in a frame on the preview's
// origin, in place of the field's default form. The frame only exchanges JSON with the editor
// (./site-widget-protocol.ts); when it does not answer, or says that it cannot serve, the default form shows instead.
import type { FieldProps } from "@/components/sections-editor/fields/field-props";
import type { SchemaProperty } from "@/components/sections-editor/resolve-schema";
import { useStableCallback } from "@/hooks/use-stable-callback";
import { tr } from "@/i18n/use-t.ts";
import { Spinner } from "@decocms/ui/components/spinner.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLocale } from "../i18n/locale-store";
import { AssetPicker, useAssetUpload } from "./assets";
import { useFormHost } from "./form-host";
import { createWidgetSession, WIDGET_HEIGHT, WIDGET_READY_TIMEOUT_MS, widgetName, widgetUrl, type WidgetAssetKind } from "./site-widget-protocol";

/** The widget of a field, when the field has a valid widget name and the editor knows the preview's origin; else null
 * (the field keeps its default form only). A value that is a loader or saved block (`__resolveType`) has no widget. */
export function siteWidgetOf(schema: SchemaProperty, value: unknown, previewBaseUrl: string | null | undefined): { name: string; src: string } | null {
  const name = widgetName(schema);
  if (!name || !previewBaseUrl) return null;
  if (typeof value === "object" && value !== null && "__resolveType" in value) return null;
  const src = widgetUrl(previewBaseUrl, name);
  return src ? { name, src } : null;
}

/** The schema of the field's default form: the same, without its widget. */
export function withoutWidget(schema: SchemaProperty): SchemaProperty {
  const { widget: _widget, ...rest } = schema;
  return rest;
}

/** `children` is the field's default form: shown only when the widget fails. */
export function SiteWidgetField({ field, name, src, children }: { field: FieldProps; name: string; src: string; children: ReactNode }) {
  const { readOnly } = useFormHost();
  const locale = useLocale();
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState<number>(WIDGET_HEIGHT.initial);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const onChange = useStableCallback(field.onChange);

  // The widget's request for an asset: the picker is open while one is pending, and it ends with a URL or null.
  const [picking, setPicking] = useState(false);
  const [kind, setKind] = useState<WidgetAssetKind>("file");
  const settle = useRef<((url: string | null) => void) | null>(null);
  const answer = (url: string | null) => {
    settle.current?.(url);
    settle.current = null;
    setPicking(false);
  };
  const upload = useAssetUpload(kind === "image");

  const [s] = useState(() =>
    createWidgetSession(
      {
        name,
        src,
        frame: () => frame.current?.contentWindow ?? null,
        post: (message, targetOrigin) => frame.current?.contentWindow?.postMessage(message, targetOrigin),
        schema: withoutWidget(field.schema),
        locale,
        readOnly,
        onChange,
        onHeight: setHeight,
        onReady: () => setReady(true),
        onFail: () => setFailed(true),
        pickAsset: (accept, signal) =>
          new Promise((resolve) => {
            settle.current = resolve;
            signal.addEventListener("abort", () => answer(null));
            setKind(accept);
            setPicking(true);
          }),
      },
      field.value,
    ),
  );

  useEffect(() => {
    const receive = (e: MessageEvent) => s.receive(e);
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [s]);
  useEffect(() => s.sync(field.value), [s, field.value]);
  useEffect(() => s.setReadOnly(readOnly), [s, readOnly]);
  useEffect(() => s.setLocale(locale), [s, locale]);
  // A field that goes away closes its picker: the request ends with null and frees the picker for other widgets.
  useEffect(() => () => s.close(), [s]);

  // The wait for `ready` starts when the frame has loaded: a lazy frame below the fold loads only when it is seen.
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  const loaded = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => s.timeout(), WIDGET_READY_TIMEOUT_MS);
  };

  if (failed)
    return (
      <div className="flex min-w-0 flex-col gap-3" data-site-widget={name}>
        <p role="note" className="text-xs text-muted-foreground">
          {tr("siteWidget.unavailable")}
        </p>
        {children}
      </div>
    );

  return (
    <div className="relative min-w-0" data-site-widget={name}>
      {/* The frame loads under the loading state: a lazy frame that is not drawn would not load. */}
      <iframe
        ref={frame}
        src={src}
        title={tr("siteWidget.frameTitle", { label: field.label || name })}
        sandbox="allow-scripts allow-same-origin allow-forms"
        loading="lazy"
        onLoad={loaded}
        style={{ height }}
        className={cn("block w-full border-0 bg-transparent", !ready && "opacity-0")}
      />
      {!ready && (
        <div role="status" className="absolute inset-0 flex items-center justify-center gap-2 rounded-lg bg-muted/40 text-xs text-muted-foreground">
          <Spinner size="sm" />
          {tr("siteWidget.loading")}
        </div>
      )}
      <AssetPicker open={picking} onOpenChange={(open) => !open && answer(null)} onPick={answer} value="" only={kind === "file" ? undefined : kind} upload={upload} />
    </div>
  );
}
