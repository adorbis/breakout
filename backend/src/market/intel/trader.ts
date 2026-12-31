// The psychological brain. It reads two things only: what the trader DID
// (their own recorded trades) and what they SAY (words in a message). It names
// a behaviour with its evidence; it does not diagnose a person. Rules, no AI.
import { istDate } from "../calendar.ts";
import type { Position } from "../book.ts";
import type { RiskSettings } from "../decide.ts";

/** How far back "a pattern" looks. The protective limits themselves are the trader's own settings (RiskSettings). They can only stop or delay a new trade, never allow one. */
export const PATTERN_DAYS = 30;
export { CUES, CUE_LABEL, HOT, readCues, type Cue } from "./cues.ts";
import { CUE_LABEL, type Cue } from "./cues.ts";

export type BehaviourId = "revenge" | "size_after_loss" | "overtrading" | "averaging_down" | "chasing" | "stop_ignored" | "early_exit" | "size_after_wins" | "over_budget";
export interface Behaviour { id: BehaviourId; key: string; label: string; text: string; severity: 1 | 2 | 3; at: string }
const inr = (n: number) => `₹${Math.round(Math.abs(n)).toLocaleString("en-IN")}`, F = (p: Position) => (p.side === "LONG" ? 1 : -1), value = (p: Position) => p.qty * p.entry, ms = (s: string) => Date.parse(s), day = (s: string) => istDate(ms(s));
const real = (p: Position) => p.kind === "manual"; // paper trades say nothing about pressure with real money

/** Behaviour visible in the trader's own records. Times are when a trade was recorded, which may be later than the fill. */
export function behaviours(open: Position[], closed: Position[], risk: RiskSettings, now: number): Behaviour[] {
  const done = closed.filter((p) => real(p) && p.exit_price !== null).sort((a, b) => ms(a.closed_at!) - ms(b.closed_at!)), live = open.filter(real), all = [...live, ...done].sort((a, b) => ms(a.opened_at) - ms(b.opened_at)), today = istDate(now), out: Behaviour[] = [];
  const add = (id: BehaviourId, key: string, label: string, severity: 1 | 2 | 3, at: string, text: string) => out.push({ id, key: `${id}:${key}`, label, severity, at, text });
  for (const p of all.filter((x) => day(x.opened_at) === today)) {
    const t = ms(p.opened_at), before = done.filter((x) => ms(x.closed_at!) <= t && x.id !== p.id), last = before.at(-1);
    if (last && last.net_pnl! < 0 && t - ms(last.closed_at!) <= risk.cooloff_min * 60_000) add("revenge", p.id, "Quick re-entry after a loss", 3, p.opened_at, `${p.symbol} was recorded ${Math.max(0, Math.round((t - ms(last.closed_at!)) / 60_000))} minutes after losing ${inr(last.net_pnl!)} on ${last.symbol}.`);
    if (last && last.net_pnl! < 0 && last.segment === p.segment && value(p) > risk.size_jump * value(last)) add("size_after_loss", p.id, "Bigger trade after a loss", 3, p.opened_at, `${p.symbol} is ${inr(value(p))}, ${(value(p) / value(last)).toFixed(1)}× the losing ${last.symbol} trade before it.`);
    const three = before.slice(-3), avg = three.reduce((a, x) => a + value(x) / 3, 0); if (three.length === 3 && three.every((x) => x.net_pnl! > 0 && x.segment === p.segment) && value(p) > risk.size_jump * avg) add("size_after_wins", p.id, "Bigger trade after a winning run", 2, p.opened_at, `${p.symbol} is ${(value(p) / avg).toFixed(1)}× the average of your last three winning trades.`);
    const plan = p.plan ? (JSON.parse(p.plan) as { plan?: { entry_low: number; entry_high: number } }).plan : undefined; if (plan && (p.side === "LONG" ? p.entry > plan.entry_high : p.entry < plan.entry_low)) add("chasing", p.id, "Entry past the planned zone", 2, p.opened_at, `${p.symbol} was entered at ${p.entry}, outside the plan's ${plan.entry_low}–${plan.entry_high}.`);
  }
  const n = all.filter((x) => day(x.opened_at) === today).length; if (n >= risk.trades_per_day) add("overtrading", today, "Many trades today", 2, new Date(now).toISOString(), `${n} trades recorded today. Each one pays charges and slippage.`);
  for (const [i, p] of live.entries()) { const first = live.filter((x, j) => j !== i && x.symbol === p.symbol && x.side === p.side && ms(x.opened_at) < ms(p.opened_at)).sort((a, b) => ms(a.opened_at) - ms(b.opened_at))[0]; if (first && F(p) * (p.entry - first.entry) < 0) add("averaging_down", p.id, "Averaging down", 3, p.opened_at, `${p.symbol}: added ${p.qty} at ${p.entry} after the first entry at ${first.entry} went against you.`); }
  if (risk.capital !== null) { const budget = (risk.capital * risk.risk_per_trade_pct) / 100, by = new Map<string, number>(); for (const p of live) by.set(p.symbol, (by.get(p.symbol) ?? 0) + Math.max(0, F(p) * p.qty * (p.entry - p.stop))); for (const [s, r] of by) if (r > risk.over_budget * budget) add("over_budget", `${s}:${Math.round(r)}`, "More at risk than your limit", 3, live.find((p) => p.symbol === s)!.opened_at, `${s} would lose ${inr(r)} at its stop. Your limit for one trade is ${inr(budget)}.`); }
  const recent = done.filter((p) => now - ms(p.closed_at!) <= PATTERN_DAYS * 86_400_000).slice(-20), R = (p: Position) => Math.abs(p.entry - p.stop);
  for (const p of recent.filter((x) => F(x) * (x.exit_price! - x.stop) < -0.25 * R(x) && F(x) * (x.entry - x.stop) > 0)) if (day(p.closed_at!) === today) add("stop_ignored", p.id, "Loss larger than planned", 2, p.closed_at!, `${p.symbol} was closed at ${p.exit_price}, well past its stop at ${p.stop}. A price gap can also cause this.`);
  const early = recent.filter((p) => p.exit_reason === "closed by you" && F(p) * (p.exit_price! - p.entry) < 0 && F(p) * (p.exit_price! - p.stop) > 0.4 * R(p)); if (early.length >= 3) add("early_exit", `${today}:${early.length}`, "Leaving before the stop", 1, early.at(-1)!.closed_at!, `${early.length} of your last ${recent.length} trades were closed at a loss well before the stop.`);
  return out.sort((a, b) => b.severity - a.severity);
}
export interface Profile { trades: number; wins: number; net_pnl: number; losses_in_row_today: number; trades_today: number; last_loss_at: string | null }
export function profile(open: Position[], closed: Position[], now: number): Profile {
  const done = closed.filter((p) => real(p) && p.exit_price !== null).sort((a, b) => ms(b.closed_at!) - ms(a.closed_at!)), today = istDate(now), td = done.filter((p) => day(p.closed_at!) === today); let run = 0; for (const p of td) { if (p.net_pnl! < 0) run++; else break; }
  return { trades: done.length, wins: done.filter((p) => p.net_pnl! > 0).length, net_pnl: Math.round(done.reduce((a, p) => a + p.net_pnl!, 0)), losses_in_row_today: run, trades_today: [...open.filter(real), ...done].filter((p) => day(p.opened_at) === today).length, last_loss_at: td.find((p) => p.net_pnl! < 0)?.closed_at ?? null };
}
export interface Guard { state: "ok" | "pause" | "stop"; headline: string; reasons: string[]; until: string | null; unchecked: string | null }
/** Capital protection. It joins money and behaviour into one answer: may this person open a NEW trade now? */
export function guardFor(x: { risk: RiskSettings; realizedToday: number; openLoss: number; profile: Profile; behaviours: Behaviour[]; hotCueAt: number | null; hotCue: Cue | null; saidLoss?: number | null; distress?: boolean; now: number }): Guard {
  const stop: string[] = [], pause: string[] = [], cool = x.risk.cooloff_min * 60_000; let until = 0; const cap = x.risk.capital, limit = cap === null ? null : (cap * x.risk.max_daily_loss_pct) / 100, down = x.realizedToday + Math.min(0, x.openLoss);
  if (x.distress) stop.push("You told Breakout things are very hard right now. Trading can wait; you matter more.");
  if (limit !== null && x.saidLoss && x.saidLoss >= limit && down > -limit) stop.push(`You said you lost about ${inr(x.saidLoss)} today. Your daily limit is ${inr(limit)}. Record those trades so the count is exact.`);
  if (limit !== null && down <= -limit) stop.push(`Today's loss is ${inr(down)}${x.openLoss < 0 ? `, including ${inr(x.openLoss)} on open positions` : ""}. Your daily limit is ${inr(limit)}.`);
  if (x.profile.losses_in_row_today >= x.risk.losses_in_row) stop.push(`You have closed ${x.profile.losses_in_row_today} losing trades in a row today.`);
  if (x.profile.trades_today >= x.risk.trades_per_day) stop.push(`You have recorded ${x.profile.trades_today} trades today. Your protective limit is ${x.risk.trades_per_day}.`);
  if (x.profile.last_loss_at) { const e = Date.parse(x.profile.last_loss_at) + cool; if (e > x.now) { pause.push("You closed a losing trade a short while ago."); until = Math.max(until, e); } }
  if (x.hotCueAt !== null && x.hotCue !== "distress" && x.hotCueAt + cool > x.now) { pause.push(`A message you sent in the last ${x.risk.cooloff_min} minutes suggests this: ${CUE_LABEL[x.hotCue!].toLowerCase()}.`); until = Math.max(until, x.hotCueAt + cool); }
  const hhmm = (t: number) => new Date(t + 19_800_000).toISOString().slice(11, 16), unchecked = cap === null ? "Your capital is not set, so position size and the daily loss limit cannot be checked." : null;
  return stop.length ? { state: "stop", headline: x.distress ? "Paused for the rest of today." : "A limit in your settings has been reached for today.", reasons: [...stop, ...pause], until: null, unchecked } : pause.length ? { state: "pause", headline: `Your pause runs until ${hhmm(until)} IST.`, reasons: pause, until: new Date(until).toISOString(), unchecked } : { state: "ok", headline: unchecked ? "Limits not checked yet." : "Inside your limits.", reasons: [], until: null, unchecked };
}
