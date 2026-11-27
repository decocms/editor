import { Hono } from "hono";
import { api } from "./api";
import { auth } from "./auth";
import { connect, providerFor } from "./connect";
import type { Env } from "./env";

const app = new Hono<{ Bindings: Env }>();

app.route("/auth", auth);
app.route("/api", api);
app.route("/", connect);
app.get("/.well-known/health", (c) => c.json({ ok: true }));

// Everything else is the SPA (assets with single-page-application fallback).
app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

const appHandler: ExportedHandler<Env> = { fetch: (request, env, ctx) => app.fetch(request, env, ctx) };

// /mcp goes through the OAuth provider (src/connect.ts); so do /authorize, /oauth/* and the discovery documents.
export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(request.url);
    if (url.protocol === "http:" && !/^(127\.0\.0\.1|localhost|\[::1\])$/.test(url.hostname)) {
      url.protocol = "https:";
      return Response.redirect(url.toString(), 301);
    }
    if (url.pathname.startsWith("//")) return new Response("not found", { status: 404 });
    return providerFor(url.origin, appHandler).fetch(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
