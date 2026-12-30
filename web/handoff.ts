// An agent's content change reaches the deco Editor open on the person's screen (src/handoff.ts). The tool
// `edit_open_draft` writes nothing itself. It sends the change through the site's watch channel to the person's open
// editor (src/cms/relay.ts; this editor's end is `takeHandoff`, called by the store's channel) and answers its outcome.
// Inside deco Studio, Studio also shows this app as the card of that call, with the tool's answer as its result. The
// card hands the change over only when the channel reached no editor (`cardMayDeliver`): then over a BroadcastChannel,
// as before (both frames are this app's page (/app) in the same Studio page, so they share an origin). Either way the
// open editor applies it with its own session (the person's app token, as for a form edit), saves it with the usual
// guard and answers. Nothing here holds or adds a credential. The card shows nothing in the chat: the outcome goes to
// the host's model (outcomeLine), which tells the person.
//
// The protocol: the card offers the change (`offer`); each open editor answers whether it can take it (`answer`); the
// card picks one (the one the person looks at: see pickAnswer) and sends it the change (`apply`); that editor answers
// with the outcome (`done`). A change is applied at most once: its id is kept in this origin's localStorage.
import { HANDOFF_TTL_MS, HandoffPathError, setAt, type Handoff, type HandoffChange, type Outcome, type RefuseReason } from "../src/handoff";

export { outcomeLine, READ_MAX_CHARS, type Outcome, type RefuseReason } from "../src/handoff";

export const HANDOFF_CHANNEL = "deco-editor:handoff";
/** How long the card waits for the open editors to answer an offer. */
export const ANSWER_MS = 800;
/**
 * After the first visible editor answers, the card waits this long for the others: in one Studio page every editor
 * frame is "visible" (the chat's earlier editor cards and the one beside the chat), so the first to answer is not
 * always the one the person looks at.
 */
export const TIE_MS = 120;
/** How long the card waits for the open editor to apply and save. */
export const DONE_MS = 30_000;

/** Where an editor is: its site, its open draft, and whether the person may write. */
export interface OpenEditor {
  org: string;
  site: string;
  draft: string | null;
  canWrite: boolean;
}

/**
 * `visible`: the page (tab) is visible. `onScreen`: this frame is drawn in the viewport (not scrolled away or hidden).
 * `activeAt`: when the person last used this frame (ms), or when it opened. The last two are absent in older editors.
 */
type Answer = { t: "answer"; id: string; rx: string; visible: boolean; onScreen?: boolean; activeAt?: number } & ({ ok: true } | { ok: false; reason: RefuseReason; openDraft?: string | null });
type Message =
  | { t: "offer"; id: string; org: string; site: string; draft: string; read?: boolean }
  | Answer
  | { t: "apply"; id: string; rx: string; handoff: Handoff }
  | { t: "done"; id: string; rx: string; outcome: Outcome };

/** A BroadcastChannel, or a fake one in tests. */
export interface Bus {
  postMessage(m: unknown): void;
  onmessage: ((e: { data: unknown }) => void) | null;
  close(): void;
}

/** The outcomes of handed changes, by id, in this origin (both frames read the same localStorage). */
export interface Ledger {
  get(id: string): Outcome | "applying" | null;
  set(id: string, v: Outcome | "applying"): void;
}

const key = (id: string) => `editor:handoff:${id}`;
export const localLedger: Ledger = {
  get(id) {
    try {
      const raw = localStorage.getItem(key(id));
      return raw ? (JSON.parse(raw) as Outcome | "applying") : null;
    } catch {
      return null;
    }
  },
  set(id, v) {
    try {
      localStorage.setItem(key(id), JSON.stringify(v));
    } catch {}
  },
};

/** What the ledger keeps of an outcome: a read keeps no bodies (localStorage is small, and a chat read again needs none). */
export const kept = (o: Outcome): Outcome => (o.status === "read" ? { status: "read", draft: o.draft, blocks: {} } : o);

/** The channel, or null where the page has no origin (a srcdoc frame): no other frame could hear it. */
export function openBus(origin: string = location.origin): Bus | null {
  if (!/^https?:\/\//.test(origin) || typeof BroadcastChannel === "undefined") return null;
  return new BroadcastChannel(HANDOFF_CHANNEL) as unknown as Bus;
}

/** Whether this editor can take the change: the same site and draft, and a person who may write (a read: who may look). */
export function answerOffer(open: OpenEditor | null, offer: { org: string; site: string; draft: string; read?: unknown }): { ok: true } | { ok: false; reason: RefuseReason; openDraft?: string | null } {
  if (!open) return { ok: false, reason: "no-editor" };
  if (open.org !== offer.org || open.site !== offer.site) return { ok: false, reason: "other-site" };
  if (!open.draft) return { ok: false, reason: "no-draft" };
  if (open.draft !== offer.draft) return { ok: false, reason: "other-draft", openDraft: open.draft };
  if (!open.canWrite && !offer.read) return { ok: false, reason: "read-only" };
  return { ok: true };
}

/** The refusals that say the most come first: an editor on the same site says more than one on another site. */
const SPECIFIC: RefuseReason[] = ["read-only", "other-draft", "no-draft", "other-site", "no-editor"];

/**
 * The editor to send the change to, or the refusal to show when none can take it. Of the editors on the draft: a
 * visible one, then one drawn on screen, then the one the person used last; else the first that answered.
 */
export function pickAnswer(answers: Answer[]): { rx: string } | { refused: Extract<Outcome, { status: "refused" }> } {
  const ok = answers.filter((a) => a.ok);
  const rank = (a: Answer): [number, number, number] => [a.visible ? 1 : 0, a.onScreen === false ? 0 : 1, a.activeAt ?? 0];
  const better = (a: Answer, b: Answer) => {
    const [x, y] = [rank(a), rank(b)];
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i]! > y[i]!;
    return false;
  };
  const best = ok.reduce<Answer | undefined>((b, a) => (!b || better(a, b) ? a : b), undefined);
  if (best) return { rx: best.rx };
  const no = answers.filter((a): a is Extract<Answer, { ok: false }> => !a.ok);
  no.sort((a, b) => SPECIFIC.indexOf(a.reason) - SPECIFIC.indexOf(b.reason));
  const first = no[0];
  return { refused: { status: "refused", reason: first?.reason ?? "no-editor", ...(first?.openDraft ? { openDraft: first.openDraft } : {}) } };
}

/** The card's side: hands the change to an open editor and waits for its outcome. Applies a change at most once. */
export async function deliver(h: Handoff, deps: { bus: Bus | null; ledger: Ledger; now?: number; answerMs?: number; doneMs?: number; tieMs?: number }): Promise<Outcome> {
  const { bus, ledger } = deps;
  const known = ledger.get(h.id);
  if (known && known !== "applying") return known;
  if (known === "applying") return { status: "refused", reason: "error", detail: "This change was already handed to the editor; see the editor." };
  const end = (o: Outcome) => (ledger.set(h.id, kept(o)), o);
  if ((deps.now ?? Date.now()) - h.issuedAt > HANDOFF_TTL_MS) return end({ status: "refused", reason: "expired" });
  if (!bus) return { status: "refused", reason: "no-editor" };
  const answers: Answer[] = [];
  let chosen: string | null = null;
  let onAnswer: () => void = () => {};
  let tie: ReturnType<typeof setTimeout> | null = null;
  let onDone: (o: Outcome) => void = () => {};
  bus.onmessage = (e) => {
    const m = e.data as Message;
    if (!m || typeof m !== "object" || m.id !== h.id) return;
    if (m.t === "answer" && !chosen) {
      answers.push(m);
      // A visible editor answered: the others get a moment, so the one the person looks at can win.
      if (m.ok && m.visible && !tie) tie = setTimeout(() => onAnswer(), deps.tieMs ?? TIE_MS);
    } else if (m.t === "done" && m.rx === chosen) onDone(m.outcome);
  };
  try {
    bus.postMessage({ t: "offer", id: h.id, org: h.org, site: h.site, draft: h.draft, ...(h.read ? { read: true } : {}) } satisfies Message);
    await new Promise<void>((resolve) => {
      onAnswer = resolve;
      setTimeout(resolve, deps.answerMs ?? ANSWER_MS);
    });
    const pick = pickAnswer(answers);
    if ("refused" in pick) return pick.refused.reason === "no-editor" ? pick.refused : end(pick.refused);
    chosen = pick.rx;
    const outcome = await new Promise<Outcome | null>((resolve) => {
      onDone = resolve;
      bus.postMessage({ t: "apply", id: h.id, rx: pick.rx, handoff: h } satisfies Message);
      setTimeout(() => resolve(null), deps.doneMs ?? DONE_MS);
    });
    return end(outcome ?? { status: "refused", reason: "error", detail: "The editor did not answer. Look at the editor before you ask again." });
  } finally {
    if (tie) clearTimeout(tie);
    bus.onmessage = null;
    bus.close();
  }
}

/**
 * An open editor's side: answers offers and applies the change it is picked for. `open()` is where it is now; `apply`
 * applies a change (see applyHandoff). Returns the stop function.
 */
export function listenForHandoffs(
  bus: Bus,
  deps: { rx?: string; open(): OpenEditor | null; visible(): boolean; onScreen?(): boolean; activeAt?(): number; apply(h: Handoff): Promise<Outcome>; ledger: Ledger; onOutcome?(h: Handoff, o: Outcome): void },
): () => void {
  const rx = deps.rx ?? crypto.randomUUID();
  bus.onmessage = (e) => {
    const m = e.data as Message;
    if (!m || typeof m !== "object" || typeof m.id !== "string") return;
    if (m.t === "offer") {
      const a = answerOffer(deps.open(), m);
      const where = { ...(deps.onScreen ? { onScreen: deps.onScreen() } : {}), ...(deps.activeAt ? { activeAt: deps.activeAt() } : {}) };
      bus.postMessage({ t: "answer", id: m.id, rx, visible: deps.visible(), ...where, ...a } satisfies Message);
      return;
    }
    if (m.t !== "apply" || m.rx !== rx) return;
    const h = m.handoff;
    void takeHandoff(h, deps).then((outcome) => bus.postMessage({ t: "done", id: h.id, rx, outcome } satisfies Message));
  };
  return () => {
    bus.onmessage = null;
    bus.close();
  };
}

/**
 * This editor takes a change (from a card, or from the site's channel): at most once per change id (the ledger is this
 * origin's, so every editor frame of this browser shares it), only on the draft it has open, and as the person.
 */
export async function takeHandoff(h: Handoff, deps: { open(): OpenEditor | null; apply(h: Handoff): Promise<Outcome>; ledger: Ledger; onOutcome?(h: Handoff, o: Outcome): void }): Promise<Outcome> {
  const told = (outcome: Outcome) => (deps.onOutcome?.(h, outcome), outcome);
  const known = deps.ledger.get(h.id);
  if (known) return told(known === "applying" ? { status: "refused", reason: "error", detail: "This change is being applied already." } : known);
  // Checked again: the person may have switched drafts since the offer.
  const a = answerOffer(deps.open(), h);
  if (!a.ok) return told({ status: "refused", reason: a.reason, ...(a.openDraft ? { openDraft: a.openDraft } : {}) });
  deps.ledger.set(h.id, "applying");
  let outcome: Outcome;
  try {
    outcome = await deps.apply(h);
  } catch (err) {
    outcome = { status: "refused", reason: "error", detail: err instanceof Error ? err.message : String(err) };
  }
  deps.ledger.set(h.id, kept(outcome));
  return told(outcome);
}

/**
 * Where the store's channel hands an agent's change (web/editor/store.tsx `relay`): the editor that can apply it
 * (useHandoffReceiver) takes the desk while it is mounted. A tab says on the channel that it takes changes only then.
 */
export class RelayDesk {
  private take: ((h: Handoff) => Promise<Outcome>) | null = null;
  private listeners = new Set<(open: boolean) => void>();
  /** Takes the desk; the answer gives it back. */
  serve(take: (h: Handoff) => Promise<Outcome>): () => void {
    this.take = take;
    for (const f of this.listeners) f(true);
    return () => {
      if (this.take !== take) return;
      this.take = null;
      for (const f of this.listeners) f(false);
    };
  }
  get open(): boolean {
    return this.take !== null;
  }
  onChange(f: (open: boolean) => void): () => void {
    this.listeners.add(f);
    return () => void this.listeners.delete(f);
  }
  /** The outcome of a change sent to this tab: refused when no editor of this tab takes changes now. */
  handle(h: Handoff): Promise<Outcome> {
    return this.take ? this.take(h) : Promise.resolve({ status: "refused", reason: "no-editor" });
  }
}

/** A tab's answer goes back on the channel: a read too large for it is refused, not cut. */
export function relayReply(id: string, o: Outcome, max: number): string {
  const text = JSON.stringify({ t: "relayed", id, outcome: o });
  if (text.length <= max) return text;
  return JSON.stringify({ t: "relayed", id, outcome: { status: "refused", reason: "invalid", detail: "The blocks are too large to send at once; ask for fewer blocks." } satisfies Outcome });
}

/** What applyHandoff needs of the editor (web/editor/store.tsx). */
export interface HandoffEditor {
  /** The block is in the open draft (the draft's copy, else live's). */
  exists(name: string): boolean;
  /** The block's body as this tab has it, after `load` (undefined: not loaded). */
  body(name: string): Promise<unknown>;
  editsWaiting(name: string): boolean;
  put(name: string, body: unknown): Promise<"saved" | "conflict">;
  create(name: string, body: unknown): Promise<void>;
}

const resolveTypeOf = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as { __resolveType?: unknown }).__resolveType : undefined);

/**
 * Applies a change to the open draft as the form does: every block is checked first, and nothing is written when one
 * does not fit. A new block needs a whole body (path ""). The type of a block (`__resolveType`) never changes.
 */
export async function applyHandoff(h: Handoff, ed: HandoffEditor): Promise<Outcome> {
  if (h.read) return readHandoff(h, h.read, ed);
  const byBlock = new Map<string, HandoffChange[]>();
  for (const c of h.changes) byBlock.set(c.block, [...(byBlock.get(c.block) ?? []), c]);
  const invalid = (detail: string): Outcome => ({ status: "refused", reason: "invalid", detail });
  const next = new Map<string, { body: unknown; isNew: boolean }>();
  for (const [name, changes] of byBlock) {
    const isNew = !ed.exists(name);
    if (isNew && changes[0]!.path !== "") return invalid(`No block "${name}" in this draft. A new block needs its whole body (path "").`);
    if (!isNew && ed.editsWaiting(name)) return { status: "refused", reason: "unsaved-edits", detail: name };
    const start = isNew ? undefined : await ed.body(name);
    if (!isNew && start === undefined) return invalid(`Could not read the block "${name}".`);
    let body = start;
    try {
      for (const c of changes) body = setAt(body, c.path, c.value);
    } catch (e) {
      if (e instanceof HandoffPathError) return invalid(`${name}: ${e.message}`);
      throw e;
    }
    if (!isNew && typeof resolveTypeOf(start) === "string" && resolveTypeOf(body) !== resolveTypeOf(start)) return invalid(`${name}: its type (__resolveType) cannot change.`);
    if (isNew && typeof resolveTypeOf(body) !== "string") return invalid(`${name}: a new block needs a __resolveType.`);
    next.set(name, { body, isNew });
  }
  const saved: string[] = [];
  let conflict = false;
  for (const [name, { body, isNew }] of next) {
    if (isNew) await ed.create(name, body);
    else if ((await ed.put(name, body)) === "conflict") {
      conflict = true;
      continue;
    }
    saved.push(name);
  }
  return conflict ? { status: "conflict", draft: h.draft, blocks: [...next.keys()] } : { status: "saved", draft: h.draft, blocks: saved };
}

/**
 * A read: each block's body as this editor has it (the person's edits that are not saved yet included, as the form
 * shows them), null when the draft has no such block. Writes nothing.
 */
async function readHandoff(h: Handoff, names: string[], ed: HandoffEditor): Promise<Outcome> {
  const blocks: Record<string, unknown> = {};
  for (const name of names) {
    const body = ed.exists(name) ? await ed.body(name) : null;
    if (body === undefined) return { status: "refused", reason: "invalid", detail: `Could not read the block "${name}".` };
    blocks[name] = body;
  }
  return { status: "read", draft: h.draft, blocks };
}

/**
 * Whether the card tells the model this outcome: only a change it handed now. A chat read again shows the outcome kept
 * in the ledger (`known`), or an old card's "expired": the model heard about those already, or they no longer matter.
 */
export function reportsOutcome(known: Outcome | "applying" | null, o: Outcome): boolean {
  return known === null && !(o.status === "refused" && o.reason === "expired");
}
