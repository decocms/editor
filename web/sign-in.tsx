// Signing in to deco again from the MCP app. A tool call is refused before it does anything when the person's deco Studio
// login ended (src/signed-out.ts). Such a call waits here: the app stays as it is, with the sign-in over it, and once the
// person signed in (in a new tab, src/renew.ts) the call is made again. So a save that was refused goes through later,
// and no caller of a tool knows about any of this.
import { tr } from "@/i18n/use-t.ts";
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogHeader, AlertDialogTitle } from "@decocms/ui/components/alert-dialog.tsx";
import { Button } from "@decocms/ui/components/button.tsx";
import { Spinner } from "@decocms/ui/components/spinner.tsx";
import { useId, useSyncExternalStore } from "react";
import { signInOf, type SignIn } from "../src/signed-out";
import { useLocale } from "./i18n/locale-store";

type Result = { isError?: boolean; structuredContent?: unknown };
export interface GateDeps<P, O, R extends Result> {
  /** One tool call, as the host answers it. */
  call: (params: P, options?: O) => Promise<R>;
  /** A cheap tool call that needs the login: it tells whether the person is signed in again. */
  probe: () => Promise<Result>;
  /** Opens the sign-in page in a new tab. False when the host refused. */
  open: (url: string) => Promise<boolean>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface GateState {
  /** A call waits for the person. */
  needed: boolean;
  /** The page was opened: the gate asks now and then whether the person is back. */
  waiting: boolean;
  url: string | null;
}

const PROBE_MS = 4_000;
/** After this the person has to press the button again. */
const WAIT_MS = 10 * 60_000;
/** Another location of the Worker can answer with the old login for about a minute after the sign-in (KV). */
const SETTLE_MS = 90_000;
/** A link this close to its end is replaced before it is opened. */
const LINK_MARGIN_MS = 60_000;

const IDLE: GateState = { needed: false, waiting: false, url: null };

export function signInGate<P, O extends { signal?: AbortSignal } | undefined, R extends Result>({ call, probe, open, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now }: GateDeps<P, O, R>) {
  let state = IDLE;
  let link: SignIn | null = null;
  let waiters: Array<() => void> = [];
  let signedInAt = -Infinity;
  const listeners = new Set<() => void>();
  const set = (s: GateState) => {
    state = s;
    for (const l of listeners) l();
  };

  /** Asks once. True when the person is signed in: every waiting call goes on. */
  const check = async (): Promise<boolean> => {
    const r = await probe().catch(() => null);
    if (!r || !state.needed) return false;
    const signIn = signInOf(r);
    if (signIn) {
      link = signIn;
      if (signIn.url !== state.url) set({ ...state, url: signIn.url });
    }
    if (signIn !== undefined || r.isError) return false;
    signedInAt = now();
    const go = waiters;
    waiters = [];
    set(IDLE);
    for (const w of go) w();
    return true;
  };

  let watching = false;
  const watch = async () => {
    if (watching) return;
    watching = true;
    try {
      for (const until = now() + WAIT_MS; now() < until; ) {
        await sleep(PROBE_MS);
        if (!state.needed || (await check())) return;
      }
      set({ ...state, waiting: false });
    } finally {
      watching = false;
    }
  };

  return {
    subscribe: (l: () => void) => (listeners.add(l), () => void listeners.delete(l)),
    state: () => state,
    /** The button: opens the sign-in page, and waits for the person. */
    signIn: async () => {
      if (!link || link.expiresAt - now() < LINK_MARGIN_MS) if (await check()) return;
      if (!link) return;
      set({ needed: true, waiting: true, url: link.url });
      void watch();
      await open(link.url).catch(() => false);
    },
    /** The person came back to this tab. */
    back: () => {
      if (state.waiting) void check();
    },
    /** A tool call that waits for the sign-in when it needs one. */
    call: async (params: P, options?: O): Promise<R> => {
      for (let asked = false; ; ) {
        const r = await call(params, options);
        const signIn = signInOf(r);
        if (signIn === undefined) return r;
        if (now() - signedInAt < SETTLE_MS) {
          await sleep(PROBE_MS);
        } else {
          // Refused long after the person signed in: another sign-in would not help.
          if (asked) return r;
          asked = true;
          link = signIn ?? link;
          set({ ...state, needed: true, url: link?.url ?? null });
          await new Promise<void>((r) => waiters.push(r));
        }
        options?.signal?.throwIfAborted();
      }
    },
  };
}

export type SignInGate = Pick<ReturnType<typeof signInGate>, "subscribe" | "state" | "signIn" | "back">;

function Actions({ gate, state }: { gate: SignInGate; state: GateState }) {
  return (
    <div className="flex flex-col gap-3">
      <Button className="w-full" onClick={() => void gate.signIn()}>
        {tr("signIn.button")}
      </Button>
      {state.waiting && (
        <div className="flex flex-col gap-1 text-xs text-muted-foreground" role="status">
          <span className="flex items-center gap-2">
            <Spinner size="xs" />
            {tr("signIn.waiting")}
          </span>
          {state.url && (
            <a className="self-start underline underline-offset-2 hover:text-foreground" href={state.url} target="_blank" rel="noopener noreferrer">
              {tr("signIn.openPage")}
            </a>
          )}
        </div>
      )}
    </div>
  );
}

/** The sign-in: a dialog over the open site (its unsaved changes stay on screen), else the whole app. */
export function SignInScreen({ gate, over }: { gate: SignInGate; over: boolean }) {
  useLocale();
  const state = useSyncExternalStore(gate.subscribe, gate.state);
  const title = useId();
  if (!state.needed) return null;
  if (over)
    return (
      <AlertDialog open>
        <AlertDialogContent className="sm:max-w-sm">
          <AlertDialogHeader>
            <AlertDialogTitle>{tr("signIn.title")}</AlertDialogTitle>
            <AlertDialogDescription>{tr("signIn.bodyOpen")}</AlertDialogDescription>
          </AlertDialogHeader>
          <Actions gate={gate} state={state} />
        </AlertDialogContent>
      </AlertDialog>
    );
  return (
    <main className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-background p-6 text-foreground" aria-labelledby={title}>
      <div className="flex w-full max-w-sm flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <h1 id={title} className="text-lg font-semibold">
            {tr("signIn.title")}
          </h1>
          <p className="text-sm text-muted-foreground">{tr("signIn.body")}</p>
        </div>
        <Actions gate={gate} state={state} />
      </div>
    </main>
  );
}
