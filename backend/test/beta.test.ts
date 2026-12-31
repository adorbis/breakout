// Invited testers: invitations, terms, password reset links, account deletion,
// feedback and backups, over the HTTP API. No email, broker or network.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { createGateway } from "../src/gateway.ts";
import { createApp } from "../src/app.ts";
import { hashPassword } from "../src/auth.ts";
import { Beta, TERMS_VERSION, backupNow } from "../src/beta.ts";
import { configureLogger } from "../src/log.ts";

const O = "http://beta.test", PW = "a-long-password-1"; let dir: string, store: Store, app: ReturnType<typeof createApp>, admin: string; const logs: string[] = [];
const make = (x: Record<string, string> = {}) => { const cfg = loadConfig({ BREAKOUT_ENV: "test", BREAKOUT_PUBLIC_ORIGIN: O, BREAKOUT_COOKIE_SECURE: "false", BREAKOUT_DB_PATH: join(dir, "b.db"), BREAKOUT_LOGIN_RATE_PER_MIN: "1000", BREAKOUT_REGISTRATION: "invite", BREAKOUT_CONSENT_REQUIRED: "true", BREAKOUT_MAX_USERS: "6", ...x }); return createApp({ cfg, store, gateway: createGateway(cfg) }); };
const call = async (path: string, o: { m?: string; b?: unknown; c?: string; a?: typeof app } = {}) => { const r = await (o.a ?? app).request(`${O}/api${path}`, { method: o.m ?? (o.b === undefined ? "GET" : "POST"), headers: { origin: O, "content-type": "application/json", ...(o.c ? { cookie: o.c } : {}) }, body: o.b === undefined ? undefined : JSON.stringify(o.b) }); return { status: r.status, body: (await r.json().catch(() => null)) as any, cookie: r.headers.get("set-cookie")?.split(";")[0] }; };
const invite = async (label = "Tester") => { const r = await call("/admin/invites", { b: { label }, c: admin }); assert.equal(r.status, 201, JSON.stringify(r.body)); return { id: r.body.id as string, link: r.body.link as string, code: (r.body.link as string).split("#invite=")[1]! }; };
const join_ = (username: string, code: string, x: object = {}) => call("/auth/register", { b: { username, password: PW, invite: code, accept_terms: TERMS_VERSION, ...x } });
const login = async (u: string, p = PW) => call("/auth/login", { b: { username: u, password: p } });

before(async () => { dir = mkdtempSync(join(tmpdir(), "bo-beta-")); configureLogger("debug", (l) => logs.push(l)); store = new Store(join(dir, "b.db")); store.createUser(randomUUID(), "boss", await hashPassword(PW)); store.setRole("boss", "admin"); app = make(); admin = (await login("boss")).cookie!; assert.equal((await call("/consent", { b: { version: TERMS_VERSION, adult: true, accept: true }, c: admin })).status, 200); });
after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });

test("B1 one invitation makes one ordinary account; without one, or with a made-up, used, withdrawn or expired one, nothing is created", async () => {
  const n = () => new Beta(store).users(), n0 = n(); assert.equal((await call("/auth/register", { b: { username: "nobody", password: PW, accept_terms: TERMS_VERSION } })).status, 403); assert.equal((await join_("nobody", "x".repeat(32))).status, 403); assert.equal(n(), n0);
  const i = await invite("Asha"); assert.ok(i.link.startsWith(`${O}/register#invite=`), "the secret is in the fragment"); const r = await join_("asha", i.code); assert.equal(r.status, 201); assert.equal(r.body.user.role, "trader"); assert.equal((await call("/me", { c: r.cookie! })).body.consent_needed, false);
  assert.equal((await join_("asha2", i.code)).status, 403, "used"); const w = await invite(); assert.equal((await call(`/admin/invites/${w.id}`, { m: "DELETE", c: admin })).status, 200); assert.equal((await join_("late", w.code)).status, 403, "withdrawn");
  const e = await invite(); store.db.prepare("UPDATE invites SET expires_at = ? WHERE id = ?").run(new Date(Date.now() - 1000).toISOString(), e.id); assert.equal((await join_("late", e.code)).status, 403, "expired"); assert.equal(n(), n0 + 1);
});
test("B2 a taken name or missing consent does not spend the invitation, and two people racing on one link get one account", async () => {
  const i = await invite(); assert.equal((await join_("boss", i.code)).status, 409); assert.equal((await join_("ravi", i.code, { accept_terms: undefined })).status, 400); assert.equal((await join_("ravi", i.code, { role: "admin" })).status, 400);
  const r = await Promise.all([join_("ravi", i.code), join_("ravi2", i.code)]); assert.deepEqual(r.map((x) => x.status).sort(), [201, 403]); const other = r.findIndex((x) => x.status === 403) === 0 ? "ravi" : "ravi2"; assert.equal(store.findUserByName(other), undefined);
});
test("B3 the account limit counts open invitations", async () => { const a = make({ BREAKOUT_MAX_USERS: String(new Beta(store).users() + 1) }); const x = await call("/admin/invites", { b: { label: "last" }, c: admin, a }); assert.equal(x.status, 201); assert.equal((await call("/admin/invites", { b: { label: "over" }, c: admin, a })).status, 409); await call(`/admin/invites/${x.body.id}`, { m: "DELETE", c: admin }); });
test("B4 the server, not only the page, refuses everything until the terms are accepted", async () => {
  store.createUser(randomUUID(), "old", await hashPassword(PW)); const c = (await login("old")).cookie!; assert.equal((await call("/me", { c })).body.consent_needed, true);
  for (const p of ["/config", "/preferences", "/watchlists", "/book", "/risk", "/intel/brief", "/market/overview", "/conversations"]) { const r = await call(p, { c }); assert.equal(r.status, 403, p); assert.equal(r.body.error.code, "consent_required", p); }
  assert.equal((await call("/consent", { b: { version: TERMS_VERSION, adult: false, accept: true }, c })).status, 400); assert.equal((await call("/consent", { b: { version: "2020-01-01", adult: true, accept: true }, c })).status, 400); assert.equal((await call("/consent", { b: { version: TERMS_VERSION, adult: true, accept: true }, c })).status, 200); assert.equal((await call("/preferences", { c })).status, 200);
});
test("B5 a reset link works once, ends every session, is replaced by a newer one, and never exists for an administrator", async () => {
  const id = store.findUserByName("old")!.id, c = (await login("old")).cookie!, link = async () => { const r = await call(`/admin/users/${id}/reset-link`, { b: {}, c: admin }); assert.equal(r.status, 201); return (r.body.link as string).split("#code=")[1]!; }, first = await link(), code = await link(), set = (k: string, p = "another-password-2") => call("/auth/reset", { b: { code: k, password: p } });
  assert.equal((await set(first)).status, 410, "the older link is dead"); assert.equal((await set(code, "short")).status, 400); assert.equal((await set(code)).status, 200); assert.equal((await set(code)).status, 410); assert.equal((await call("/me", { c })).status, 401, "signed out everywhere"); assert.equal((await login("old")).status, 401); assert.equal((await login("old", "another-password-2")).status, 200);
  const late = await link(); store.db.prepare("UPDATE password_resets SET expires_at = '2020-01-01T00:00:00.000Z'").run(); assert.equal((await set(late)).status, 410); assert.equal((await call(`/admin/users/${store.findUserByName("boss")!.id}/reset-link`, { b: {}, c: admin })).status, 404);
});
test("B6 testers cannot reach any administrator page or action, and nobody can without signing in", async () => {
  const t = (await login("old", "another-password-2")).cookie!, id = store.findUserByName("asha")!.id;
  for (const [m, p, b] of [["GET", "/admin/testers"], ["GET", "/admin/users"], ["GET", "/admin/contact-requests"], ["POST", "/admin/invites", { label: "x" }], ["DELETE", "/admin/invites/x"], ["POST", `/admin/users/${id}/reset-link`, {}], ["POST", `/admin/users/${id}/disabled`, { disabled: true }]] as [string, string, unknown?][]) { assert.equal((await call(p, { m, b, c: t })).status, 403, p); assert.equal((await call(p, { m, b })).status, 401, p); }
});
test("B7 suspending ends access at once and can be undone; the administrator cannot be suspended", async () => {
  const id = store.findUserByName("asha")!.id, c = (await login("asha")).cookie!; assert.equal((await call(`/admin/users/${id}/disabled`, { b: { disabled: true }, c: admin })).status, 200); assert.equal((await call("/me", { c })).status, 401); assert.equal((await login("asha")).status, 401);
  await call(`/admin/users/${id}/disabled`, { b: { disabled: false }, c: admin }); assert.equal((await login("asha")).status, 200); assert.equal((await call(`/admin/users/${store.findUserByName("boss")!.id}/disabled`, { b: { disabled: true }, c: admin })).status, 404);
});
test("B8 feedback reaches the administrator with the page it came from", async () => { const c = (await login("asha")).cookie!; assert.equal((await call("/feedback", { b: { kind: "problem", view: "book", message: "The stop box is hard to find" }, c })).status, 201); assert.equal((await call("/feedback", { b: { kind: "problem", view: "book", message: "x" }, c })).status, 400); const f = (await call("/admin/testers", { c: admin })).body.feedback; assert.deepEqual([f[0].username, f[0].view, f[0].kind], ["asha", "book", "problem"]); });
test("B9 deleting an account needs the password and removes every row that belongs to it, in every table", async () => {
  const c = (await login("asha")).cookie!, id = store.findUserByName("asha")!.id; await call("/watchlists", { b: { name: "Mine" }, c }); await call("/preferences", { m: "PUT", b: { theme: "dark" }, c }); await call("/conversations", { b: {}, c });
  const tables = (store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).flatMap(({ name }) => (store.db.prepare(`PRAGMA table_info(${name})`).all() as { name: string }[]).filter((k) => k.name === "user_id" || k.name === "owner").map((k) => [name, k.name] as const)); assert.ok(tables.length >= 15);
  const rows = () => tables.reduce((n, [t, k]) => n + (store.db.prepare(`SELECT COUNT(*) n FROM ${t} WHERE ${k} = ?`).get(id) as { n: number }).n, 0); assert.ok(rows() >= 5);
  assert.equal((await call("/account/delete", { b: { password: "wrong" }, c })).status, 403); assert.ok(store.findUserByName("asha")); assert.equal((await call("/account/delete", { b: { password: PW }, c })).status, 200); assert.equal(rows(), 0); assert.equal(store.findUserByName("asha"), undefined); assert.equal((await call("/me", { c })).status, 401);
  assert.equal((await call("/account/delete", { b: { password: PW }, c: admin })).status, 409, "the administrator stays");
});
test("B10 link secrets are stored only as hashes and never logged", async () => { const i = await invite("Secret check"); await join_("mira", i.code); const x = store.db.prepare("SELECT * FROM invites").all(); assert.ok(!JSON.stringify(x).includes(i.code)); assert.ok(!logs.join("\n").includes(i.code)); assert.ok(!JSON.stringify((await call("/admin/testers", { c: admin })).body).includes(i.code)); });
test("B11 invitations and terms are off unless switched on", () => { const c = loadConfig({ BREAKOUT_PUBLIC_ORIGIN: O, BREAKOUT_DB_PATH: ":memory:" } as NodeJS.ProcessEnv); assert.deepEqual([c.BREAKOUT_REGISTRATION, c.BREAKOUT_CONSENT_REQUIRED, c.BREAKOUT_BACKUP_DIR, c.BREAKOUT_COOKIE_NAME], ["closed", false, undefined, "breakout_session"]); });
test("B12 a backup opens, holds the data, is private, and only our own old copies are removed", async () => {
  const d = join(dir, "bk"); let last = ""; for (let k = 0; k < 4; k++) last = await backupNow(store.db, d, 2, Date.parse("2026-12-28T00:00:00Z") + k * 86_400_000); writeFileSync(join(d, "keep-me.txt"), "x"); last = await backupNow(store.db, d, 2, Date.parse("2027-01-02T00:00:00Z"));
  const f = readdirSync(d); assert.equal(f.filter((x) => x.endsWith(".db")).length, 2); assert.ok(f.includes("keep-me.txt")); assert.equal(f.length, 3); assert.equal(statSync(join(d, last)).mode & 0o077, 0); const x = new DatabaseSync(join(d, last), { readOnly: true }); assert.ok((x.prepare("SELECT COUNT(*) n FROM users").get() as { n: number }).n >= 2); x.close();
});
