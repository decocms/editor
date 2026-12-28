// Signing in again for an MCP grant whose Studio login ended, without a reconnect. A refused tool call carries a link to
// this page (src/mcp.ts); the person signs in with deco Studio, confirms, and the grant works again.
//
// The link holds only a random ticket. What it stands for (the grant's session id and the person's email) stays in KV.
// It lives 10 minutes, works once, and renews only that grant, only for a Studio login with the grant's own email: a
// link that reaches somebody else gives nothing.
import { Hono, type Context } from "hono";
import { acceptedSession, shareSession } from "./auth";
import type { Env } from "./env";
import { page } from "./page";
import { endSession, escapeHtml, randomId, sameOrigin } from "./session";
import type { SignIn } from "./signed-out";
import { StudioError } from "./studio";

const TICKET_S = 600;
/** A link is given again while it has this long to live, so a burst of refused calls writes one ticket. */
const REUSE_MS = 5 * 60_000;

interface Ticket {
  sid: string;
  email: string;
  expiresAt: number;
}

const ticketKey = (id: string) => `sign-in:${id}`;
const ticketOfKey = (sid: string) => `sign-in-of:${sid}`;

/** A link that renews the grant `sid` of `email`. */
export async function signInLink(env: Env, origin: string, grant: { sid: string; email: string }): Promise<SignIn> {
  const url = (id: string) => `${origin}/auth/renew/${id}`;
  const known = await env.OAUTH_KV.get<{ id: string; expiresAt: number }>(ticketOfKey(grant.sid), "json");
  if (known && known.expiresAt - Date.now() > REUSE_MS) return { url: url(known.id), expiresAt: known.expiresAt };
  const id = randomId();
  const expiresAt = Date.now() + TICKET_S * 1000;
  await env.OAUTH_KV.put(ticketKey(id), JSON.stringify({ sid: grant.sid, email: grant.email.toLowerCase(), expiresAt } satisfies Ticket), { expirationTtl: TICKET_S });
  await env.OAUTH_KV.put(ticketOfKey(grant.sid), JSON.stringify({ id, expiresAt }), { expirationTtl: TICKET_S });
  return { url: url(id), expiresAt };
}

const COPY = {
  en: {
    title: "Sign in to deco Editor",
    confirm: "Continue in deco Editor?",
    confirmBody: "The deco Editor that is open in your other app will work again as",
    yes: "Continue",
    other: "Use another account",
    done: "You are signed in",
    doneBody: "Go back to the editor. It continues by itself, usually in a few seconds. You can close this tab.",
    ended: "This link is no longer valid",
    endedBody: "It was already used, or it is too old. Go back to the editor and sign in from there again.",
    wrong: "This is a different account",
    wrongBody: "The editor was connected with",
    wrongNow: "You are signed in as",
    wrongHow: "Sign in with the first account to continue. To use this one instead, reconnect the editor in your app.",
    silent: "deco Studio did not answer",
    silentBody: "Reload this page in a moment.",
  },
  "pt-BR": {
    title: "Entrar no deco Editor",
    confirm: "Continuar no deco Editor?",
    confirmBody: "O deco Editor que está aberto no seu outro app volta a funcionar como",
    yes: "Continuar",
    other: "Usar outra conta",
    done: "Você entrou",
    doneBody: "Volte ao editor. Ele continua sozinho, em geral em poucos segundos. Você pode fechar esta aba.",
    ended: "Este link não vale mais",
    endedBody: "Ele já foi usado ou é antigo demais. Volte ao editor e entre de novo por lá.",
    wrong: "Esta é outra conta",
    wrongBody: "O editor foi conectado com",
    wrongNow: "Você entrou como",
    wrongHow: "Entre com a primeira conta para continuar. Para usar esta, reconecte o editor no seu app.",
    silent: "O deco Studio não respondeu",
    silentBody: "Recarregue esta página daqui a pouco.",
  },
} as const;

type C = Context<{ Bindings: Env }>;
const langOf = (c: C): keyof typeof COPY => (/^\s*pt\b/i.test(c.req.header("accept-language") ?? "") ? "pt-BR" : "en");

/** Enough to know one's own account; somebody else with the link does not learn the address. */
export const maskEmail = (email: string) => email.replace(/^(.)[^@]*/, "$1•••");

const strong = (s: string) => `<strong>${escapeHtml(s)}</strong>`;

function answer(c: C, status: 200 | 403 | 410 | 503, build: (t: (typeof COPY)[keyof typeof COPY]) => string) {
  const lang = langOf(c);
  return c.html(page(COPY[lang].title, build(COPY[lang]), lang), status);
}

const ended = (c: C) => answer(c, 410, (t) => `<h1>${t.ended}</h1>\n<p>${t.endedBody}</p>`);

const wrongAccount = (c: C, ticket: Ticket, email: string) =>
  answer(c, 403, (t) => `<h1>${t.wrong}</h1>
<p>${t.wrongBody} ${strong(maskEmail(ticket.email))}. ${t.wrongNow} ${strong(email)}.</p>
<p>${t.wrongHow}</p>
<form method="post"><button class="primary" name="decision" value="switch">${t.other}</button></form>`);

export const renew = new Hono<{ Bindings: Env }>();

renew.onError((e, c) => {
  if (e instanceof StudioError) return answer(c, 503, (t) => `<h1>${t.silent}</h1>\n<p>${t.silentBody}</p>`);
  console.error(e);
  return c.text("Internal Server Error", 500);
});

renew.use("/renew/*", async (c, next) => {
  await next();
  c.header("cache-control", "no-store");
  // The link stays out of the Referer of other sites. Not `no-referrer`: the form would then post `Origin: null`.
  c.header("referrer-policy", "same-origin");
  // No other page may frame the button.
  c.header("content-security-policy", "frame-ancestors 'none'");
  c.header("x-frame-options", "DENY");
});

async function ticketOf(c: C): Promise<{ id: string; ticket: Ticket } | null> {
  const id = c.req.param("ticket") ?? "";
  if (!/^[\w-]{43}$/.test(id)) return null;
  const ticket = await c.env.OAUTH_KV.get<Ticket>(ticketKey(id), "json");
  return ticket && ticket.expiresAt > Date.now() ? { id, ticket } : null;
}

const login = (c: C, id: string, other = false) => c.redirect(`/auth/studio/start?${other ? "switch=1&" : ""}next=${encodeURIComponent(`/auth/renew/${id}`)}`);

renew.get("/renew/:ticket", async (c) => {
  const found = await ticketOf(c);
  if (!found) return ended(c);
  const session = await acceptedSession(c);
  if (!session) return login(c, found.id);
  if (session.email !== found.ticket.email) return wrongAccount(c, found.ticket, session.email);
  return answer(c, 200, (t) => `<h1>${t.confirm}</h1>
<p>${t.confirmBody} ${strong(session.email)}.</p>
<form method="post"><button class="primary" name="decision" value="renew">${t.yes}</button><button class="outline" name="decision" value="switch">${t.other}</button></form>`);
});

renew.post("/renew/:ticket", async (c) => {
  // As POST /authorize: only this page itself may confirm.
  if (!sameOrigin(c)) return c.text("Invalid request.", 403);
  const found = await ticketOf(c);
  if (!found) return ended(c);
  const { id, ticket } = found;
  const decision = (await c.req.formData()).get("decision");
  if (decision === "switch") {
    await endSession(c);
    return login(c, id, true);
  }
  if (decision !== "renew") return c.text("Invalid request.", 400);
  const session = await acceptedSession(c);
  if (!session) return login(c, id);
  if (session.email !== ticket.email) return wrongAccount(c, ticket, session.email);
  // The link ends before it renews: a failure after this asks for a new link, never leaves a used one open.
  await Promise.all([c.env.OAUTH_KV.delete(ticketKey(id)), c.env.OAUTH_KV.delete(ticketOfKey(ticket.sid))]);
  if (!(await shareSession(c, ticket.sid))) return ended(c);
  return answer(c, 200, (t) => `<h1>${t.done}</h1>\n<p>${t.doneBody}</p>`);
});
