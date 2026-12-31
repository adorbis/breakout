// Position management, kept apart from entry decisions. It judges a position
// against the plan the trader recorded and their own limits. HOLD, REDUCE and
// EXIT are internal codes only: people read LABEL, which states a fact and
// never tells them what to do. Without a usable price it says "not checked".
import { MODE_RULES } from "../modes.ts";
import { approx, round2 } from "../types.ts";
import { istDate, istMinutes, nextTradingDay } from "../calendar.ts";
import type { Position } from "../book.ts";
import type { Reading } from "./read.ts";
import { ageText, freshness } from "../feed.ts";

export type PosVerdict = "HOLD" | "REDUCE" | "EXIT";
export const LABEL: Record<string, string> = { stop: "STOP CROSSED", target: "TARGET REACHED", time: "PLANNED TIME PASSED", size: "OVER YOUR LIMIT", plan: "INSIDE YOUR PLAN", maybe_stopped: "STOP TOUCHED", action: "NOT CHECKED", no_price: "NOT CHECKED" };
export interface Review { id: string; symbol: string; side: string; kind: string; mode: string; verdict: PosVerdict | null; code: string; label: string; headline: string; reasons: string[]; price: number | null; basis: "live" | "eod" | "none"; as_of: string | null; r_now: number | null; risk_at_stop: number }
export interface ReviewInput { live: { ltp: number; at: number } | null; eod: { day: string; low: number; high: number; close: number } | null; open: boolean; now: number; actionSince: boolean; budget: number | null; overBudget: number; symbolRisk: number; averaged: boolean; reading: Reading | null; banned: boolean; event: string | null }
const inr = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;
export function sessionsHeld(opened: string, today: string): number { let n = 1, d = opened; while (d < today && n < 400) { d = nextTradingDay(d); if (d <= today) n++; } return n; }

export function reviewPosition(p: Position, x: ReviewInput): Review {
  const f = p.side === "LONG" ? 1 : -1, R = Math.abs(p.entry - p.stop), opened = istDate(Date.parse(p.opened_at)), today = istDate(x.now), m = MODE_RULES[p.mode];
  // A close from before the trade says nothing about the trade.
  const eod = x.eod && x.eod.day >= opened ? x.eod : null, px = x.live?.ltp ?? eod?.close ?? null, basis = x.live ? "live" as const : eod ? "eod" as const : "none" as const, as_of = x.live ? new Date(x.live.at).toISOString() : eod?.day ?? null, at = x.live ? (freshness(x.live, x.now) === "live" ? "now" : `${ageText(x.now - x.live.at)} ago`) : `at the ${eod?.day} close`;
  const reasons: string[] = [], out = (verdict: PosVerdict | null, code: string, headline: string): Review => ({ id: p.id, symbol: p.symbol, side: p.side, kind: p.kind, mode: p.mode, verdict, code, label: LABEL[code] ?? "NOT CHECKED", headline, reasons, price: px, basis, as_of, r_now: px === null || !R ? null : round2((f * (px - p.entry)) / R), risk_at_stop: round2(Math.max(0, f * p.qty * (p.entry - p.stop))) });
  if (x.actionSince) return out(null, "action", "A split, bonus or similar action changed this share. Record the position again before relying on any check.");
  if (x.event) reasons.push(x.event); if (x.banned && p.segment === "FUT") reasons.push("The stock is in the F&O ban. The exchange allows only trades that reduce a position."); if (x.averaged) reasons.push("You added to this position while it was losing.");
  if (x.reading?.cautions.length) reasons.push(x.reading.cautions[0]!);
  const old = x.live ? "" : x.open ? " Check the price at your broker first: this is not a live price." : "";
  if (px !== null && f * (px - p.stop) <= 0) return out("EXIT", "stop", `${p.symbol} was at ${approx(px)} ${at}, beyond the stop you recorded, ${approx(p.stop)}.${old}`);
  if (px !== null && f * (px - p.target) >= 0) return out("EXIT", "target", `${p.symbol} was at ${approx(px)} ${at}, at or past the target you recorded, ${approx(p.target)}.${old}`);
  const late = p.mode === "intraday" ? opened < today || istMinutes(x.now) >= 915 : p.mode === "btst" ? opened < today && (istMinutes(x.now) >= 915 || sessionsHeld(opened, today) > 2) : sessionsHeld(opened, today) > m.hold;
  if (late) return out("EXIT", "time", p.mode === "intraday" ? "An intraday position is past its 15:15 exit time." : p.mode === "btst" ? "A BTST/STBT position is past its next-session exit." : `Held longer than the ${m.hold} sessions planned for ${m.label.toLowerCase()} trades.`);
  if (x.budget !== null && x.symbolRisk > x.overBudget * x.budget) return out("REDUCE", "size", `Your ${p.symbol} position would lose ${inr(x.symbolRisk)} at its stop. Your limit for one trade is ${inr(x.budget)}.`);
  const against = x.reading?.lean && x.reading.lean !== p.side; if (px !== null && against && f * (px - p.entry) < 0) reasons.push(`General market reading, not about your trade: ${x.reading!.summary}`);
  if (eod && !x.live && eod.day > opened && f * ((f > 0 ? eod.low : eod.high) - p.stop) <= 0) return out(null, "maybe_stopped", `${p.symbol} traded through your stop ${approx(p.stop)} on ${eod.day}, then closed back inside. Check at your broker whether the stop filled.`);
  if (x.open && !x.live) return out(null, "no_price", `No live price, so this position was not checked. ${eod ? `At the ${eod.day} close it was inside your plan (${approx(eod.close)}).` : "It has no closing price since you entered."} Your recorded stop is ${approx(p.stop)}. Your broker shows the current price.`);
  if (px === null) return out(null, "no_price", `No closing price since you entered. Your stop is ${approx(p.stop)}.`);
  return out("HOLD", "plan", `Inside the plan ${at}: ${approx(px)}, stop ${approx(p.stop)}, target ${approx(p.target)}.`);
}
