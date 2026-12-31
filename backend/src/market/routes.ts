// HTTP for the market module. Read and record only: no route here, and no code
// it reaches, can send an order to a broker.
import type { Context, Hono, Next } from "hono";
import { z } from "zod";
import type { AppEnv } from "../auth.ts";
import type { MarketService } from "./service.ts";
import { PLANS_OFF } from "./types.ts";
import { DEFAULT_RISK, RiskSettings, validUntil } from "./decide.ts";
import { isPending } from "./book.ts";
import { MODE_RULES, segmentFor } from "./modes.ts";
import { MODES, dayOf } from "./types.ts";
import { calendarKnown, istDate, isTradingDay, lastCompleteDay, marketOpen, nextSession } from "./calendar.ts";
import { SKILLS, SKILL_IDS } from "./skills.ts";
import { oiRead } from "./analysis.ts";
import { structureOf } from "./levels.ts";
import { RATES } from "./costs.ts";

const err = (code: string, message: string) => ({ error: { code, message } });
const px = z.number().positive().max(1e7);
const Add = z.discriminatedUnion("source", [
  z.object({ source: z.literal("opportunity"), kind: z.enum(["manual", "paper"]), opportunity_id: z.string().max(120), qty: z.number().int().positive().max(1e7).optional(), entry: px.optional(), note: z.string().trim().max(300).optional() }).strict(),
  z.object({ source: z.literal("manual"), kind: z.literal("manual"), symbol: z.string().trim().toUpperCase().max(40), side: z.enum(["LONG", "SHORT"]), mode: z.enum(MODES), qty: z.number().int().positive().max(1e7), entry: px, stop: px, target: px, note: z.string().trim().max(300).optional() }).strict(),
]);
const orderly = (side: string, stop: number, entry: number, target: number) => (side === "LONG" ? stop < entry && entry < target : stop > entry && entry > target);

export function mountMarket(api: Hono<AppEnv>, s: MarketService): void {
  const gate = (c: { get: (k: "user") => { id: string; role: string } }) => (!s.enabled ? err("market_off", "Market intelligence is switched off on this server.") : !s.allowed(c.get("user")) ? err("data_rights", "Market data is not available for this account yet: exchange display rights are not established.") : null);
  api.use("/market/*", async (c, next) => { const g = gate(c); if (g) return c.json(g, g.error.code === "market_off" ? 503 : 403); await next(); });

  const plansOff = async (c: Context<AppEnv>, next: Next) => { if (!s.canPlans(c.get("user").id)) return c.json(err("plans_off", PLANS_OFF), 403); await next(); };
  api.use("/market/opportunities", plansOff); api.use("/market/opportunity", plansOff);

  api.get("/market/status", (c) => { const t = Date.now(), day = istDate(t); return c.json({ now: new Date(t).toISOString(), market_open: marketOpen(t), trading_day: isTradingDay(day), calendar_known: calendarKnown(day), next_session: nextSession(t), analysis_for: s.universe()?.asOf ?? null, expected: lastCompleteDay(t), data: s.dataState(c.get("user").id), stocks: s.universe()?.stocks.size ?? 0, sources: s.ms.healthAll().filter((h) => !h.source.startsWith("broker:")), alerts: s.book.delivery(c.get("user").id), costs: Object.values(RATES).map((r) => ({ label: r.label, verified: r.verified })) }); });
  api.get("/market/overview", (c) => { const r = s.context()?.reading; return r ? c.json({ ready: true, reading: r, news: s.ms.events(null, 25) }) : c.json({ ready: false }); });
  api.get("/market/opportunities", (c) => c.json({ ready: Boolean(s.universe()), analysis_for: s.universe()?.asOf ?? null, market_open: marketOpen(), live: ["live", "delayed"].includes(s.dataState(c.get("user").id).live), items: s.list(c.get("user").id).map((x) => ({ id: x.opportunity.id, symbol: x.opportunity.symbol, name: x.opportunity.name, sector: x.opportunity.sector, mode: x.opportunity.mode, mode_label: x.decision.plan.mode_label, side: x.opportunity.side, setup: x.opportunity.setup, score: x.opportunity.score, close: x.opportunity.close, as_of: x.opportunity.as_of, valid_until: validUntil(x.opportunity), verdict: x.decision.verdict, headline: x.decision.headline, plan: x.decision.plan, live: x.live })) }));
  api.get("/market/opportunity", (c) => { const x = s.get(c.get("user").id, c.req.query("id") ?? ""); return x ? c.json(x) : c.json(err("not_found", "This opportunity was not found."), 404); });
  api.get("/market/instrument", (c) => {
    const sym = (c.req.query("symbol") ?? "").toUpperCase(), k = s.universe()?.stocks.get(sym); if (!k) return c.json(err("not_found", "Breakout analyses NSE F&O stocks only."), 404); const b = k.prep.b;
    return c.json({ symbol: k.symbol, name: k.name, sector: k.sector, lot: k.lot, banned_for: k.banned_for, ban: { day: s.ms.banDay(), banned: s.banned(sym) }, as_of: dayOf(b.at(-1)!.time), rs: s.context()?.rs.get(sym) ?? null, structure: structureOf(k.prep), oi: oiRead(k), derivs: k.derivs.at(-1) ?? null, live: s.livePrice(c.get("user").id, sym), candles: b.slice(-250).map((x) => ({ time: x.time, open: x.open, high: x.high, low: x.low, close: x.close, volume: x.volume })), events: s.ms.events(sym, 12), ideas: s.list(c.get("user").id).filter((x) => x.opportunity.symbol === sym) });
  });
  api.get("/market/performance", (c) => { const u = c.get("user").id, sum = (k: string) => { const r = s.book.closed(u, 1000).filter((p) => p.kind === k && p.exit_price !== null); return { trades: r.length, wins: r.filter((p) => p.net_pnl! > 0).length, net_pnl: Math.round(r.reduce((a, p) => a + p.net_pnl!, 0) * 100) / 100, costs: Math.round(r.reduce((a, p) => a + p.costs!, 0) * 100) / 100 }; }; return c.json({ ...s.results(u), mine: { manual: sum("manual"), paper: sum("paper") } }); });
  api.get("/market/skills", (c) => c.json({ skills: SKILL_IDS.filter((id) => s.canPlans(c.get("user").id) || (id !== "opportunity" && id !== "plan")).map((id) => ({ id, label: SKILLS[id].label, needs_instrument: SKILLS[id].needsInstrument })) }));

  // --- private to the signed-in user -----------------------------------------------
  api.get("/risk", (c) => c.json({ risk: s.book.risk(c.get("user").id), waiting: s.book.waiting(c.get("user").id), defaults: DEFAULT_RISK, modes: Object.values(MODE_RULES).map((m) => ({ id: m.id, label: m.shortLabel ? `${m.label}/${m.shortLabel}` : m.label, note: m.note })) }));
  api.put("/risk", async (c) => { const b = RiskSettings.safeParse(await c.req.json().catch(() => null)); if (!b.success) return c.json(err("bad_request", `Check these fields: ${b.error.issues.map((i) => i.path.join(".")).join(", ")}.`), 400); const u = c.get("user").id, w = s.book.setRisk(u, b.data); return c.json({ risk: s.book.risk(u), waiting: s.book.waiting(u), loosened: w.waiting }); });
  api.get("/book", (c) => {
    const u = c.get("user").id, now = Date.now(), ok = s.allowed(c.get("user")), risk = s.book.risk(u);
    const open = s.book.open(u).map((p) => { const age = p.last_price_at ? now - Date.parse(p.last_price_at) : null, live = age !== null && age <= 180_000 && marketOpen(now) && s.canLive(u); return { ...p, plan: undefined, pending: isPending(p), last_price: ok ? p.last_price : null, price_state: isPending(p) ? "pending" : p.last_price === null || !ok ? "none" : !live ? "not_live" : age! <= 15_000 ? "live" : "delayed", gross_pnl: p.last_price === null || !ok || isPending(p) ? null : Math.round((p.side === "LONG" ? 1 : -1) * p.qty * (p.last_price - p.entry) * 100) / 100, risk_left: Math.round((p.side === "LONG" ? 1 : -1) * p.qty * (p.entry - p.stop) * 100) / 100 }; });
    const real = s.openPositions(u, "manual"), used = real.reduce((a, p) => a + p.qty * p.entry, 0);
    return c.json({ open, closed: s.book.closed(u, 100).map((p) => ({ ...p, plan: undefined })), broker: s.broker.view(u), exposure: { capital: risk.capital, used, limit: risk.capital === null ? null : (risk.capital * risk.max_exposure_pct) / 100, at_risk: open.filter((p) => p.kind === "manual").reduce((a, p) => a + Math.max(0, p.risk_left), 0), positions: real.length, max_positions: risk.max_open_positions, realized_today: s.book.realizedToday(u, "manual", istDate(now)), daily_loss_limit: risk.capital === null ? null : (risk.capital * risk.max_daily_loss_pct) / 100 } });
  });
  api.post("/book", async (c) => {
    const p = Add.safeParse(await c.req.json().catch(() => null)); if (!p.success) return c.json(err("bad_request", "Check the quantity and prices."), 400); const u = c.get("user").id, b = p.data; if (s.book.open(u).length >= 100) return c.json(err("limit", "You can keep 100 open positions."), 400);
    if (b.source === "manual") {
      if (!orderly(b.side, b.stop, b.entry, b.target)) return c.json(err("bad_levels", b.side === "LONG" ? "For a LONG, the stop must be below and the target above the entry." : "For a SHORT, the stop must be above and the target below the entry."), 400);
      const seg = segmentFor(MODE_RULES[b.mode], b.side); if (!seg) return c.json(err("bad_side", "Shares cannot be sold short for delivery."), 400); if (!s.ms.instruments().some((i) => i.symbol === b.symbol)) return c.json(err("unknown_symbol", "Breakout tracks NSE F&O stocks only."), 400);
      return c.json({ position: s.book.add({ user_id: u, kind: "manual", symbol: b.symbol, segment: seg, side: b.side, mode: b.mode, qty: b.qty, entry: b.entry, stop: b.stop, target: b.target, opportunity_id: null, plan: null, note: b.note ?? null }) }, 201);
    }
    const g = gate(c); if (g) return c.json(g, 403); const x = s.get(u, b.opportunity_id); if (!x) return c.json(err("not_found", "This opportunity was not found."), 404); const o = x.opportunity, d = s.decideFor(u, o, b.kind), q = b.qty ?? d.plan.qty, base = { user_id: u, symbol: o.symbol, segment: d.plan.segment, side: o.side, mode: o.mode, stop: o.levels.stop, target: o.levels.target, opportunity_id: o.id, note: b.note ?? null };
    if (!q) return c.json(err("no_size", "Enter a quantity, or set your capital in Risk settings."), 400); if (d.plan.lot && q % d.plan.lot) return c.json(err("bad_lot", `Futures trade in lots of ${d.plan.lot}.`), 400);
    if (b.kind === "manual") { if (!b.entry) return c.json(err("no_entry", "Enter the price your broker filled."), 400); if (!orderly(o.side, base.stop, b.entry, base.target)) return c.json(err("bad_levels", "That fill price is outside the plan's stop and target."), 400); return c.json({ position: s.book.add({ ...base, kind: "manual", qty: q, entry: b.entry, plan: JSON.stringify(d) }) }, 201); }
    if (d.verdict === "SKIP") return c.json(err("rejected", `Not added: ${d.headline}`), 409); const pr = d.gates.find((k) => k.id === "price")!, isNow = pr.state === "pass" && x.live;
    if (!isNow && (o.mode === "intraday" || o.mode === "btst" || o.entry === "stop")) return c.json(err("no_live_price", `A paper trade here needs a live price in the entry zone. ${pr.detail}`), 409);
    return c.json({ position: s.book.add({ ...base, kind: "paper", qty: q, entry: isNow ? x.live!.ltp : d.plan.reference_price, plan: isNow ? null : JSON.stringify({ pending: true }) }), note: isNow ? "Simulated fill at the live price." : "Waiting: it fills at the next session's price." }, 201);
  });
  api.patch("/book/:id", async (c) => { const b = z.object({ stop: px, target: px }).strict().safeParse(await c.req.json().catch(() => null)), u = c.get("user").id, p = s.book.get(u, c.req.param("id")); if (!p || p.closed_at) return c.json(err("not_found", "Position not found."), 404); if (!b.success || (p.side === "LONG" ? b.data.stop >= b.data.target : b.data.stop <= b.data.target)) return c.json(err("bad_levels", "The stop and target are the wrong way round."), 400); s.book.levels(u, p.id, b.data.stop, b.data.target); return c.json({ position: s.book.get(u, p.id) }); });
  api.post("/book/:id/close", async (c) => { const b = z.object({ exit: px }).strict().safeParse(await c.req.json().catch(() => null)), u = c.get("user").id, p = s.book.get(u, c.req.param("id")); if (!p || p.closed_at) return c.json(err("not_found", "Position not found."), 404); if (isPending(p)) { s.book.cancel(p, "Cancelled before filling"); return c.json({ position: s.book.get(u, p.id) }); }
    if (p.kind === "paper") { const l = s.livePrice(u, p.symbol); if (!l || Date.now() - l.at > 120_000 || !marketOpen()) return c.json(err("no_live_price", "A paper trade can only be closed at a live price."), 409); s.book.close(p, l.ltp, "closed by you"); } else { if (!b.success) return c.json(err("bad_request", "Enter the price your broker filled."), 400); s.book.close(p, b.data.exit, "closed by you"); } return c.json({ position: s.book.get(u, p.id) }); });
  api.delete("/book/:id", (c) => (s.book.remove(c.get("user").id, c.req.param("id")) ? c.json({ ok: true }) : c.json(err("not_found", "Position not found."), 404)));
  api.get("/broker", (c) => c.json(s.broker.view(c.get("user").id)));
  api.post("/broker/refresh", async (c) => { await s.broker.refresh(c.get("user").id); return c.json(s.broker.view(c.get("user").id)); });
  api.delete("/broker", (c) => c.json({ ok: s.broker.disconnect(c.get("user").id) }));
}
