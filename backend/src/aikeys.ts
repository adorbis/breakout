// A person's own AI key: Adorbis, Claude, ChatGPT, Gemini or Perplexity. The key is
// checked with the provider, stored encrypted and bound to its owner, used only
// for that person's requests, and never sent back to a browser or written to a
// log. The provider addresses are fixed here: nobody can type an address, which
// would let them aim this server at any host.
import type { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, AuthUser } from "./auth.ts";
import type { Config } from "./config.ts";
import type { Store } from "./db.ts";
import { makeGateway, type Gateway } from "./gateway.ts";
import { log } from "./log.ts";
import { seal, unseal } from "./market/broker.ts";
import type { RateLimiter } from "./ratelimit.ts";

export const PROVIDER_IDS = ["adorbis", "anthropic", "openai", "gemini", "perplexity"] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];
interface Provider { name: string; base: string; keys: string; topup: string; privacy: string; note: string; fallback: string[]; prefer: RegExp; keep: (id: string) => boolean }
export const PROVIDERS: Record<ProviderId, Provider> = {
  adorbis: { name: "Adorbis AI", base: "https://api.adorbistech.com/v1", keys: "https://ai.adorbistech.com/auth", topup: "https://ai.adorbistech.com/pricing", privacy: "https://ai.adorbistech.com/privacy",
    note: "One key, paid with Adorbis credits. Adorbis passes the request to the model provider it chooses.", fallback: ["adorbis/quick", "adorbis/writing", "adorbis/code", "adorbis/auto"], prefer: /^adorbis\/quick$/, keep: (id) => id.startsWith("adorbis/") },
  anthropic: { name: "Claude (Anthropic)", base: "https://api.anthropic.com/v1", keys: "https://platform.claude.com/settings/keys", topup: "https://platform.claude.com/settings/billing", privacy: "https://www.anthropic.com/legal/privacy",
    note: "An API key from the Claude Console. A Claude subscription on its own is not an API key.", fallback: [], prefer: /haiku/, keep: (id) => id.startsWith("claude-") },
  openai: { name: "ChatGPT (OpenAI)", base: "https://api.openai.com/v1", keys: "https://platform.openai.com/api-keys", topup: "https://platform.openai.com/settings/organization/billing", privacy: "https://openai.com/policies/privacy-policy",
    note: "An API key from the OpenAI platform. A ChatGPT subscription on its own is not an API key.", fallback: [], prefer: /mini|luna/, keep: (id) => /^(gpt|o\d|chatgpt)/.test(id) && !/embed|tts|image|audio|realtime|transcri|codex|instruct|search/.test(id) },
  gemini: { name: "Gemini (Google)", base: "https://generativelanguage.googleapis.com/v1beta/openai", keys: "https://aistudio.google.com/apikey", topup: "https://ai.google.dev/gemini-api/docs/billing", privacy: "https://policies.google.com/privacy",
    note: "An API key from Google AI Studio. A Gemini app subscription on its own is not an API key. Google says this API is for professional or business use.", fallback: [], prefer: /flash/, keep: (id) => id.startsWith("gemini-") && !/embed|image|tts|audio|live|robotics|computer|veo/.test(id) },
  perplexity: { name: "Perplexity", base: "https://api.perplexity.ai/orchestrator/v1", keys: "https://console.perplexity.ai/project/keys", topup: "https://console.perplexity.ai", privacy: "https://www.perplexity.ai/hub/legal/privacy-policy",
    note: "An API key from the Perplexity API Console.", fallback: ["perplexity/auto"], prefer: /^perplexity\/auto$/, keep: (id) => !/image|banana|seedream|seedance|video/.test(id) },
};
interface Row { user_id: string; provider: ProviderId; key_enc: string; hint: string; model: string; models: string; created_at: string; checked_at: string | null; problem: string | null }
type Checked = { ok: true; models: string[]; listed: boolean } | { ok: false; status: number; code: string; message: string };
const err = (code: string, message: string) => ({ error: { code, message } });

export class AiKeys {
  private cache = new Map<string, Gateway>();
  private readonly cfg: Config; private readonly db: Store["db"]; private readonly server: Gateway; private readonly f: typeof fetch;
  constructor(cfg: Config, store: Store, server: Gateway, f: typeof fetch = fetch) { this.cfg = cfg; this.db = store.db; this.server = server; this.f = f; }

  allowed(u: Pick<AuthUser, "role">): boolean { const m = this.cfg.BREAKOUT_USER_AI_KEYS; return m === "all" || (m === "admin" && u.role === "admin"); }
  private role(id: string) { return (this.db.prepare("SELECT role FROM users WHERE id = ?").get(id) as { role: AuthUser["role"] } | undefined)?.role ?? "trader"; }
  private row(id: string) { return this.db.prepare("SELECT * FROM ai_keys WHERE user_id = ?").get(id) as unknown as Row | undefined; }
  private base(p: ProviderId) { return p === "adorbis" ? this.cfg.ADORBIS_BASE_URL : PROVIDERS[p].base; }
  private open(r: Row) { return unseal(this.cfg.BREAKOUT_SECRET_KEY!, `ai:${r.provider}:${r.user_id}`, r.key_enc); }

  /** The person's own provider when they have a key, otherwise the server's (which may be off). */
  gatewayFor(id: string): Gateway {
    if (!this.allowed({ role: this.role(id) })) return this.server; const hit = this.cache.get(id); if (hit) return hit;
    const r = this.row(id); if (!r) return this.server; let key: string; try { key = this.open(r); } catch { log.warn("aikey.unreadable", { user: id }); return this.server; }
    const g = makeGateway({ name: r.provider, label: PROVIDERS[r.provider].name, own: true, baseURL: this.base(r.provider), apiKey: key, models: JSON.parse(r.models) as string[], defaultModel: r.model, newTokenLimit: r.provider === "openai", ...(r.provider === "openai" || r.provider === "gemini" ? { minTokens: 4000 } : {}), fetchImpl: this.f });
    this.cache.set(id, g); return g;
  }
  view(id: string) {
    const r = this.row(id); if (!r) return null;
    return { provider: r.provider, name: PROVIDERS[r.provider].name, hint: r.hint, model: r.model, models: JSON.parse(r.models) as string[], created_at: r.created_at, checked_at: r.checked_at, problem: r.problem };
  }
  /** Reads the provider's model list: it proves the key works without using credits. */
  private async test(p: ProviderId, key: string): Promise<Checked> {
    const name = PROVIDERS[p].name, auth: Record<string, string> = p === "anthropic" ? { "x-api-key": key, "anthropic-version": "2023-06-01" } : { authorization: `Bearer ${key}` };
    let res: Response; try { res = await this.f(`${this.base(p)}/models${p === "anthropic" ? "?limit=100" : ""}`, { headers: { accept: "application/json", ...auth }, redirect: "error", signal: AbortSignal.timeout(12_000) }); }
    catch { return { ok: false, status: 502, code: "provider_unreachable", message: `${name} did not answer. Nothing was changed. Try again shortly.` }; }
    const refused = res.status === 400 && /api key/i.test(await res.clone().text().catch(() => "")); // Google answers 400
    if (refused || res.status === 401 || res.status === 403) return { ok: false, status: 400, code: "key_rejected", message: `${name} did not accept this key. Copy the whole key again, or make a new one.` };
    if (res.status === 402) return { ok: false, status: 400, code: "no_credits", message: `${name} says this account has no credits left. Add credits, then try again.` };
    if (res.status === 429) return { ok: false, status: 429, code: "rate_limited", message: `${name} is limiting requests on this key. Wait a minute and try again.` };
    const body = res.ok ? (await res.json().catch(() => null)) as { data?: unknown } | null : null;
    const ids = (Array.isArray(body?.data) ? body.data : []).map((m) => (m as { id?: unknown } | null)?.id).map((x) => (typeof x === "string" ? x.replace(/^models\//, "") : x)).filter((x): x is string => typeof x === "string" && /^[\w./:@-]{1,100}$/.test(x)).filter(PROVIDERS[p].keep);
    const models = [...new Set(ids)].slice(0, 100); if (models.length) return { ok: true, models, listed: true };
    // No usable list. Only a provider with fixed names can continue, and the screen says the key was not confirmed.
    if ((res.ok || res.status === 404 || res.status === 405) && PROVIDERS[p].fallback.length) return { ok: true, models: PROVIDERS[p].fallback, listed: res.ok };
    return { ok: false, status: 502, code: "provider_error", message: `${name} answered in a way Breakout did not expect. Nothing was changed. Try again shortly.` };
  }
  async save(id: string, p: ProviderId, key: string): Promise<Checked> {
    const t = await this.test(p, key); if (!t.ok) return t; const model = t.models.find((m) => PROVIDERS[p].prefer.test(m)) ?? t.models[0]!, at = new Date().toISOString();
    this.db.prepare("INSERT OR REPLACE INTO ai_keys (user_id,provider,key_enc,hint,model,models,created_at,checked_at,problem) VALUES (?,?,?,?,?,?,?,?,NULL)").run(id, p, seal(this.cfg.BREAKOUT_SECRET_KEY!, `ai:${p}:${id}`, key), key.slice(-4), model, JSON.stringify(t.models), at, t.listed ? at : null);
    this.cache.delete(id); return t;
  }
  async recheck(id: string): Promise<Checked | null> {
    const r = this.row(id); if (!r) return null; let key: string; try { key = this.open(r); } catch { return { ok: false, status: 409, code: "unreadable", message: "This saved key can no longer be read. Remove it and add it again." }; }
    const t = await this.test(r.provider, key), at = new Date().toISOString();
    if (t.ok) { const model = t.models.includes(r.model) ? r.model : t.models.find((m) => PROVIDERS[r.provider].prefer.test(m)) ?? t.models[0]!; this.db.prepare("UPDATE ai_keys SET models = ?, model = ?, checked_at = ?, problem = NULL WHERE user_id = ? AND key_enc = ?").run(JSON.stringify(t.models), model, t.listed ? at : null, id, r.key_enc); }
    else this.db.prepare("UPDATE ai_keys SET problem = ? WHERE user_id = ? AND key_enc = ?").run(t.message, id, r.key_enc);
    this.cache.delete(id); return t;
  }
  setModel(id: string, model: string): boolean { const r = this.row(id); if (!r || !(JSON.parse(r.models) as string[]).includes(model)) return false; this.db.prepare("UPDATE ai_keys SET model = ? WHERE user_id = ?").run(model, id); this.cache.delete(id); return true; }
  remove(id: string): boolean { this.cache.delete(id); return Number(this.db.prepare("DELETE FROM ai_keys WHERE user_id = ?").run(id).changes) > 0; }
}

export function mountAiKeys(api: Hono<AppEnv>, k: AiKeys, limiter: RateLimiter): void {
  api.use("/ai-key/*", async (c, next) => { if (!k.allowed(c.get("user"))) return c.json(err("ai_keys_off", "Adding your own AI key is not switched on yet."), 404); await next(); });
  const state = (id: string) => ({ key: k.view(id), providers: PROVIDER_IDS.map((p) => { const x = PROVIDERS[p]; return { id: p, name: x.name, note: x.note, keys_url: x.keys, topup_url: x.topup, privacy_url: x.privacy }; }) });
  api.get("/ai-key", (c) => c.json(state(c.get("user").id)));
  api.put("/ai-key", async (c) => {
    const u = c.get("user").id, w = limiter.take(`aikey:${u}`); if (w) return c.json(err("rate_limited", `Too many attempts. Try again in ${w}s.`), 429);
    const b = z.object({ provider: z.enum(PROVIDER_IDS), key: z.string().trim().regex(/^[\x21-\x7e]{16,400}$/), agree: z.literal(true) }).strict().safeParse(await c.req.json().catch(() => null));
    if (!b.success) return c.json(err("bad_request", "Choose a provider, paste the whole key with no spaces in it, and tick the box."), 400);
    const r = await k.save(u, b.data.provider, b.data.key); if (!r.ok) return c.json(err(r.code, r.message), r.status as 400);
    log.info("aikey.saved", { user: u, provider: b.data.provider }); return c.json(state(u));
  });
  api.patch("/ai-key", async (c) => { const b = z.object({ model: z.string().max(100) }).strict().safeParse(await c.req.json().catch(() => null)); if (!b.success || !k.setModel(c.get("user").id, b.data.model)) return c.json(err("bad_request", "Choose a model from the list."), 400); return c.json(state(c.get("user").id)); });
  api.post("/ai-key/check", async (c) => {
    const u = c.get("user").id, w = limiter.take(`aikey:${u}`); if (w) return c.json(err("rate_limited", `Too many attempts. Try again in ${w}s.`), 429);
    const r = await k.recheck(u); if (!r) return c.json(err("not_found", "No key is saved."), 404); return r.ok ? c.json(state(u)) : c.json(err(r.code, r.message), r.status as 400);
  });
  api.delete("/ai-key", (c) => { const u = c.get("user").id; if (k.remove(u)) log.info("aikey.removed", { user: u }); return c.json(state(u)); });
}
