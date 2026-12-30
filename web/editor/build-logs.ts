// The build logs of a commit, for the dialog of a wide screen and the drawer of a phone.
import { useCallback, useEffect, useState } from "react";
import { tr } from "@/i18n/use-t.ts";

export type HostingGet = (path: string, query?: Record<string, string>) => Promise<unknown>;
export interface BuildLogs {
  loading: boolean;
  error?: string;
  text?: string | null;
  url?: string | null;
  /** Why there is no text. */
  reason?: string | null;
  truncated?: boolean;
}

export function useBuildLogs(get: HostingGet, commit: string, env: string): BuildLogs & { retry(): void } {
  const [state, setState] = useState<BuildLogs>({ loading: true });
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    let live = true;
    const show = (s: BuildLogs) => live && setState(s);
    get("deployments/logs", { commit, env }).then(
      (b) => {
        const o = (b ?? {}) as { configured?: boolean; available?: boolean; text?: string; url?: string; reason?: string; truncated?: boolean };
        show({
          loading: false,
          text: o.text ?? null,
          url: o.url ?? null,
          truncated: o.truncated === true,
          reason: o.configured === false || o.available === false ? (o.reason ?? tr("hosting.noBuildLogsForThisDeployment")) : null,
        });
      },
      (e: Error) => show({ loading: false, error: e.message }),
    );
    return () => void (live = false);
  }, [get, commit, env, turn]);
  const retry = useCallback(() => {
    setState({ loading: true });
    setTurn((n) => n + 1);
  }, []);
  return { ...state, retry };
}
