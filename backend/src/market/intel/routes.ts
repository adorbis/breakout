// HTTP for the trader intelligence. Every answer is for the signed-in user
// only. Read and record: nothing here can reach a broker.
import type { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../../auth.ts";
import type { MarketService } from "../service.ts";
import { answer, buildBrief } from "./companion.ts";
import { recap } from "./memory.ts";
import type { Reasoner, Task } from "./reason.ts";

const err = (code: string, message: string) => ({ error: { code, message } });
export function mountIntel(api: Hono<AppEnv>, s: MarketService, ai: Reasoner, limiter: { take(k: string): number }): void {
  api.use("/intel/*", async (c, next) => { if (!s.enabled) return c.json(err("market_off", "Market intelligence is switched off on this server."), 503); await next(); });
  const slow = (id: string) => limiter.take(`intel:${id}`);
  api.get("/intel/brief", (c) => c.json({ ...buildBrief(s, c.get("user").id), ai: ai.configured(c.get("user").id) }));
  api.get("/intel/observations", (c) => { const u = c.get("user").id, h = Math.min(24 * 14, Math.max(1, Number(c.req.query("hours") ?? 48) || 48)); return c.json({ items: s.intel.observations(u, s.allowedId(u), new Date(Date.parse(s.clock()) - h * 3_600_000).toISOString(), 200).map(({ user_id, ...o }) => ({ ...o, mine: user_id !== null })) }); });
  api.get("/intel/reading", (c) => { const u = c.get("user").id; if (!s.allowedId(u)) return c.json(err("data_rights", "Market data is not available for this account yet: exchange display rights are not established."), 403); const r = s.intel.reading((c.req.query("symbol") ?? "").toUpperCase()); return r ? c.json({ daily: r, intraday: s.canLive(u) ? s.intel.reading(r.symbol, true) : null }) : c.json(err("not_found", "Breakout analyses NSE F&O stocks only."), 404); });
  api.get("/intel/turns", (c) => c.json({ items: s.intel.turns(c.get("user").id), remembered: recap(s.intel.memory.get(c.get("user").id)) }));
  api.delete("/intel/context", (c) => { s.intel.memory.clear(c.get("user").id); return c.json({ ok: true }); });
  api.post("/intel/ask", async (c) => {
    const b = z.object({ text: z.string().trim().min(1).max(4000), symbol: z.string().trim().toUpperCase().max(40).nullish() }).strict().safeParse(await c.req.json().catch(() => null)); if (!b.success) return c.json(err("bad_request", "Write a message of up to 4,000 characters."), 400);
    const u = c.get("user").id, w = slow(u); if (w) return c.json(err("rate_limited", `Too many messages. Try again in ${w}s.`), 429); const a = answer(s, u, b.data.text, b.data.symbol ?? null, "warroom"); if (a.care) { s.intel.turn(u, "warroom", b.data.text, [], a); return c.json(a); } // no AI is asked to word this
    const r = await ai.run(u, "companion", a.conclusion.verdict, a.facts, b.data.text);
    if (r.ok) a.ai = { text: r.text, model: r.model }; else a.ai_note = r.note; s.intel.turn(u, "warroom", b.data.text, [], a); return c.json(a);
  });
  api.post("/intel/explain", async (c) => {
    const b = z.object({ task: z.enum(["brief", "opportunity", "position"]), id: z.string().max(120).optional() }).strict().safeParse(await c.req.json().catch(() => null)); if (!b.success) return c.json(err("bad_request", "Unknown request."), 400); const u = c.get("user").id, w = slow(u); if (w) return c.json(err("rate_limited", `Too many requests. Try again in ${w}s.`), 429);
    let v: string, f: string[]; const t = b.data.task as Task;
    if (t === "opportunity") { const x = s.allowedId(u) ? s.get(u, b.data.id ?? "") : null; if (!x) return c.json(err("not_found", "This opportunity was not found."), 404); v = x.decision.verdict; f = [`${x.opportunity.symbol} ${x.opportunity.side}, ${x.decision.plan.mode_label}`, x.decision.headline, x.opportunity.why, ...x.opportunity.evidence.map((e) => `${e.label}: ${e.value} (${e.effect})`), ...(s.intel.reading(x.opportunity.symbol)?.cautions ?? [])]; }
    else if (t === "position") { const x = s.intel.trader(u).reviews.find((r) => r.id === b.data.id); if (!x) return c.json(err("not_found", "Position not found."), 404); v = x.verdict ?? "NONE"; f = [x.headline, ...x.reasons]; }
    else { const x = buildBrief(s, u); v = x.conclusion.verdict; f = [x.conclusion.headline, ...x.conclusion.why, x.conclusion.do_now, ...(x.market ? [...x.market.text, x.market.prices] : []), ...x.trader.behaviours.map((y) => y.text)]; }
    const r = await ai.run(u, t, v, f); return c.json(r.ok ? { verdict: v, text: r.text, model: r.model, note: "" } : { verdict: v, text: null, model: null, note: r.note });
  });
}
