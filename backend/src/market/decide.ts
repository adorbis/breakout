// The decision. Deterministic: same inputs, same verdict. No AI is called here
// and no AI output is an input. The verdict is one of
//   SKIP   — a rule rejects it            WAIT — something needed is missing
//   SHADOW — every live check passes, but the rule has no proven edge after
//            costs, so it is tracked and not recommended
//   TAKE   — every live check passes AND the evidence rule is met
import { LIVE_MS, RECENT_MS, ageText, freshness, type LivePrice } from "./feed.ts";
export type { LivePrice };
import { z } from "zod";
import { istDate, istMinutes, marketOpen, nextTradingDay } from "./calendar.ts";
import { planCost, rollsBetween, type Exec, type PlanCosts } from "./costs.ts";
import { MODE_RULES, segmentFor, sideName } from "./modes.ts";
import { MODES, approx, round2, type Gate, type Segment, type Side, type Verdict, type Mode } from "./types.ts";
import type { Edge, Opportunity } from "./analysis.ts";
import type { Guard } from "./intel/trader.ts";

export const RiskSettings = z.object({
  capital: z.number().positive().max(1e10).nullable(),
  risk_per_trade_pct: z.number().min(0.05).max(5),
  max_daily_loss_pct: z.number().min(0.1).max(20),
  max_open_positions: z.number().int().min(1).max(50),
  max_exposure_pct: z.number().min(1).max(500),
  max_sector_positions: z.number().int().min(1).max(20),
  modes: z.array(z.enum(MODES)).max(5),
  sides: z.array(z.enum(["LONG", "SHORT"])).max(2),
  opportunity_alerts: z.boolean(),
  // Protective limits. The starting values were chosen by hand and are not proven for anyone.
  cooloff_min: z.number().int().min(5).max(240),
  losses_in_row: z.number().int().min(1).max(10),
  trades_per_day: z.number().int().min(1).max(50),
  size_jump: z.number().min(1.1).max(5),
  over_budget: z.number().min(1).max(3),
}).strict();
export type RiskSettings = z.infer<typeof RiskSettings>;
/** Capital is never assumed: until the trader enters it, nothing can be sized. */
export const DEFAULT_RISK: RiskSettings = { capital: null, risk_per_trade_pct: 0.5, max_daily_loss_pct: 2, max_open_positions: 5, max_exposure_pct: 100, max_sector_positions: 2, modes: [...MODES], sides: ["LONG", "SHORT"], opportunity_alerts: true, cooloff_min: 30, losses_in_row: 3, trades_per_day: 6, size_jump: 1.5, over_budget: 1.25 };
/** Limits where a smaller number is safer. cooloff_min is the one where a larger number is. */
const TIGHTER_LOW = ["risk_per_trade_pct", "max_daily_loss_pct", "max_open_positions", "max_exposure_pct", "max_sector_positions", "losses_in_row", "trades_per_day", "size_jump", "over_budget"] as const;
/** The safer of two settings, field by field, and which fields the new one would loosen. */
export function tighter(now: RiskSettings, want: RiskSettings): { risk: RiskSettings; loosened: string[] } { const risk = { ...want }, loosened: string[] = []; for (const k of TIGHTER_LOW) if (want[k] > now[k]) { risk[k] = now[k]; loosened.push(k); } if (want.cooloff_min < now.cooloff_min) { risk.cooloff_min = now.cooloff_min; loosened.push("cooloff_min"); } if (now.capital !== null && (want.capital === null || want.capital > now.capital)) { risk.capital = now.capital; loosened.push("capital"); } return { risk, loosened }; }

export interface OpenPosition { symbol: string; side: Side; qty: number; entry: number; sector: string | null; mode: string }
export interface DecisionInput { risk: RiskSettings; positions: OpenPosition[]; realizedToday: number; live: LivePrice | null; liveReason: string; dailyFresh: boolean; dailyNote: string; events: { kind: string; title: string; event_date: string }[]; edge: Edge | null; now: number; takeLocked?: boolean; /** The trader's own state. It can stop or delay a trade, never allow one. */ guard?: Guard; /** The ban list for the first day this trade could be entered. banned null = that list is not stored. */ ban?: { day: string; banned: boolean | null }; trading?: { turnover: number | null; gap95: number | null } }
export interface Plan { instrument: string; exchange: "NSE" | "NFO"; symbol: string; direction: Side; mode: string; mode_label: string; segment: Segment; product: string; entry_low: number; entry_high: number; entry_type: string; valid_until: string; stop: number; invalidation: string; target: number; qty: number | null; lots: number | null; lot: number | null; holding: string; reference_price: number; risk_amount: number | null; notional: number | null; gross_rr: number; net_rr: number; net_rr_low: number; net_rr_high: number; costs: PlanCosts | null; cost_basis: PlanCosts; cost_qty: number; cost_per_share: number; gap95_pct: number | null; price_basis: "live" | "delayed" | "eod"; data_as_of: string; label: string; incomplete: string[]; net_profit_at_target: number | null; net_loss_at_stop: number | null; liquidity: string; note: string | null }
export interface Decision { verdict: Verdict; headline: string; gates: Gate[]; plan: Plan }

export const PLAN_LABEL = "RESEARCH ONLY — NOT A TRADE RECOMMENDATION";
/** An intraday entry needs a trade within 15 seconds. Slower trades accept one up to two minutes old, and say how old. */
export const maxAge = (m: Mode) => (m === "intraday" ? LIVE_MS : RECENT_MS);
export function validUntil(o: Opportunity): string {
  if (o.mode === "intraday") { // 30 minutes after the signal candle closes, never past 14:45
    const day = o.as_of.slice(0, 10), t = Math.min(Date.parse(`${o.as_of}:00+05:30`) + 45 * 60_000, Date.parse(`${day}T14:45:00+05:30`)); return `${new Date(t + 19_800_000).toISOString().slice(0, 19)}+05:30`;
  }
  if (o.mode === "btst") return `${o.as_of}T15:25:00+05:30`;
  let d = nextTradingDay(o.as_of); if (o.entry === "stop") { d = nextTradingDay(d); d = nextTradingDay(d); } return `${d}T15:15:00+05:30`;
}
const inr = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;

export function decide(o: Opportunity, x: DecisionInput): Decision {
  const m = MODE_RULES[o.mode], seg = segmentFor(m, o.side)!, L = o.levels, f = o.side === "LONG" ? 1 : -1, gates: Gate[] = [], add = (id: string, label: string, state: Gate["state"], detail: string) => gates.push({ id, label, state, detail });
  const live = x.live && x.now - x.live.at <= maxAge(o.mode) && marketOpen(x.now) ? x.live : null, px = live?.ltp ?? null, age = live && freshness(live, x.now) !== "live" ? ` (traded ${ageText(x.now - live.at)} ago)` : "", until = validUntil(o);
  const inZone = px !== null && px >= L.zone_low && px <= L.zone_high, ref = inZone ? px : L.trigger, perRisk = f * (ref - L.stop);

  // Costs: today's published charges, plus an assumed spread and slippage by liquidity and order type (HISTORICAL_TRANSACTION_COST_MODEL.md).
  const inX: Exec = o.mode === "btst" ? "btst_close" : o.entry === "stop" ? "trigger" : "open"; let rolls = 0;
  if (seg === "FUT") { const a = o.mode === "btst" ? o.as_of.slice(0, 10) : nextTradingDay(o.as_of.slice(0, 10)); let z = a; for (let k = 0; k < (o.mode === "btst" ? 1 : m.hold - 1); k++) z = nextTradingDay(z); rolls = rollsBetween(a, z); }
  const cost = (q: number, exit: number, exec: Exec) => planCost(seg, o.side, q, { price: ref, exec: inX }, { price: exit, exec }, x.trading?.turnover ?? null, rolls);

  // Position size from the trader's own capital, then every cap in turn.
  const cap = x.risk.capital, lot = seg === "FUT" ? o.lot : 1, budget = cap === null ? null : (cap * x.risk.risk_per_trade_pct) / 100;
  const used = x.positions.reduce((a, p) => a + p.qty * p.entry, 0), room = cap === null ? 0 : Math.max(0, (cap * x.risk.max_exposure_pct) / 100 - used); let qty: number | null = null, limit = "risk budget";
  if (budget !== null && lot && perRisk > 0) {
    const caps: [number, string][] = [[budget / perRisk, "risk budget"], [room / ref, "exposure limit"], [o.avg_volume * 0.01, "1% of average volume"]];
    const [q, w] = caps.reduce((a, b) => (b[0] < a[0] ? b : a)); qty = Math.floor(q / lot) * lot; limit = w;
    // The loss at the stop includes charges and slippage, so step down until it fits the budget.
    while (qty > 0 && qty * perRisk + cost(qty, L.stop, "trigger").total > budget) { qty -= Math.max(lot, Math.floor((qty * 0.02) / lot) * lot); limit = "risk budget"; }
  }
  const n = qty && qty > 0 ? qty : null, cq = n ?? Math.max(lot ?? 1, Math.floor(200_000 / ref / (lot || 1)) * (lot || 1)), win = cost(cq, L.target, "target"), loss = cost(cq, L.stop, "trigger");
  const gw = f * (L.target - ref), gross = perRisk > 0 ? gw / perRisk : 0, rr = (k: number) => (perRisk > 0 ? (gw - (win.total + (k - 1) * win.execution) / cq) / (perRisk + (loss.total + (k - 1) * loss.execution) / cq) : 0), net = rr(1), gap = x.trading?.gap95 ?? null;

  if (x.guard) add("trader", "Your state today", x.guard.state === "stop" ? "fail" : x.guard.state === "pause" ? "wait" : "pass", x.guard.state === "ok" ? "No limit reached and no warning sign in your recorded trades." : `${x.guard.headline} ${x.guard.reasons.join(" ")}`);
  add("mode", "Your settings", !x.risk.modes.includes(o.mode) || !x.risk.sides.includes(o.side) ? "fail" : "pass", !x.risk.modes.includes(o.mode) ? `${m.label} is switched off in your risk settings.` : !x.risk.sides.includes(o.side) ? `${o.side} trades are switched off in your risk settings.` : `${sideName(m, o.side)} ${o.side} is allowed.`);
  add("data", "Analysis data", x.dailyFresh ? "pass" : "fail", x.dailyNote);
  const late = x.now > Date.parse(until), mins = istMinutes(x.now), today = istDate(x.now), first = o.mode === "intraday" || o.mode === "btst" ? o.as_of.slice(0, 10) : nextTradingDay(o.as_of);
  add("window", "Entry window", late ? "fail" : !marketOpen(x.now) || today < first ? "wait" : mins < 570 && o.mode !== "btst" ? "wait" : "pass", late ? "The entry window has closed." : !marketOpen(x.now) ? `The market is closed. Valid until ${until.slice(0, 16).replace("T", " ")} IST.` : mins < 570 && o.mode !== "btst" ? "First 15 minutes: prices are still settling." : `Open until ${until.slice(0, 16).replace("T", " ")} IST.`);
  if (px === null) add("price", "Live price", "wait", x.live && marketOpen(x.now) ? x.live.at > 0 ? `The last trade seen was ${ageText(x.now - x.live.at)} ago. That is too old to confirm ${o.mode === "intraday" ? "an intraday entry" : "an entry"}.` : "A price arrived, but not when it traded, so it cannot be confirmed yet." : x.liveReason);
  else if (f * (px - L.stop) <= 0) add("price", "Live price", "fail", `${px}${age} is already beyond the stop, about ${approx(L.stop)}. The idea is invalid.`);
  else if (inZone) add("price", "Live price", "pass", `${px}${age} is inside the entry zone.`);
  else if ((o.side === "LONG" ? px > L.zone_high : px < L.zone_low)) add("price", "Live price", "fail", `${px}${age} has moved past the entry zone. Do not chase.`);
  else add("price", "Live price", "wait", `${px}${age} has not reached the entry zone, about ${approx(L.zone_low)}–${approx(L.zone_high)}.`);
  add("regime", "Market regime", o.opposed ? "wait" : "pass", o.opposed ? "This trade goes against the current market trend." : "Not against the current market trend.");
  add("liquidity", "Liquidity", o.turnover >= 25e7 ? "pass" : "fail", `Average daily turnover ₹${(o.turnover / 1e7).toFixed(0)} crore (minimum 25).`);
  if (seg === "FUT" && x.ban) add("ban", "F&O ban", x.ban.banned === null ? "wait" : x.ban.banned ? "fail" : "pass", x.ban.banned === null ? `NSE's ban list for ${x.ban.day} is not loaded yet, so a futures trade cannot be cleared.` : x.ban.banned ? `In the F&O ban list for ${x.ban.day}. No new futures positions.` : `Not in the ban list for ${x.ban.day}.`);
  else if (seg === "FUT") add("ban", "F&O ban", o.banned_for && o.banned_for >= today ? "fail" : "pass", o.banned_for && o.banned_for >= today ? `In the F&O ban list for ${o.banned_for}. No new futures positions.` : "Not in the latest ban list.");
  const ev = x.events[0]; add("events", "Company events", ev ? "wait" : "pass", ev ? `${ev.kind === "corporate_action" ? "Corporate action" : "Board meeting"} on ${ev.event_date}: ${ev.title}.` : "No listed event inside the holding period. NSE's feeds cover only recent notices.");
  add("netrr", "Reward after costs", net >= m.minNetRR ? "pass" : "fail", `About ${net.toFixed(2)} after estimated costs (${gross.toFixed(2)} before); ${m.label} needs ${m.minNetRR}.`);
  add("size", "Position size", cap === null ? "wait" : !lot ? "fail" : n ? "pass" : "fail", cap === null ? "Enter your capital in Risk settings to size trades." : !lot ? "No futures lot size is known." : n ? `${n} shares${seg === "FUT" ? ` (${n / lot} lot${n / lot > 1 ? "s" : ""})` : ""}, set by your ${limit}.` : `${seg === "FUT" ? `One lot (${lot})` : "One share"} is more than your ${limit} allows${budget !== null ? ` (${inr(budget)} at risk per trade)` : ""}.`);
  const same = x.positions.find((p) => p.symbol === o.symbol), sec = o.sector ? x.positions.filter((p) => p.sector === o.sector).length : 0;
  add("duplicate", "Existing position", same ? "fail" : "pass", same ? `You already hold ${o.symbol} (${same.side}, ${same.mode}).` : "No open position in this stock.");
  add("count", "Open positions", x.positions.length >= x.risk.max_open_positions ? "fail" : sec >= x.risk.max_sector_positions ? "fail" : "pass", x.positions.length >= x.risk.max_open_positions ? `You have ${x.positions.length} open; your limit is ${x.risk.max_open_positions}.` : sec >= x.risk.max_sector_positions ? `You have ${sec} open in ${o.sector}; your limit is ${x.risk.max_sector_positions}.` : `${x.positions.length} of ${x.risk.max_open_positions} used.`);
  const ll = cap === null ? null : (cap * x.risk.max_daily_loss_pct) / 100; add("dayloss", "Daily loss limit", ll === null ? "wait" : x.realizedToday <= -ll ? "fail" : "pass", ll === null ? "Not checked: enter your capital in Risk settings." : x.realizedToday <= -ll ? `Today's recorded loss ${inr(-x.realizedToday)} has reached your limit ${inr(ll)}. Stop for today.` : `Limit ${inr(ll)}; recorded today ${inr(x.realizedToday)}.`);
  const fail = gates.find((g) => g.state === "fail"), wait = gates.find((g) => g.state === "wait" || g.state === "unknown"), proven = x.edge?.proven === true;
  add("evidence", "Proven edge", proven ? "pass" : "unknown", x.edge ? x.edge.why : o.mode === "intraday" ? "Breakout has no recorded intraday results yet, so this rule is unproven." : "This rule has not been tested on enough history.");
  const verdict: Verdict = fail ? "SKIP" : wait ? "WAIT" : proven && !x.takeLocked ? "TAKE" : "SHADOW";
  const headline = fail ? fail.detail : wait ? wait.detail : proven ? (x.takeLocked ? "Every live check and the evidence rule pass, but TAKE is locked by the operator. Tracked, not recommended." : "Every live check and the evidence rule pass.") : `Every live check passes, but the rule has no proven edge. ${gates.at(-1)!.detail}`;
  const T = n ?? 0;
  return { verdict, headline, gates, plan: { instrument: seg === "FUT" ? `${o.symbol} futures` : o.symbol, exchange: seg === "FUT" ? "NFO" : "NSE", symbol: o.symbol, direction: o.side, mode: o.mode, mode_label: sideName(m, o.side), segment: seg, product: seg === "EQ_I" ? "Intraday (MIS)" : seg === "EQ_D" ? "Delivery (CNC)" : "Futures (NRML)", entry_low: L.zone_low, entry_high: L.zone_high, entry_type: o.entry === "stop" ? `Only if price trades through about ${approx(L.trigger)}` : "Inside the zone", valid_until: until, stop: L.stop, invalidation: `${o.side === "LONG" ? "Below" : "Above"} about ${approx(L.stop)}`, target: L.target, qty: n, lots: n && seg === "FUT" && lot ? n / lot : null, lot: seg === "FUT" ? o.lot : null, holding: o.mode === "intraday" ? "Today, exit by 15:15 IST" : m.hold === 1 ? "Until the next session" : `Up to ${m.hold} sessions`, reference_price: ref, risk_amount: n ? round2(T * perRisk + loss.total) : null, notional: n ? round2(T * ref) : null, gross_rr: round2(gross), net_rr: round2(net), net_rr_low: round2(rr(2)), net_rr_high: round2(rr(0.5)), costs: n ? win : null, cost_basis: win, cost_qty: cq, cost_per_share: round2(win.total / cq), gap95_pct: gap, price_basis: !inZone ? "eod" : age ? "delayed" : "live", data_as_of: inZone ? new Date(live!.at).toISOString() : o.as_of, label: PLAN_LABEL, incomplete: [...win.missing, ...(gap === null ? ["Overnight gap history is not known"] : []), ...(seg === "FUT" ? ["The futures price differs from the share price used here"] : [])], net_profit_at_target: n ? round2(T * gw - win.total) : null, net_loss_at_stop: n ? round2(-(T * perRisk + loss.total)) : null, liquidity: `Average volume ${o.avg_volume.toLocaleString("en-IN")} shares a day`, note: seg === "FUT" ? "Levels are cash-market prices. The futures contract trades at a small difference, so adjust your order and stop by that gap." : null } };
}
