// A read that gets no answer is asked again. A request can hang between the browser and the server while the others go
// through, and the content waited for it: one minute inside deco Studio (the MCP client's limit), without end on the
// standalone page. Only for reads: a save with no answer can be stored already, so it never goes out twice.
import { tr } from "@/i18n/use-t.ts";
import { onlyReads } from "../../src/cms/names";

/** The silence before the second ask, before the third, and before the read fails. The slowest read of a week took the server 3.4 s. */
const SILENCE_MS = [10_000, 20_000, 30_000];
/** The asks of one read, at most. */
export const ASKS = SILENCE_MS.length;
/** The pause after the `n`th ask, when it failed. */
export const pauseMs = (n: number) => 500 * n;

/**
 * Asks until an answer is good, `ASKS` times at most. An ask that is only slow goes on beside the next one: the first good
 * answer wins, and the others are cancelled. `failed`: the server says that it could not answer (the last such answer is
 * the result). An ask calls `heard` for each part of its answer that arrives, so a slow connection is not silence.
 */
export function askAgain<T>(ask: (signal: AbortSignal, heard: () => void) => Promise<T>, failed: (answer: T) => boolean): Promise<T> {
  return new Promise((resolve, reject) => {
    const out = new Set<AbortController>();
    let asks = 0;
    let timer: ReturnType<typeof setTimeout>;
    const after = (ms: number, run: () => void) => {
      clearTimeout(timer);
      timer = setTimeout(run, ms);
    };
    const end = (settle: () => void) => {
      clearTimeout(timer);
      for (const other of out) other.abort();
      out.clear();
      settle();
    };
    const listen = () => after(SILENCE_MS[asks - 1]!, () => (asks < ASKS ? next() : end(() => reject(new Error(tr("cms.noAnswer"))))));
    const next = () => {
      const mine = new AbortController();
      out.add(mine);
      asks++;
      listen();
      const answered = (good: boolean, settle: () => void) => {
        // Cancelled: another ask was first.
        if (!out.delete(mine)) return;
        if (good) end(settle);
        else if (out.size) return;
        else if (asks < ASKS) after(pauseMs(asks), next);
        else end(settle);
      };
      ask(mine.signal, () => out.has(mine) && listen()).then(
        (a) => answered(!failed(a), () => resolve(a)),
        (e) => answered(false, () => reject(e)),
      );
    };
    next();
  });
}

type ToolCall = { name: string; arguments?: Record<string, unknown> };
type ToolOptions = { signal?: AbortSignal; timeout?: number };
type ToolResult = { isError?: boolean; structuredContent?: unknown };

/** Our server gives each error a status (src/mcp.ts). One with none is the host's own "no", so it is an answer; a host that could not make the call rejects it. */
const toolFailed = (r: ToolResult) => !!r.isError && Number((r.structuredContent as { status?: unknown } | undefined)?.status) >= 500;

/**
 * An MCP host's `callServerTool` with `askAgain` for the reads. It goes under the sign-in gate (web/sign-in.tsx): the time
 * a person takes to sign in is not silence.
 */
export const againForReads =
  <R extends ToolResult>(call: (params: ToolCall, options?: ToolOptions) => Promise<R>) =>
  (params: ToolCall, options?: ToolOptions): Promise<R> =>
    options || !onlyReads(params.name, params.arguments)
      ? call(params, options)
      : askAgain(
          // The SDK's own limit (one minute) must not come before the last ask's.
          (signal) => call(params, { signal, timeout: 5 * 60_000 }),
          toolFailed,
        );

/** `fetch` with `askAgain`, for a read: the answer, with its whole body here. */
export function fetchAgain(url: string, init?: RequestInit): Promise<Response> {
  let asks = 0;
  return askAgain(
    async (signal, heard) => {
      // Past the cache: Chrome holds a GET back for 20 s while an earlier one of the same address has no answer.
      const r = await fetch(url, asks++ ? { ...init, signal, cache: "no-store" } : { ...init, signal });
      heard();
      const parts = r.body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({ transform: (part, to) => (heard(), to.enqueue(part)) }));
      const body = await new Response(parts).arrayBuffer();
      return new Response(body.byteLength ? body : null, r);
    },
    (r) => r.status >= 500,
  );
}
