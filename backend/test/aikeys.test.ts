// A person's own AI key: off by default, checked before it is saved, encrypted,
// bound to its owner, used only for them, never shown again, and gone with the account.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { createApp } from "../src/app.ts";
import { hashPassword } from "../src/auth.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { createGateway } from "../src/gateway.ts";
import { configureLogger } from "../src/log.ts";
import { PROVIDERS } from "../src/aikeys.ts";
import { Beta } from "../src/beta.ts";

const O = "http://localhost:8080", PW = "correct horse battery", KEYS = { asha: "sk-asha-1111-secret-AAAA", ravi: "sk-ravi-2222-secret-BBBB" };
let dir: string, store: Store; const logs: string[] = [], calls: { url: string; auth: string; body: any }[] = []; let reply: (url: string, body: any) => Response;
const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { "content-type": "application/json" } });
const LIST: Record<string, string[]> = { "api.adorbistech.com": ["adorbis/quick", "adorbis/writing", "hidden/upstream"], "api.anthropic.com": ["claude-opus-5-6", "claude-haiku-5-5"], "api.openai.com": ["text-embedding-9", "gpt-6-sol", "gpt-6-luna", "gpt-image-2"], "generativelanguage.googleapis.com": ["models/gemini-pro-9", "models/gemini-9-flash", "models/gemini-embedding-9"], "api.perplexity.ai": ["perplexity/auto", "openai/gpt-6-luna", "openai/gpt-image-2"] };
const normal = (url: string, body: any): Response => (body ? json({ id: "1", object: "chat.completion", created: 1, model: body.model, choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "not json" } }], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } }) : json({ data: LIST[new URL(url).hostname]!.map((id) => ({ id })) }));
const net = (async (u: string | URL | Request, init?: RequestInit) => { const url = String(u), h = new Headers(init?.headers), body = init?.body ? JSON.parse(String(init.body)) : null; calls.push({ url, auth: h.get("x-api-key") ?? h.get("authorization")?.replace("Bearer ", "") ?? "", body }); return reply(url, body); }) as typeof fetch;
const make = (x: Record<string, string> = {}) => { const cfg = loadConfig({ BREAKOUT_ENV: "test", BREAKOUT_PUBLIC_ORIGIN: O, BREAKOUT_COOKIE_SECURE: "false", BREAKOUT_DB_PATH: join(dir, "a.db"), BREAKOUT_LOGIN_RATE_PER_MIN: "200", BREAKOUT_CHAT_RATE_PER_MIN: "200", BREAKOUT_SECRET_KEY: "s".repeat(40), BREAKOUT_USER_AI_KEYS: "all", BREAKOUT_MARKET_ENABLED: "true", BREAKOUT_MARKET_AUDIENCE: "all", ...x } as NodeJS.ProcessEnv); return createApp({ cfg, store, gateway: createGateway(cfg, net), aiFetch: net }); };
let app: ReturnType<typeof make>; const jar: Record<string, string> = {};
const call = async (p: string, o: { m?: string; b?: unknown; as?: string; a?: typeof app } = {}) => { const r = await (o.a ?? app).request(`/api${p}`, { method: o.m ?? (o.b === undefined ? "GET" : "POST"), headers: { origin: O, "content-type": "application/json", ...(o.as ? { cookie: jar[o.as]! } : {}) }, ...(o.b === undefined ? {} : { body: JSON.stringify(o.b) }) }); const text = await r.text(); let body: any = null; try { body = JSON.parse(text); } catch { /* a stream */ } return { status: r.status, body, text, cookie: r.headers.get("set-cookie") }; };
const put = (as: string, provider: string, key: string, x: object = {}) => call("/ai-key", { m: "PUT", as, b: { provider, key, agree: true, ...x } });
const id = (u: string) => (store.db.prepare("SELECT id FROM users WHERE username = ?").get(u) as { id: string }).id;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "bo-aikey-")); configureLogger("debug", (l) => logs.push(l)); store = new Store(join(dir, "a.db")); reply = normal; app = make();
  for (const [u, r] of [["asha", "trader"], ["ravi", "trader"], ["meena", "trader"], ["boss", "admin"]] as const) { store.createUser(randomUUID(), u, await hashPassword(PW)); if (r === "admin") store.db.prepare("UPDATE users SET role = 'admin' WHERE username = ?").run(u); jar[u] = (await call("/auth/login", { b: { username: u, password: PW } })).cookie!.split(";")[0]!; }
});
after(() => { store.db.close(); rmSync(dir, { recursive: true, force: true }); });

test("K1 off by default, can be limited to the administrator, and needs the server's encryption secret", async () => {
  const off = make({ BREAKOUT_USER_AI_KEYS: "off" }); for (const u of ["asha", "boss"]) { assert.equal((await call("/ai-key", { as: u, a: off })).status, 404); assert.equal((await call("/config", { as: u, a: off })).body.aiKeyAllowed, false); }
  const adm = make({ BREAKOUT_USER_AI_KEYS: "admin" }); assert.equal((await call("/ai-key", { as: "asha", a: adm })).status, 404); assert.equal((await call("/ai-key", { as: "boss", a: adm })).status, 200);
  assert.throws(() => make({ BREAKOUT_SECRET_KEY: "" }), /needs BREAKOUT_SECRET_KEY/); assert.equal((await call("/ai-key")).status, 401);
});
test("K2 a key is checked with its own provider before it is saved, without a paid request", async () => {
  for (const [p, host, model] of [["adorbis", "api.adorbistech.com", "adorbis/quick"], ["anthropic", "api.anthropic.com", "claude-haiku-5-5"], ["openai", "api.openai.com", "gpt-6-luna"], ["gemini", "generativelanguage.googleapis.com", "gemini-9-flash"], ["perplexity", "api.perplexity.ai", "perplexity/auto"]] as const) {
    calls.length = 0; const r = await put("asha", p, KEYS.asha); assert.equal(r.status, 200, r.text); assert.equal(r.body.key.model, model); assert.equal(calls.length, 1); assert.equal(new URL(calls[0]!.url).hostname, host); assert.equal(calls[0]!.body, null); assert.equal(calls[0]!.auth, KEYS.asha);
    assert.ok(!r.body.key.models.some((m: string) => /embed|image|upstream/.test(m)), r.body.key.models.join());
  }
});
test("K3 a refused key, an empty account, an outage or a bad form saves nothing and says why", async () => {
  await put("asha", "adorbis", KEYS.asha); const had = (await call("/ai-key", { as: "asha" })).body.key;
  for (const [status, code, re] of [[401, 400, /did not accept this key/], [402, 400, /no credits left/], [429, 429, /limiting/], [500, 502, /did not expect/]] as const) { reply = () => json({ error: { message: `bad ${KEYS.ravi}` } }, status); const r = await put("asha", "openai", KEYS.ravi); assert.equal(r.status, code); assert.match(r.body.error.message, re); assert.ok(!r.text.includes(KEYS.ravi)); }
  reply = () => json({ error: { code: 400, message: "Please pass a valid API key" } }, 400); assert.match((await put("asha", "gemini", KEYS.ravi)).body.error.message, /did not accept this key/);
  reply = () => { throw new Error("down"); }; assert.match((await put("asha", "openai", KEYS.ravi)).body.error.message, /did not answer/); reply = normal;
  for (const b of [{ agree: false }, { agree: undefined }, { key: "short" }, { key: "has a space in the middle of it" }, { provider: "other" }, { base_url: "http://127.0.0.1" }]) assert.equal((await put("asha", "openai", KEYS.ravi, b)).status, 400, JSON.stringify(b));
  assert.deepEqual((await call("/ai-key", { as: "asha" })).body.key, had);
});
test("K4 the key is never returned, logged or stored readable, and a copied row does not open for someone else", async () => {
  await put("asha", "adorbis", KEYS.asha); await put("ravi", "anthropic", KEYS.ravi); assert.equal((await call("/ai-key", { as: "asha" })).body.key.hint, "AAAA");
  for (const p of ["/ai-key", "/config", "/integrations", "/me", "/conversations"]) for (const u of ["asha", "ravi", "boss"]) { const t = (await call(p, { as: u })).text; for (const k of Object.values(KEYS)) assert.ok(!t.includes(k) && !t.includes(k.slice(0, 12)), `${p} ${u}`); }
  assert.ok(!logs.join("\n").includes("secret-")); store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)"); for (const f of readdirSync(dir)) assert.ok(!readFileSync(join(dir, f)).includes("secret-"), f);
  store.db.prepare("INSERT INTO ai_keys SELECT ?, provider, key_enc, hint, model, models, created_at, checked_at, problem FROM ai_keys WHERE user_id = ?").run(id("meena"), id("asha")); calls.length = 0;
  const r = await call("/intel/ask", { as: "meena", b: { text: "is the market open" } }); assert.equal(r.status, 200); assert.equal(calls.length, 0, "the copied key was not used"); await call("/ai-key", { m: "DELETE", as: "meena" });
});
test("K5 each person's question uses their own key and nobody else's; a person without a key uses none", async () => {
  await put("asha", "adorbis", KEYS.asha); await put("ravi", "anthropic", KEYS.ravi); assert.equal((await call("/config", { as: "asha" })).body.gatewayConfigured, true); assert.equal((await call("/config", { as: "meena" })).body.gatewayConfigured, false);
  for (const [u, host, key] of [["asha", "api.adorbistech.com", KEYS.asha], ["ravi", "api.anthropic.com", KEYS.ravi]] as const) { calls.length = 0; const r = await call("/intel/ask", { as: u, b: { text: "how does my day look" } }); assert.equal(r.status, 200); assert.equal(calls.length, 1, "one attempt only: the person pays"); assert.equal(calls[0]!.auth, key); assert.equal(new URL(calls[0]!.url).hostname, host); assert.match(r.body.ai_note, /failed Breakout's checks/); assert.ok(!JSON.stringify(calls[0]!.body).includes(u), "the username is not sent"); }
  calls.length = 0; assert.equal((await call("/intel/ask", { as: "meena", b: { text: "how does my day look" } })).status, 200); assert.equal(calls.length, 0);
});
test("K6 a failure is explained to the person who can fix it", async () => {
  await put("asha", "adorbis", KEYS.asha);
  for (const [status, body, re] of [[402, {}, /Your Adorbis AI credits are used up/], [401, {}, /did not accept your key/], [403, { error: "model_access_denied" }, /cannot use this model/]] as const) { reply = (u, b) => (b ? json(body, status) : normal(u, b)); await call("/ai-key/check", { as: "asha", b: {} }); const r = await call("/intel/ask", { as: "asha", b: { text: "how does my day look" } }); assert.match(r.body.ai_note, re); assert.match(r.body.ai_note, /rule-based answer/); assert.ok(r.body.conclusion.headline.length > 10, "the rule-based answer is still there"); }
  reply = normal;
});
test("K7 chat goes through the person's own key; OpenAI gets the limit name it accepts", async () => {
  await put("asha", "openai", KEYS.asha); const g = PROVIDERS.openai; assert.ok(g.base.startsWith("https://"));
  const c = (await call("/conversations", { as: "asha", b: { model: "gpt-6-luna" } })).body.conversation; assert.equal(c.model, "gpt-6-luna"); calls.length = 0;
  const r = await call("/chat", { as: "asha", b: { id: c.id, trigger: "submit-message", model: "gpt-6-luna", message: { id: randomUUID(), role: "user", parts: [{ type: "text", text: "hello" }] } } }); assert.equal(r.status, 200, r.text);
  assert.equal(calls.length, 1); assert.equal(calls[0]!.auth, KEYS.asha); assert.equal(calls[0]!.body.max_tokens, undefined); assert.ok(calls[0]!.body.max_completion_tokens >= 4000); assert.ok(!JSON.stringify(calls[0]!.body).includes("asha"), "the username is not sent");
  assert.equal((await call("/chat", { as: "asha", b: { id: c.id, trigger: "submit-message", model: "adorbis/quick", message: { id: randomUUID(), role: "user", parts: [{ type: "text", text: "hello" }] } } })).status, 400, "a model of another provider is refused");
});
test("K9 Gemini: names without the list prefix, room for hidden reasoning", async () => {
  assert.equal((await put("asha", "gemini", KEYS.asha)).body.key.models.join(), "gemini-pro-9,gemini-9-flash"); calls.length = 0; await call("/intel/ask", { as: "asha", b: { text: "how does my day look" } });
  assert.equal(calls[0]!.url, "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"); assert.equal(calls[0]!.body.model, "gemini-9-flash"); assert.ok(calls[0]!.body.max_tokens >= 4000); await put("asha", "adorbis", KEYS.asha);
});
test("K8 changing the model, a later refusal, removing the key and deleting the account", async () => {
  await put("ravi", "anthropic", KEYS.ravi); assert.equal((await call("/ai-key", { m: "PATCH", as: "ravi", b: { model: "claude-opus-5-6" } })).body.key.model, "claude-opus-5-6"); assert.equal((await call("/ai-key", { m: "PATCH", as: "ravi", b: { model: "gpt-6-sol" } })).status, 400); assert.equal((await call("/config", { as: "ravi" })).body.defaultModel, "claude-opus-5-6");
  reply = () => json({}, 401); assert.equal((await call("/ai-key/check", { as: "ravi", b: {} })).status, 400); assert.match((await call("/ai-key", { as: "ravi" })).body.key.problem, /did not accept/); reply = normal; assert.equal((await call("/ai-key/check", { as: "ravi", b: {} })).body.key.problem, null);
  assert.equal((await call("/ai-key", { m: "DELETE", as: "ravi" })).body.key, null); assert.equal((await call("/config", { as: "ravi" })).body.gatewayConfigured, false);
  await put("ravi", "anthropic", KEYS.ravi); const n = () => (store.db.prepare("SELECT COUNT(*) n FROM ai_keys").get() as { n: number }).n, b = n(); new Beta(store).deleteUser(id("ravi")); assert.equal(n(), b - 1);
});
