// Running Breakout for a small group of invited testers: invitations, password
// reset links, acceptance of the terms, feedback, account deletion, and
// automatic database backups. There is no email in this release, so links are
// made by the administrator and passed on by them. Only a hash of each link's
// secret is stored, and the secret travels in the #fragment, which browsers
// never send to a server, so it cannot appear in any access log.
import type { Hono } from "hono";
import { z } from "zod";
import { backup, DatabaseSync } from "node:sqlite";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { AppEnv, createAuth } from "./auth.ts";
import { hashPassword } from "./auth.ts";
import type { Config } from "./config.ts";
import type { Store } from "./db.ts";
import type { RateLimiter } from "./ratelimit.ts";
import { log } from "./log.ts";

/** Change this when the terms, privacy or risk text changes in substance: everyone is then asked again. */
export const TERMS_VERSION = "2026-12-31.3";
const INVITE_DAYS = 14, RESET_HOURS = 24, DAY = 86_400_000;
const err = (code: string, message: string) => ({ error: { code, message } });
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const secret = () => randomBytes(24).toString("base64url");
export const Secret = z.string().regex(/^[A-Za-z0-9_-]{32}$/);

export interface InviteRow { id: string; label: string; created_at: string; expires_at: string; used_at: string | null; used_by: string | null; revoked_at: string | null }
export class Beta {
  private readonly db: Store["db"]; private readonly now: () => number;
  constructor(store: Store, now: () => number = Date.now) { this.db = store.db; this.now = now; }
  private iso(ms = 0) { return new Date(this.now() + ms).toISOString(); }
  private tx<T>(f: () => T): T { this.db.exec("BEGIN IMMEDIATE"); try { const r = f(); this.db.exec("COMMIT"); return r; } catch (e) { this.db.exec("ROLLBACK"); throw e; } }

  // --- invitations ----------------------------------------------------------------
  users(): number { return (this.db.prepare("SELECT COUNT(*) n FROM users").get() as { n: number }).n; }
  private openInvites(): number { return (this.db.prepare("SELECT COUNT(*) n FROM invites WHERE used_at IS NULL AND revoked_at IS NULL AND expires_at > ?").get(this.iso()) as { n: number }).n; }
  /** null = the tester limit is reached, counting invitations that are still open. */
  invite(by: string, label: string, max: number): { id: string; code: string; expires_at: string } | null {
    return this.tx(() => {
      if (this.users() + this.openInvites() >= max) return null;
      const id = randomUUID(), code = secret(), expires_at = this.iso(INVITE_DAYS * DAY);
      this.db.prepare("INSERT INTO invites (id,code_hash,label,created_by,created_at,expires_at) VALUES (?,?,?,?,?,?)").run(id, hash(code), label, by, this.iso(), expires_at); return { id, code, expires_at };
    });
  }
  inviteOpen(code: string): boolean { return Boolean(this.db.prepare("SELECT 1 FROM invites WHERE code_hash = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?").get(hash(code), this.iso())); }
  /** Creates the account and spends the invitation together: neither can happen without the other, and one link makes one account. */
  redeem(code: string, create: () => string): string | null {
    return this.tx(() => {
      const r = this.db.prepare("UPDATE invites SET used_at = ? WHERE code_hash = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?").run(this.iso(), hash(code), this.iso());
      if (Number(r.changes) !== 1) return null; const id = create(); this.db.prepare("UPDATE invites SET used_by = ? WHERE code_hash = ?").run(id, hash(code)); return id;
    });
  }
  invites() { return this.db.prepare("SELECT i.id, i.label, i.created_at, i.expires_at, i.used_at, i.revoked_at, u.username used_by FROM invites i LEFT JOIN users u ON u.id = i.used_by ORDER BY i.created_at DESC LIMIT 200").all() as unknown as InviteRow[]; }
  revoke(id: string): boolean { return Number(this.db.prepare("UPDATE invites SET revoked_at = ? WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL").run(this.iso(), id).changes) === 1; }

  // --- password reset ----------------------------------------------------------------
  /** A new link replaces any earlier one for the same person. */
  resetLink(userId: string): { code: string; expires_at: string } { const code = secret(), expires_at = this.iso(RESET_HOURS * 3_600_000); this.tx(() => { this.db.prepare("DELETE FROM password_resets WHERE user_id = ?").run(userId); this.db.prepare("INSERT INTO password_resets VALUES (?,?,?,?)").run(hash(code), userId, this.iso(), expires_at); }); return { code, expires_at }; }
  /** Sets the password, spends the link, and signs the person out everywhere. */
  reset(code: string, passwordHash: string): string | null {
    return this.tx(() => {
      const r = this.db.prepare("SELECT p.user_id, u.username FROM password_resets p JOIN users u ON u.id = p.user_id WHERE p.token_hash = ? AND p.expires_at > ? AND u.disabled = 0").get(hash(code), this.iso()) as { user_id: string; username: string } | undefined; if (!r) return null;
      this.db.prepare("DELETE FROM password_resets WHERE user_id = ?").run(r.user_id); this.db.prepare("UPDATE users SET password_hash = ?, password_changed_at = ? WHERE id = ?").run(passwordHash, this.iso(), r.user_id); this.db.prepare("DELETE FROM sessions WHERE user_id = ?").run(r.user_id); return r.username;
    });
  }

  // --- terms -------------------------------------------------------------------------
  accepted(userId: string): boolean { return Boolean(this.db.prepare("SELECT 1 FROM consents WHERE user_id = ? AND version = ?").get(userId, TERMS_VERSION)); }
  accept(userId: string): void { this.db.prepare("INSERT OR IGNORE INTO consents VALUES (?,?,?)").run(userId, TERMS_VERSION, this.iso()); }

  // --- feedback ------------------------------------------------------------------------
  addFeedback(userId: string, f: { kind: string; view: string; message: string }): void { this.db.prepare("INSERT INTO feedback VALUES (?,?,?,?,?,?)").run(randomUUID(), userId, f.kind, f.view, f.message, this.iso()); }
  feedback() { return this.db.prepare("SELECT f.id, f.kind, f.view, f.message, f.created_at, u.username FROM feedback f JOIN users u ON u.id = f.user_id ORDER BY f.created_at DESC LIMIT 500").all(); }

  /** Removes the account; every table that holds a person's records is removed with it (ON DELETE CASCADE). */
  deleteUser(id: string): void { this.db.prepare("DELETE FROM users WHERE id = ?").run(id); }
}

/** Signed-in routes that must work before the terms are accepted. */
const BEFORE_TERMS = new Set(["/api/me", "/api/consent", "/api/account/delete"]);

export function mountBeta(api: Hono<AppEnv>, d: { cfg: Config; store: Store; beta: Beta; auth: ReturnType<typeof createAuth>; limiter: RateLimiter }): void {
  const { cfg, store, beta, auth } = d;
  api.use("*", async (c, next) => {
    if (cfg.BREAKOUT_CONSENT_REQUIRED && !BEFORE_TERMS.has(c.req.path) && !beta.accepted(c.get("user").id)) return c.json(err("consent_required", "Please read and accept the terms first."), 403);
    await next();
  });
  api.post("/consent", async (c) => {
    const b = z.object({ version: z.literal(TERMS_VERSION), adult: z.literal(true), accept: z.literal(true) }).strict().safeParse(await c.req.json().catch(() => null));
    if (!b.success) return c.json(err("bad_request", "Tick both boxes to continue. If the page is old, reload it."), 400); beta.accept(c.get("user").id); return c.json({ ok: true });
  });
  api.post("/feedback", async (c) => {
    const b = z.object({ kind: z.enum(["problem", "idea", "question"]), view: z.string().regex(/^[a-z]{0,20}$/), message: z.string().trim().min(5).max(2000) }).strict().safeParse(await c.req.json().catch(() => null));
    if (!b.success) return c.json(err("bad_request", "Write a message of 5 to 2,000 characters."), 400); if (d.limiter.take(`feedback:${c.get("user").id}`)) return c.json(err("rate_limited", "Too many messages. Try again shortly."), 429);
    beta.addFeedback(c.get("user").id, b.data); return c.json({ ok: true }, 201);
  });
  api.post("/account/delete", async (c) => {
    const b = z.object({ password: z.string().min(1).max(256) }).strict().safeParse(await c.req.json().catch(() => null)), u = c.get("user"); if (!b.success) return c.json(err("bad_request", "Enter your password to delete the account."), 400);
    if (d.limiter.take(`delete:${u.id}`)) return c.json(err("rate_limited", "Too many attempts. Try again shortly."), 429);
    if (u.role === "admin") return c.json(err("admin_account", "An administrator account cannot be deleted here."), 409);
    if (!(await auth.checkPassword(u.id, b.data.password))) return c.json(err("bad_credentials", "The password is incorrect."), 403);
    auth.logout(c); beta.deleteUser(u.id); log.info("account.deleted", {}); return c.json({ ok: true });
  });

  // --- administrator --------------------------------------------------------------------
  api.get("/admin/testers", auth.requireAdmin, (c) => c.json({ limit: cfg.BREAKOUT_MAX_USERS, users: beta.users(), registration: cfg.BREAKOUT_REGISTRATION, invites: beta.invites(), feedback: beta.feedback() }));
  api.post("/admin/invites", auth.requireAdmin, async (c) => {
    const b = z.object({ label: z.string().trim().min(1).max(80) }).strict().safeParse(await c.req.json().catch(() => null)); if (!b.success) return c.json(err("bad_request", "Say who the invitation is for."), 400);
    if (cfg.BREAKOUT_REGISTRATION !== "invite") return c.json(err("invites_off", "Invitations are switched off on this server."), 409);
    const r = beta.invite(c.get("user").id, b.data.label, cfg.BREAKOUT_MAX_USERS); if (!r) return c.json(err("limit", `The limit of ${cfg.BREAKOUT_MAX_USERS} accounts is reached, counting open invitations.`), 409);
    return c.json({ id: r.id, link: `${cfg.BREAKOUT_PUBLIC_ORIGIN}/register#invite=${r.code}`, expires_at: r.expires_at }, 201);
  });
  api.delete("/admin/invites/:id", auth.requireAdmin, (c) => (beta.revoke(c.req.param("id")) ? c.json({ ok: true }) : c.json(err("not_found", "That invitation is not open."), 404)));
  /** Links and suspensions are for testers. An administrator's own account is managed on the server. */
  const tester = (id: string) => { const p = store.getProfile(id); return p && p.role !== "admin" ? p : null; };
  api.post("/admin/users/:id/reset-link", auth.requireAdmin, (c) => { const p = tester(c.req.param("id")); if (!p) return c.json(err("not_found", "No such tester."), 404); const r = beta.resetLink(p.id); return c.json({ link: `${cfg.BREAKOUT_PUBLIC_ORIGIN}/reset#code=${r.code}`, expires_at: r.expires_at }, 201); });
  api.post("/admin/users/:id/disabled", auth.requireAdmin, async (c) => {
    const p = tester(c.req.param("id")), b = z.object({ disabled: z.boolean() }).strict().safeParse(await c.req.json().catch(() => null)); if (!p) return c.json(err("not_found", "No such tester."), 404); if (!b.success) return c.json(err("bad_request", "Invalid request."), 400);
    store.setDisabled(p.username, b.data.disabled); return c.json({ ok: true });
  });
}

/** Public: use a reset link. The same answer for a wrong, used or expired link. */
export async function useResetLink(beta: Beta, body: unknown, min: number) {
  const b = z.object({ code: Secret, password: z.string().min(min).max(256) }).strict().safeParse(body); if (!b.success) return { status: 400 as const, body: err("bad_request", `The password needs at least ${min} characters, and the link must be complete.`) };
  const name = beta.reset(b.data.code, await hashPassword(b.data.password)); return name ? { status: 200 as const, body: { ok: true, username: name } } : { status: 410 as const, body: err("link_expired", "This link has expired or was already used. Ask for a new one.") };
}

// --- backups ----------------------------------------------------------------------------
const NAME = /^breakout-\d{8}T\d{6}Z\.db$/;
/** One consistent copy, checked before it counts. Only files this function made are ever removed. */
export async function backupNow(db: DatabaseSync, dir: string, keep: number, now = Date.now()): Promise<string> {
  mkdirSync(dir, { recursive: true, mode: 0o700 }); const name = `breakout-${new Date(now).toISOString().replace(/[-:]|\.\d+/g, "")}.db`, tmp = join(dir, `${name}.part`); if (existsSync(tmp)) rmSync(tmp);
  await backup(db, tmp); chmodSync(tmp, 0o600); const x = new DatabaseSync(tmp, { readOnly: true }); let ok: string; try { ok = (x.prepare("PRAGMA quick_check").get() as { quick_check: string }).quick_check; } finally { x.close(); }
  for (const s of ["-wal", "-shm"]) rmSync(`${tmp}${s}`, { force: true }); if (ok !== "ok") { rmSync(tmp); throw new Error("the copy did not pass its check"); }
  renameSync(tmp, join(dir, name)); for (const f of readdirSync(dir).filter((f) => NAME.test(f)).sort().reverse().slice(keep)) rmSync(join(dir, f)); return name;
}
/** Once at start if today has no copy yet, then once a day. */
export function startBackups(store: Store, cfg: Config): () => void {
  const dir = cfg.BREAKOUT_BACKUP_DIR; if (!dir) return () => {}; let busy = false;
  const run = async () => { const day = new Date().toISOString().slice(0, 10).replaceAll("-", ""); if (busy || (existsSync(dir) && readdirSync(dir).some((f) => NAME.test(f) && f.includes(day)))) return; busy = true; try { log.info("backup.done", { file: await backupNow(store.db, dir, cfg.BREAKOUT_BACKUP_KEEP) }); } catch (e) { log.error("backup.failed", { error: e }); } finally { busy = false; } };
  const first = setTimeout(() => void run(), 60_000), t = setInterval(() => void run(), 3_600_000); first.unref(); t.unref(); return () => { clearTimeout(first); clearInterval(t); };
}
