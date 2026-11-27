import { Hono } from "hono";
import { api } from "./api";
import { auth } from "./auth";
import type { Env } from "./env";
import { handleMcp } from "./mcp";

const app = new Hono<{ Bindings: Env }>();

app.route("/auth", auth);
app.route("/api", api);
app.all("/mcp", (c) => handleMcp(c.req.raw, c.env));
app.get("/.well-known/health", (c) => c.json({ ok: true }));

// Everything else is the SPA (assets with single-page-application fallback).
app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

export default app;
