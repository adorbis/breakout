// Specialist views for the AI. A skill chooses WHICH evidence is attached and
// what the answer must cover. It adds no data of its own and cannot change a
// verdict: decide.ts has finished before the model is called.
import type { EvidenceItem } from "../copilot.ts";
import type { TradingContext } from "../policy.ts";
import { oiRead, SETUP_LABEL } from "./analysis.ts";
import { adx, rsi, swingStop } from "./engines.ts";
import { istDate } from "./calendar.ts";
import { PLANS_OFF, approx } from "./types.ts";
import type { MarketService } from "./service.ts";

export const SKILL_IDS = ["market", "structure", "trend", "regime", "strength", "volume", "options", "news", "opportunity", "plan", "position"] as const;
export type SkillId = (typeof SKILL_IDS)[number];
type Part = "reading" | "sectors" | "technical" | "flow" | "options" | "news" | "ideas" | "gates" | "positions" | "edge";
export const SKILLS: Record<SkillId, { label: string; ask: string; parts: Part[]; needsInstrument: boolean }> = {
  market: { label: "Market analyst", ask: "Explain what the whole market is doing: direction, breadth, sectors, volatility.", parts: ["reading", "sectors"], needsInstrument: false },
  structure: { label: "Market structure", ask: "Explain swings, breaks and the levels that matter, and what would invalidate the reading.", parts: ["technical", "ideas"], needsInstrument: true },
  trend: { label: "Trend and momentum", ask: "Explain direction, strength and signs of exhaustion.", parts: ["technical", "reading"], needsInstrument: true },
  regime: { label: "Regime", ask: "Explain the market regime, why it is classed so, and what would change it.", parts: ["reading"], needsInstrument: false },
  strength: { label: "Relative strength", ask: "Compare the stock with the index and its sector.", parts: ["technical", "sectors"], needsInstrument: true },
  volume: { label: "Volume and participation", ask: "Explain volume, delivery share and futures positioning.", parts: ["flow"], needsInstrument: true },
  options: { label: "Options context", ask: "Explain put/call ratio, open-interest walls and implied volatility, with their limits.", parts: ["options"], needsInstrument: true },
  news: { label: "News and events", ask: "Summarise the listed NSE notices and which could move the price. Do not add news that is not listed.", parts: ["news"], needsInstrument: false },
  opportunity: { label: "Opportunity explainer", ask: "Explain why Breakout found this setup and the evidence for and against it.", parts: ["ideas", "gates", "edge"], needsInstrument: true },
  plan: { label: "Plan reviewer", ask: "Review the plan: entry, stop, target, size, costs and what is still missing. State the verdict exactly as given.", parts: ["ideas", "gates", "edge"], needsInstrument: true },
  position: { label: "Position monitor", ask: "Review the open positions against their stops and targets, saying which source each comes from and how old its price is.", parts: ["positions", "reading"], needsInstrument: false },
};
const ALL: Part[] = ["reading", "sectors", "technical", "flow", "options", "news", "ideas", "gates", "positions"];
const clean = (s: string) => s.replace(/[<>]/g, "").replace(/\s+/g, " ").trim().slice(0, 900);
export const skillPrompt = (id: SkillId | undefined) => (id ? `\n\nFor this answer act as Breakout's "${SKILLS[id].label}" specialist. ${SKILLS[id].ask}` : "");

export function marketEvidence(s: MarketService, user: { id: string; role: string }, ctx: TradingContext | null, skill?: SkillId): EvidenceItem[] {
  if (!s.enabled) return []; const add = (id: string, label: string, text: string | null, as_of: string | null, state: EvidenceItem["state"] = "available"): EvidenceItem => ({ id: `breakout.${id}`, label: `Breakout ${label}`, state: text ? state : "unavailable", text: clean(text ?? "No data."), source: "Breakout engines on NSE data", as_of });
  if (!s.allowed(user)) return [{ ...add("access", "market intelligence", "This account has no access to market data yet: exchange display rights are not established.", null), state: "unavailable" }];
  const c = s.context(), u = s.universe(); if (!c || !u) return [{ ...add("access", "market intelligence", "The first market analysis has not finished.", null), state: "unavailable" }];
  const parts = new Set(skill ? SKILLS[skill].parts : ALL), r = c.reading, day = r.as_of, out: EvidenceItem[] = [], k = ctx?.exchange === "NSE" ? u.stocks.get(ctx.symbol) : undefined;
  if (parts.has("reading")) out.push(add("reading", "market reading", `Regime ${r.regime.label}. ${r.regime.why} ${r.breadth.advancers} up, ${r.breadth.decliners} down of ${r.breadth.n}; ${r.breadth.highs20} at 20-day highs, ${r.breadth.lows20} at lows. ${r.indices.slice(0, 3).map((i) => `${i.name} ${i.close} (${i.d1}% day, ${i.d20}% 20 days)`).join("; ")}.`, day));
  if (parts.has("sectors")) out.push(add("sectors", "sector ranking", r.sectors.map((x) => `${x.sector} ${x.ret20}%`).join("; "), day));
  if (parts.has("news")) { const e = s.ms.events(k?.symbol ?? null, 8); out.push(add("news", "NSE notices", e.map((x) => `${x.symbol} ${x.published_at?.slice(0, 10) ?? ""}: ${x.title} ${x.detail.slice(0, 80)}`).join(" | ") || "No recent notice stored.", e[0]?.published_at ?? null, e.length ? "available" : "idle")); }
  if (ctx && !k) out.push(add("stock", `analysis of ${ctx.symbol}`, null, null));
  if (k) {
    const b = k.prep.b, i = b.length - 1, x = b[i]!, cl = b.map((z) => z.close), hi = Math.max(...b.slice(-20).map((z) => z.high)), lo = Math.min(...b.slice(-20).map((z) => z.low)), dv = k.derivs.at(-1), av = b.slice(-21, -1).reduce((a, z) => a + z.volume, 0) / 20;
    if (parts.has("technical")) out.push(add("technical", `${k.symbol} daily technicals`, `Close ${x.close}; 20-day average ${k.prep.e20[i]!.toFixed(1)}, 50-day ${k.prep.e50[i]!.toFixed(1)}; RSI ${rsi(cl).at(-1)!.toFixed(0)}, ADX ${adx(b).at(-1)!.toFixed(0)}, ATR ${k.prep.atr[i]!.toFixed(1)}; 20-day range ${lo}–${hi}; nearest swing low ${swingStop(b, i)?.toFixed(1) ?? "none"}; stronger than ${c.rs.get(k.symbol) ?? "?"}% of F&O stocks; sector ${k.sector ?? "unknown"}.`, day));
    if (parts.has("flow")) out.push(add("flow", `${k.symbol} participation`, `Volume ${(x.volume / av).toFixed(2)}× the 20-day average; delivery ${x.deliv ?? "?"}%; ${oiRead(k) ? `${oiRead(k)!.label}: ${oiRead(k)!.detail}` : "no futures data"}.`, day));
    if (parts.has("options") && dv) out.push(add("options", `${k.symbol} options`, `Expiry ${dv.opt_expiry}: put/call open interest ${dv.pcr}, largest call OI at ${dv.call_wall}, largest put OI at ${dv.put_wall}, max pain ${dv.max_pain}, implied volatility ${dv.atm_iv ?? "?"}%. End-of-day, not live.`, dv.date));
  }
  if (parts.has("ideas") || parts.has("gates")) {
    const all = s.list(user.id), mine = k ? all.filter((z) => z.opportunity.symbol === k.symbol) : all.slice(0, 6);
    if (!s.canPlans(user.id)) out.push(add("ideas", "opportunities", `${PLANS_OFF} Do not suggest an entry, stop, target or verdict.`, day, "idle"));
    else if (!mine.length) out.push(add("ideas", "opportunities", k ? `No current setup in ${k.symbol}.` : "No current setups.", day, "idle"));
    mine.slice(0, 6).forEach((z, n) => { const o = z.opportunity, p = z.decision.plan; out.push(add(`idea.${n}`, `${o.symbol} ${o.side} ${p.mode_label}`, `${SETUP_LABEL[o.setup]}: ${o.why}. FINAL VERDICT ${z.decision.verdict}: ${z.decision.headline} ${p.label}. Entry about ${approx(p.entry_low)}–${approx(p.entry_high)}, stop about ${approx(p.stop)}, target about ${approx(p.target)}, reward/risk after estimated costs about ${p.net_rr} (spread and slippage are assumed, not measured; prices: ${p.price_basis === "live" ? "live" : "end of day"}, ${p.data_as_of}), size ${p.qty ?? "not set"}.${k ? ` Not passed: ${z.decision.gates.filter((g) => g.state !== "pass").map((g) => `${g.label} (${g.detail})`).join("; ")}` : ""}`, o.as_of)); });
  }
  if (parts.has("positions")) {
    const b = s.broker.view(user.id), ps = s.book.open(user.id); out.push(add("positions", "your recorded positions", ps.length ? ps.slice(0, 12).map((p) => `[${p.kind}] ${p.symbol} ${p.side} ${p.qty} at ${p.entry}, stop ${p.stop}, target ${p.target}, last ${p.last_price ?? "?"} (${p.last_price_at ?? "no price"})`).join("; ") : "None recorded.", istDate()));
    out.push({ ...add("broker", "broker-confirmed positions", b.state === "not_connected" ? "No broker connected." : `${b.state === "ok" ? "Current" : "NOT CURRENT"}, last read ${b.last_ok_at ?? "never"}: ${(b.account?.positions ?? []).slice(0, 12).map((p) => `${p.symbol} ${p.qty} at ${p.avg_price}`).join("; ") || "none"}.`, b.last_ok_at), state: b.state === "ok" ? "available" : b.state === "stale" ? "stale" : "unavailable" });
  }
  return out;
}
