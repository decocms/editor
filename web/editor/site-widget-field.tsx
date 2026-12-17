// A field with a site widget (`@widget <name>` in the site's schema): the site's own editor in a frame on the preview's
// origin, then the field's default form. Both edit the same value. The frame only exchanges JSON with the editor
// (./site-widget-protocol.ts); when it does not answer, or says that it cannot serve, the default form stays alone.
import type { FieldProps } from "@/components/sections-editor/fields/field-props";
import type { SchemaProperty } from "@/components/sections-editor/resolve-schema";
import { useStableCallback } from "@/hooks/use-stable-callback";
import { tr } from "@/i18n/use-t.ts";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLocale } from "../i18n/locale-store";
import { useFormHost } from "./form-host";
import { createWidgetSession, WIDGET_HEIGHT, WIDGET_READY_TIMEOUT_MS, widgetName, widgetUrl } from "./site-widget-protocol";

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

export function SiteWidgetField({ field, name, src, children }: { field: FieldProps; name: string; src: string; children: ReactNode }) {
  const { readOnly } = useFormHost();
  const locale = useLocale();
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState<number>(WIDGET_HEIGHT.initial);
  const [failed, setFailed] = useState(false);
  const onChange = useStableCallback(field.onChange);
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
        onFail: () => setFailed(true),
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

  // The wait for `ready` starts when the frame has loaded: a lazy frame below the fold loads only when it is seen.
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  const loaded = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => s.timeout(), WIDGET_READY_TIMEOUT_MS);
  };

  return (
    <div className="flex min-w-0 flex-col gap-3" data-site-widget={name}>
      {failed ? (
        <p role="note" className="text-xs text-muted-foreground">
          {tr("siteWidget.unavailable")}
        </p>
      ) : (
        <iframe
          ref={frame}
          src={src}
          title={tr("siteWidget.frameTitle", { label: field.label || name })}
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
          loading="lazy"
          onLoad={loaded}
          style={{ height }}
          className="block w-full border-0 bg-transparent"
        />
      )}
      {children}
    </div>
  );
}
