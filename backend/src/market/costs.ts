// Round-trip charges for one trade, per segment. Rates and where they come from:
//   equity   — read from the Upstox charges calculator on 2026-12-11
//   futures  — STT 0.05 % sell from 2026-04-01 (Finance Act 2026); exchange
//              0.00183 %; stamp 0.002 % buy; brokerage taken as the flat cap,
//              so it can only be overstated.
// They are estimates for planning. The contract note is what was really paid.
import { addDays, isTradingDay, prevTradingDay } from "./calendar.ts";
import { round2, type Segment, type Side } from "./types.ts";

interface Rates { label: string; brokPct: number | null; brokCap: number; sttBuy: number; sttSell: number; stampBuy: number; exch: number; dp: number; verified: string }
export const RATES: Record<Segment, Rates> = {
  EQ_I: { label: "Equity intraday", brokPct: 0.06, brokCap: 30, sttBuy: 0, sttSell: 0.025, stampBuy: 0.003, exch: 0.00307, dp: 0, verified: "2026-12-11 (Upstox calculator)" },
  EQ_D: { label: "Equity delivery", brokPct: null, brokCap: 30, sttBuy: 0.1, sttSell: 0.1, stampBuy: 0.015, exch: 0.00307, dp: 23.6, verified: "2026-12-11 (Upstox calculator)" },
  FUT: { label: "Stock futures", brokPct: null, brokCap: 30, sttBuy: 0, sttSell: 0.05, stampBuy: 0.002, exch: 0.00183, dp: 0, verified: "2026-12-27 (published rates; not checked on a contract note)" },
};
export interface Costs { brokerage: number; stt: number; exchange: number; sebi: number; stamp: number; gst: number; dp: number; charges: number; segment: Segment; rates_verified: string }

/** Published charges only. Spread and slippage are a separate estimate: planCost(). */
export function roundTrip(segment: Segment, side: Side, qty: number, entry: number, exit: number): Costs {
  const r = RATES[segment];
  const buy = qty * (side === "LONG" ? entry : exit), sell = qty * (side === "LONG" ? exit : entry), both = buy + sell;
  const brok = (v: number) => (r.brokPct === null ? r.brokCap : Math.min(r.brokCap, (v * r.brokPct) / 100));
  const brokerage = brok(buy) + brok(sell), stt = (buy * r.sttBuy + sell * r.sttSell) / 100, exchange = (both * r.exch) / 100;
  const sebi = both * 0.000001, stamp = (buy * r.stampBuy) / 100, gst = 0.18 * (brokerage + exchange + sebi);
  const charges = brokerage + stt + exchange + sebi + stamp + gst + r.dp;
  const o = { brokerage, stt, exchange, sebi, stamp, gst, dp: r.dp, charges };
  return { ...(Object.fromEntries(Object.entries(o).map(([k, v]) => [k, round2(v)])) as typeof o), segment, rates_verified: r.verified };
}

// --- replayed trades: the charges in force on each day, and slippage by
// liquidity and order type. Sources: HISTORICAL_TRANSACTION_COST_MODEL.md.
// A plan made today uses planCost() below: today's charges and the same slippage model.
type Dated = [from: string, value: number][];
const on = (d: string, t: Dated) => { let v = t[0]![1]; for (const [f, x] of t) if (d >= f) v = x; return v; };
const HIST = { // % of value; gst is a fraction. The exchange fee includes the investor-protection contribution.
  exchCash: [["2020-01-01", 0.00325], ["2021-01-01", 0.00345], ["2023-04-01", 0.00335], ["2024-04-01", 0.00332], ["2024-10-01", 0.00307]] as Dated,
  exchFut: [["2020-01-01", 0.0019], ["2021-01-01", 0.002], ["2024-04-01", 0.00198], ["2024-10-01", 0.00183]] as Dated,
  sttFutSell: [["2020-01-01", 0.01], ["2023-04-01", 0.0125], ["2024-10-01", 0.02], ["2026-04-01", 0.05]] as Dated,
  sebi: [["2020-07-01", 0.00005], ["2021-04-01", 0.0001]] as Dated,
};
export type Exec = "open" | "trigger" | "target" | "close" | "btst_close";
export const EXEC_SLIP: Record<Exec, number> = { open: 1, trigger: 1.5, target: 0.5, close: 1, btst_close: 2 };
/** Base slippage, % a side, from the 20-day median turnover in rupees. */
export const slipTier = (turnover: number) => (turnover >= 500e7 ? 0.05 : turnover >= 100e7 ? 0.1 : turnover >= 25e7 ? 0.15 : 0.25);
export interface Fill { day: string; price: number; exec: Exec }
/** Rupees per share for one replayed trade. `rolls`: monthly expiries a futures position was carried across. Dates before July 2020 are not covered. */
export function tradeCost(segment: Segment, side: Side, entry: Fill, exit: Fill, turnover: number, notional: number, rolls = 0): number {
  const qty = notional / entry.price, r = RATES[segment], fut = segment === "FUT", slip = slipTier(turnover) / 100;
  const leg = (buy: boolean, price: number, d: string) => {
    const v = qty * price, brok = r.brokPct === null ? r.brokCap : Math.min(r.brokCap, (v * r.brokPct) / 100), fee = (v * (on(d, fut ? HIST.exchFut : HIST.exchCash) + on(d, HIST.sebi))) / 100;
    const stt = fut ? (buy ? 0 : on(d, HIST.sttFutSell)) : buy ? r.sttBuy : r.sttSell; return (brok + fee) * 1.18 + (v * (stt + (buy ? r.stampBuy : 0))) / 100;
  };
  let sum = leg(side === "LONG", entry.price, entry.day) + leg(side !== "LONG", exit.price, exit.day) + r.dp + qty * slip * (entry.price * EXEC_SLIP[entry.exec] + exit.price * EXEC_SLIP[exit.exec]);
  if (rolls) { const mid = (entry.price + exit.price) / 2; sum += rolls * (leg(true, mid, exit.day) + leg(false, mid, exit.day) + qty * slip * 2 * mid); }
  return sum / qty;
}

// --- a plan made today ---------------------------------------------------------------
/** Charges come from a published schedule. `execution` is an assumption: half as much and twice as much are shown beside it. */
export interface PlanCosts extends Costs { roll_charges: number; execution: number; execution_low: number; execution_high: number; slip_pct: number; entry_pct: number; exit_pct: number; rolls: number; total: number; assumption: string; confidence: string; missing: string[] }
/** NSE stock futures expire on the last Tuesday of the month, or the session before if that is a holiday. */
export function monthlyExpiry(day: string): string { const [y, m] = day.split("-").map(Number) as [number, number]; let d = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); while (new Date(`${d}T00:00:00Z`).getUTCDay() !== 2) d = addDays(d, -1); return isTradingDay(d) ? d : prevTradingDay(d); }
/** Monthly expiries a futures position is carried across, as counted in the replay: held at the close of the expiry day. */
export function rollsBetween(entry: string, exit: string): number { let n = 0; for (let d = `${entry.slice(0, 7)}-01`; d <= exit; d = `${addDays(d, 32).slice(0, 7)}-01`) { const e = monthlyExpiry(d); if (e >= entry && e < exit) n++; } return n; }
export function planCost(segment: Segment, side: Side, qty: number, entry: { price: number; exec: Exec }, exit: { price: number; exec: Exec }, turnover: number | null, rolls = 0): PlanCosts {
  const c = roundTrip(segment, side, qty, entry.price, exit.price), known = turnover !== null && Number.isFinite(turnover) && turnover > 0, slip = known ? slipTier(turnover) : 0.25, mid = (entry.price + exit.price) / 2;
  const roll_charges = rolls ? round2(rolls * roundTrip(segment, side, qty, mid, mid).charges) : 0, ex = (qty * slip * (entry.price * EXEC_SLIP[entry.exec] + exit.price * EXEC_SLIP[exit.exec] + rolls * 2 * mid)) / 100;
  return { ...c, roll_charges, execution: round2(ex), execution_low: round2(ex / 2), execution_high: round2(ex * 2), slip_pct: slip, entry_pct: slip * EXEC_SLIP[entry.exec], exit_pct: slip * EXEC_SLIP[exit.exec], rolls, total: round2(c.charges + roll_charges + ex),
    assumption: known ? `${slip}% a side, from 20-session median turnover of about ₹${Math.round(turnover / 1e7)} crore; ${EXEC_SLIP[entry.exec]} times that at entry, ${EXEC_SLIP[exit.exec]} times at exit` : "0.25% a side, the highest band, because turnover is not known", confidence: "Low. No bid/ask prices were measured; this is an assumption.", missing: known ? [] : ["Turnover is not known"] };
}
