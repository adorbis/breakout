// Connected assistants: how Claude, ChatGPT, Perplexity and similar apps are
// approved, recognised and disconnected. Each one gets its own sign-in (OAuth
// 2.1 with PKCE), so removing one leaves the others alone. Only hashes of codes
// and tokens are stored. An app can only send people back to an address on the
// list below, so nobody can register a look-alike that collects the approval.
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import type { AppEnv, AuthUser } from "./auth.ts";
import type { Beta } from "./beta.ts";
import { clientKey } from "./clientaddr.ts";
import type { Config } from "./config.ts";
import type { Store, UserRole } from "./db.ts";
import { log } from "./log.ts";
import { istDate } from "./market/calendar.ts";
import { RateLimiter } from "./ratelimit.ts";

export const SCOPE = "breakout:read";
/** Limits protect the server and the person's Adorbis balance. */
export const LIMITS = { per_minute: 30, per_day: 500, ai_per_day: 20, connections: 10 } as const;
const CODE_MS = 5 * 60_000, ACCESS_MS = 3_600_000, REFRESH_MS = 30 * 86_400_000, GRACE_MS = 60_000, KEEP_CALLS_MS = 90 * 86_400_000;
/** An AI question that never reached the AI does not count. */
const AI_USED = "tool = 'ask_breakout_ai' AND outcome NOT IN ('blocked', 'bad_input') AND NOT (outcome = 'failed' AND tokens = 0)";
const err = (code: string, message: string) => ({ error: { code, message } });
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const secret = () => randomBytes(32).toString("base64url");

const RETURNS: { host: string; label: string; path: RegExp }[] = [
  { host: "claude.ai", label: "Claude", path: /^\/api\/mcp\/auth_callback$/ },
  { host: "claude.com", label: "Claude", path: /^\/api\/mcp\/auth_callback$/ },
  { host: "chatgpt.com", label: "ChatGPT", path: /^\/(connector\/oauth\/[\w-]+|connector_platform_oauth_redirect)$/ },
  { host: "www.perplexity.ai", label: "Perplexity", path: /^\/rest\/[\w/-]*oauth[\w/-]*$/ },
  { host: "antigravity.google", label: "Google Antigravity", path: /^\/oauth-callback$/ },
];
const LOCAL = new Set(["127.0.0.1", "localhost", "[::1]"]);
/** Where an approval may be sent, or null. Programs on the person's own computer (Claude Code, Hermes, OpenClaw) use a local address. */
export function returnTo(uri: string): { label: string; host: string; local: boolean } | null {
  let u: URL; try { u = new URL(uri); } catch { return null; }
  if (uri.length > 300 || u.username || u.password || u.hash || u.search) return null;
  if (u.protocol === "http:" && LOCAL.has(u.hostname)) return { label: "An app on your computer", host: u.hostname, local: true };
  const r = u.protocol === "https:" && !u.port ? RETURNS.find((x) => x.host === u.hostname && x.path.test(u.pathname)) : undefined;
  return r ? { label: r.label, host: r.host, local: false } : null;
}
/** A local program may use a different port each time; everything else must match exactly. */
const sameReturn = (a: string, b: string) => { if (a === b) return true; const x = returnTo(a), y = returnTo(b); if (!x?.local || !y?.local) return false; const p = new URL(a), q = new URL(b); return p.hostname === q.hostname && p.pathname === q.pathname; };

interface Client { n: string; r: string[] }
export interface Connector { id: string; user_id: string; name: string; host: string; nse: number; created_at: string; last_used_at: string | null }
export interface Caller { connector: Connector; user: AuthUser }
const Ask = z.object({
  client_id: z.string().max(4000), redirect_uri: z.string().max(300), response_type: z.literal("code"), code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  code_challenge_method: z.literal("S256"), state: z.string().max(2000).optional(), resource: z.string().max(300).optional(), scope: z.string().max(300).optional(),
});
type Asked = { ok: true; ask: z.infer<typeof Ask>; name: string; host: string; local: boolean } | { ok: false; message: string };

export class Connectors {
  private readonly cfg: Config; private readonly db: Store["db"]; private readonly beta: Beta; private readonly now: () => number;
  constructor(cfg: Config, store: Store, beta: Beta, now: () => number = Date.now) { this.cfg = cfg; this.db = store.db; this.beta = beta; this.now = now; }
  private iso(ms = 0) { return new Date(this.now() + ms).toISOString(); }
  private tx<T>(f: () => T): T { this.db.exec("BEGIN IMMEDIATE"); try { const r = f(); this.db.exec("COMMIT"); return r; } catch (e) { this.db.exec("ROLLBACK"); throw e; } }
  get on() { return this.cfg.BREAKOUT_MCP !== "off"; }
  get url() { return `${this.cfg.BREAKOUT_PUBLIC_ORIGIN}/mcp`; }
  allowed(u: Pick<AuthUser, "role">) { return this.on && u.role === "admin"; }

  // --- apps ---------------------------------------------------------------------------
  // An app's registration is signed and handed back as its client_id, so strangers cannot fill the database.
  private sign(s: string) { return createHmac("sha256", `connector-client:${this.cfg.BREAKOUT_SECRET_KEY}`).update(s).digest("base64url"); }
  register(name: string, returns: string[]): string { const b = Buffer.from(JSON.stringify({ n: name, r: returns } satisfies Client)).toString("base64url"); return `${b}.${this.sign(b)}`; }
  private client(id: string): Client | null {
    const [b, s] = id.split("."); if (!b || !s) return null; const want = Buffer.from(this.sign(b)), got = Buffer.from(s);
    return want.length === got.length && timingSafeEqual(want, got) ? (JSON.parse(Buffer.from(b, "base64url").toString()) as Client) : null;
  }
  forUs(resource: string | undefined) { const o = this.cfg.BREAKOUT_PUBLIC_ORIGIN; return resource === undefined || [o, `${o}/`, this.url].includes(resource); }

  // --- approval ------------------------------------------------------------------------
  check(body: unknown): Asked {
    const b = Ask.safeParse(body); if (!b.success) return { ok: false, message: "This connection request is incomplete. Start again from the assistant." };
    const c = this.client(b.data.client_id), to = returnTo(b.data.redirect_uri);
    if (!c || !to || !c.r.some((r) => sameReturn(r, b.data.redirect_uri))) return { ok: false, message: "Breakout does not recognise this app, so it was not connected." };
    if (!this.forUs(b.data.resource)) return { ok: false, message: "This request is for a different service, so it was not connected." };
    return { ok: true, ask: b.data, name: to.local && c.n ? c.n : to.label, host: to.host, local: to.local };
  }
  private back(uri: string, state: string | undefined, q: Record<string, string>) { return `${uri}?${new URLSearchParams({ ...q, ...(state === undefined ? {} : { state }), iss: this.cfg.BREAKOUT_PUBLIC_ORIGIN })}`; }
  refuse(a: Extract<Asked, { ok: true }>) { return this.back(a.ask.redirect_uri, a.ask.state, { error: "access_denied" }); }
  full(user: string) { return (this.db.prepare("SELECT COUNT(*) n FROM connectors WHERE user_id = ?").get(user) as { n: number }).n >= LIMITS.connections; }
  approve(user: string, a: Extract<Asked, { ok: true }>, nse: boolean): string {
    const code = secret(); this.db.prepare("DELETE FROM connector_codes WHERE expires_at < ?").run(this.iso(-86_400_000));
    this.db.prepare("INSERT INTO connector_codes (hash,user_id,client_hash,name,host,redirect_uri,challenge,nse,expires_at) VALUES (?,?,?,?,?,?,?,?,?)").run(hash(code), user, hash(a.ask.client_id), a.name, a.host, a.ask.redirect_uri, a.ask.code_challenge, nse ? 1 : 0, this.iso(CODE_MS));
    return this.back(a.ask.redirect_uri, a.ask.state, { code });
  }

  // --- tokens --------------------------------------------------------------------------
  private issue(connector: string) {
    const access = `bo_at_${secret()}`, refresh = `bo_rt_${secret()}`, s = this.db.prepare("INSERT INTO connector_tokens (hash,connector_id,kind,expires_at) VALUES (?,?,?,?)");
    this.db.prepare("DELETE FROM connector_tokens WHERE expires_at < ?").run(this.iso()); s.run(hash(access), connector, "access", this.iso(ACCESS_MS)); s.run(hash(refresh), connector, "refresh", this.iso(REFRESH_MS));
    return { access_token: access, token_type: "Bearer", expires_in: ACCESS_MS / 1000, refresh_token: refresh, scope: SCOPE };
  }
  /** One code makes one connection. A code that comes back a second time was copied, so the connection it made is ended. */
  redeem(f: { code: string; client_id: string; redirect_uri: string; verifier: string }) {
    return this.tx(() => {
      const r = this.db.prepare("SELECT * FROM connector_codes WHERE hash = ?").get(hash(f.code)) as { hash: string; user_id: string; client_hash: string; name: string; host: string; redirect_uri: string; challenge: string; nse: number; expires_at: string; used_by: string | null } | undefined;
      if (!r) return null; if (r.used_by) { this.db.prepare("DELETE FROM connectors WHERE id = ?").run(r.used_by); log.warn("connector.code_reused", { user: r.user_id }); return null; }
      const id = randomUUID(); this.db.prepare("UPDATE connector_codes SET used_by = ? WHERE hash = ?").run(id, r.hash);
      const ok = r.expires_at > this.iso() && r.client_hash === hash(f.client_id) && r.redirect_uri === f.redirect_uri && createHash("sha256").update(f.verifier).digest("base64url") === r.challenge; if (!ok || this.full(r.user_id)) return null;
      this.db.prepare("INSERT INTO connectors (id,user_id,name,host,client_hash,nse,created_at) VALUES (?,?,?,?,?,?,?)").run(id, r.user_id, r.name, r.host, r.client_hash, r.nse, this.iso());
      log.info("connector.connected", { user: r.user_id, app: r.name }); return this.issue(id);
    });
  }
  /** Each refresh token works once. One minute is allowed for an app that asked twice at the same moment; later reuse ends the connection. */
  refresh(token: string, client_id: string) {
    return this.tx(() => {
      const r = this.db.prepare("SELECT t.used_at, t.connector_id, t.expires_at, c.client_hash, c.user_id FROM connector_tokens t JOIN connectors c ON c.id = t.connector_id WHERE t.hash = ? AND t.kind = 'refresh'").get(hash(token)) as { used_at: string | null; connector_id: string; expires_at: string; client_hash: string; user_id: string } | undefined;
      if (!r || r.expires_at <= this.iso() || r.client_hash !== hash(client_id)) return null;
      if (r.used_at && r.used_at < this.iso(-GRACE_MS)) { this.db.prepare("DELETE FROM connectors WHERE id = ?").run(r.connector_id); log.warn("connector.refresh_reused", { user: r.user_id }); return null; }
      this.db.prepare("UPDATE connector_tokens SET used_at = COALESCE(used_at, ?) WHERE hash = ?").run(this.iso(), hash(token)); return this.issue(r.connector_id);
    });
  }
  /** Checked again on every request: a disconnected app, a suspended person or a changed role stops working at once. */
  caller(token: string): Caller | null {
    const r = this.db.prepare("SELECT c.id, c.user_id, c.name, c.host, c.nse, c.created_at, c.last_used_at, u.username, u.role FROM connector_tokens t JOIN connectors c ON c.id = t.connector_id JOIN users u ON u.id = c.user_id WHERE t.hash = ? AND t.kind = 'access' AND t.expires_at > ? AND u.disabled = 0").get(hash(token), this.iso()) as unknown as (Connector & { username: string; role: UserRole }) | undefined;
    if (!r) return null; const { username, role, ...connector } = r, user = { id: r.user_id, username, role };
    return this.allowed(user) && (!this.cfg.BREAKOUT_CONSENT_REQUIRED || this.beta.accepted(user.id)) ? { connector, user } : null;
  }

  // --- the person's own list ---------------------------------------------------------------
  private day() { return new Date(Date.parse(`${istDate(this.now())}T00:00:00+05:30`)).toISOString(); }
  list(user: string) {
    return this.db.prepare(`SELECT c.id, c.name, c.host, c.nse, c.created_at, c.last_used_at, COUNT(k.id) calls_today, COALESCE(SUM(${AI_USED}), 0) ai_today,
      (SELECT COALESCE(SUM(tokens), 0) FROM connector_calls WHERE connector_id = c.id) tokens_90d FROM connectors c LEFT JOIN connector_calls k ON k.connector_id = c.id AND k.at >= ? WHERE c.user_id = ? GROUP BY c.id ORDER BY c.created_at`).all(this.day(), user).map((r) => ({ ...r, nse: Boolean(r.nse) }));
  }
  setNse(user: string, id: string, on: boolean) { return Number(this.db.prepare("UPDATE connectors SET nse = ? WHERE id = ? AND user_id = ?").run(on ? 1 : 0, id, user).changes) === 1; }
  remove(user: string, id: string) { return Number(this.db.prepare("DELETE FROM connectors WHERE id = ? AND user_id = ?").run(id, user).changes) === 1; }

  // --- limits and the usage record -----------------------------------------------------------
  /** Counts before the work starts, so requests sent together cannot pass a limit. Disconnecting and reconnecting does not reset it. Questions and answers are not stored here. */
  start(w: Caller, tool: string, ai: boolean): { id: string } | { over: string } {
    return this.tx(() => {
      const n = (x: string) => (this.db.prepare(`SELECT COUNT(*) n FROM connector_calls WHERE user_id = ? AND at >= ? ${x}`).get(w.user.id, this.day()) as { n: number }).n;
      if (n("") >= LIMITS.per_day) return { over: `The daily limit of ${LIMITS.per_day} requests is used up. It resets at midnight, India time.` };
      if (ai && n(`AND ${AI_USED}`) >= LIMITS.ai_per_day) return { over: `The daily limit of ${LIMITS.ai_per_day} Breakout AI questions is used up. It resets at midnight, India time.` };
      const id = randomUUID(); this.db.prepare("DELETE FROM connector_calls WHERE at < ?").run(this.iso(-KEEP_CALLS_MS)); this.db.prepare("INSERT INTO connector_calls (id,connector_id,user_id,at,tool,outcome) VALUES (?,?,?,?,?,'started')").run(id, w.connector.id, w.user.id, this.iso(), tool);
      this.db.prepare("UPDATE connectors SET last_used_at = ? WHERE id = ?").run(this.iso(), w.connector.id); return { id };
    });
  }
  finish(id: string, outcome: string, tokens = 0) { this.db.prepare("UPDATE connector_calls SET outcome = ?, tokens = ? WHERE id = ?").run(outcome, tokens, id); }
}

/** Public sign-in addresses. They give nothing away: a connection exists only after the owner approves it while signed in. */
export function mountOauth(app: Hono<AppEnv>, k: Connectors, cfg: Config): void {
  if (!k.on) return; const O = cfg.BREAKOUT_PUBLIC_ORIGIN, slow = new RateLimiter(30);
  const resource = { resource: k.url, authorization_servers: [O], scopes_supported: [SCOPE], bearer_methods_supported: ["header"], resource_name: "Breakout" };
  app.get("/.well-known/oauth-protected-resource", (c) => c.json(resource)); app.get("/.well-known/oauth-protected-resource/mcp", (c) => c.json(resource));
  app.get("/.well-known/oauth-authorization-server", (c) => c.json({ issuer: O, authorization_endpoint: `${O}/app/connect`, token_endpoint: `${O}/oauth/token`, registration_endpoint: `${O}/oauth/register`, scopes_supported: [SCOPE], response_types_supported: ["code"], response_modes_supported: ["query"], grant_types_supported: ["authorization_code", "refresh_token"], token_endpoint_auth_methods_supported: ["none"], code_challenge_methods_supported: ["S256"], authorization_response_iss_parameter_supported: true }));
  app.use("/oauth/*", bodyLimit({ maxSize: 16 * 1024, onError: (c) => c.json({ error: "invalid_request" }, 413) }));
  app.use("/oauth/*", async (c, next) => { c.header("Cache-Control", "no-store"); const w = slow.take(`oauth:${c.req.path}:${clientKey(c, cfg.BREAKOUT_TRUSTED_PROXY_HOPS)}`); if (w) { c.header("Retry-After", String(w)); return c.json({ error: "temporarily_unavailable" }, 429); } await next(); });
  app.post("/oauth/register", async (c) => {
    const b = z.object({ redirect_uris: z.array(z.string()).min(1).max(5), client_name: z.string().max(200).optional() }).safeParse(await c.req.json().catch(() => null));
    if (!b.success || !b.data.redirect_uris.every(returnTo)) return c.json({ error: "invalid_redirect_uri", error_description: "Breakout does not accept this app's return address." }, 400);
    const name = (b.data.client_name ?? "").replace(/[^\p{L}\p{N} ._()-]/gu, "").trim().slice(0, 40);
    return c.json({ client_id: k.register(name, b.data.redirect_uris), client_id_issued_at: Math.floor(Date.now() / 1000), client_name: name, redirect_uris: b.data.redirect_uris, grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none", scope: SCOPE }, 201);
  });
  app.post("/oauth/token", async (c) => {
    const f = Object.fromEntries(new URLSearchParams(await c.req.text())), no = (e: string) => c.json({ error: e }, 400); if (!k.forUs(f.resource)) return no("invalid_target");
    if (f.grant_type === "authorization_code") { if (!f.code || !f.client_id || !f.redirect_uri || !/^[\w.~-]{43,128}$/.test(f.code_verifier ?? "")) return no("invalid_request"); const t = k.redeem({ code: f.code, client_id: f.client_id, redirect_uri: f.redirect_uri, verifier: f.code_verifier! }); return t ? c.json(t) : no("invalid_grant"); }
    if (f.grant_type === "refresh_token") { if (!f.refresh_token || !f.client_id) return no("invalid_request"); const t = k.refresh(f.refresh_token, f.client_id); return t ? c.json(t) : no("invalid_grant"); }
    return no("unsupported_grant_type");
  });
}

/** For the signed-in owner: approve, list, change and disconnect. */
export function mountConnectors(api: Hono<AppEnv>, k: Connectors, aiReady: (user: string) => string | null): void {
  const gate = async (c: Context<AppEnv>, next: () => Promise<void>) => { if (!k.allowed(c.get("user"))) return c.json(err("connectors_off", "Connecting assistants is not switched on for this account."), 404); await next(); };
  api.use("/connectors", gate); api.use("/connectors/*", gate);
  const view = (user: string) => ({ url: k.url, limits: LIMITS, ai_note: aiReady(user), items: k.list(user) });
  api.get("/connectors", (c) => c.json(view(c.get("user").id)));
  api.post("/connectors/preview", async (c) => { const a = k.check(await c.req.json().catch(() => null)); return a.ok ? c.json({ name: a.name, host: a.host, local: a.local, full: k.full(c.get("user").id) }) : c.json(err("bad_request", a.message), 400); });
  api.post("/connectors/approve", async (c) => {
    const b = z.object({ request: z.unknown(), approve: z.boolean(), nse: z.boolean() }).strict().safeParse(await c.req.json().catch(() => null)); if (!b.success) return c.json(err("bad_request", "Unknown request."), 400);
    const a = k.check(b.data.request), u = c.get("user").id; if (!a.ok) return c.json(err("bad_request", a.message), 400); if (!b.data.approve) return c.json({ to: k.refuse(a) });
    return k.full(u) ? c.json(err("limit", `You can connect ${LIMITS.connections} assistants. Disconnect one first.`), 409) : c.json({ to: k.approve(u, a, b.data.nse) });
  });
  api.patch("/connectors/:id", async (c) => { const b = z.object({ nse: z.boolean() }).strict().safeParse(await c.req.json().catch(() => null)), u = c.get("user").id; if (!b.success) return c.json(err("bad_request", "Unknown request."), 400); if (!k.setNse(u, c.req.param("id"), b.data.nse)) return c.json(err("not_found", "That assistant is not connected."), 404); log.info("connector.nse", { user: u, on: b.data.nse }); return c.json(view(u)); });
  api.delete("/connectors/:id", (c) => { const u = c.get("user").id; if (!k.remove(u, c.req.param("id"))) return c.json(err("not_found", "That assistant is not connected."), 404); log.info("connector.removed", { user: u }); return c.json(view(u)); });
}
