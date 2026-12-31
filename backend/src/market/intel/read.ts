// The technical brain: six specialists read one stock's completed bars and say
// what they see, then their views are combined. Pure functions, no AI, no I/O.
// A reading describes; it never authorises a trade and is not a tested edge.
import { oiRead, type Context, type Stock } from "../analysis.ts";
import { adx, type Prep } from "../engines.ts";
import { structureOf } from "../levels.ts";
import { approx, dayOf, type Side } from "../types.ts";

export type Lean = Side | null;
export interface Finding { id: "structure" | "trend" | "volume" | "volatility" | "strength" | "regime" | "positioning"; label: string; state: string; lean: Lean; text: string; caution?: string }
export interface Reading { symbol: string; as_of: string; basis: "live" | "eod"; findings: Finding[]; for_long: number; for_short: number; lean: Lean; conflict: boolean; cautions: string[]; summary: string }
const N = 20, f2 = (n: number) => n.toFixed(1);

/** Swings, breaks, false breaks and rejections of the 20-bar range. */
export function structureView(p: Prep, usual?: (number | null)[]): Finding {
  const b = p.b, i = b.length - 1, x = b[i]!, base = { id: "structure" as const, label: "Market structure" };
  if (i < N + 6) return { ...base, state: "unknown", lean: null, text: "Not enough bars." };
  const hi = (k: number) => { let h = -Infinity; for (let j = k - N; j < k; j++) h = Math.max(h, b[j]!.high); return h; }, lo = (k: number) => { let l = Infinity; for (let j = k - N; j < k; j++) l = Math.min(l, b[j]!.low); return l; };
  const vr = (k: number) => { if (usual) { const z = usual[k]; return z ? p.vol[k]! / z : null; } let s = 0; for (let j = k - N; j < k; j++) s += p.vol[j]! / N; return s > 0 ? p.vol[k]! / s : null; };
  for (let k = i; k >= i - 5; k--) {
    const H = hi(k), L = lo(k), y = b[k - 1]!, up = b[k]!.close > H && y.close <= hi(k - 1), dn = b[k]!.close < L && y.close >= lo(k - 1); if (!up && !dn) continue;
    const lv = up ? H : L, word = up ? "high" : "low", v = vr(k), thin = v !== null && v < 1, back = up ? x.close < lv : x.close > lv, when = k === i ? "on the latest bar" : `${i - k} bar${i - k > 1 ? "s" : ""} ago`;
    if (back) return { ...base, state: up ? "false_breakout" : "false_breakdown", lean: up ? "SHORT" : "LONG", text: `Closed beyond the 20-bar ${word} (${approx(lv)}) ${when}, then closed back inside. The break failed.`, caution: `False ${up ? "breakout" : "breakdown"}: the move beyond ${approx(lv)} did not hold.` };
    return { ...base, state: up ? "breakout" : "breakdown", lean: up ? "LONG" : "SHORT", text: `Closed ${up ? "above" : "below"} the 20-bar ${word} (${approx(lv)}) ${when}${v === null ? "" : ` on ${f2(v)}× usual volume`}${k === i ? "." : " and is still beyond it."}`, ...(thin ? { caution: `The break came on thin volume (${f2(v!)}× usual).` } : {}) };
  }
  const H = hi(i), L = lo(i);
  if (x.high > H && x.close < H) return { ...base, state: "rejected_high", lean: null, text: `Traded above the 20-bar high (${approx(H)}) and closed back below it.`, caution: `Rejected at ${approx(H)}: buyers did not hold the break.` };
  if (x.low < L && x.close > L) return { ...base, state: "rejected_low", lean: null, text: `Traded below the 20-bar low (${approx(L)}) and closed back above it.`, caution: `Sellers did not hold the break of ${approx(L)}.` };
  const s = structureOf(p), up = s.swings.startsWith("Higher"), dn = s.swings.startsWith("Lower");
  return { ...base, state: up ? "rising" : dn ? "falling" : "range", lean: up ? "LONG" : dn ? "SHORT" : null, text: `${s.swings}. Inside its 20-bar range, ${approx(L)} to ${approx(H)}.` };
}
export function trendView(p: Prep, bar = "daily"): Finding {
  const i = p.b.length - 1, base = { id: "trend" as const, label: "Trend and momentum" }; if (i < 55) return { ...base, state: "unknown", lean: null, text: "Not enough bars." };
  const a = adx(p.b.slice(-250)).at(-1)!, e = p.e20[i]!, up = e > p.e50[i]! && e > p.e20[i - 5]!, dn = e < p.e50[i]! && e < p.e20[i - 5]!, r = p.rsi[i]!, far = (p.b[i]!.close - e) / p.atr[i]!;
  const strong = a >= 20, state = up ? (strong ? "up" : "weak_up") : dn ? (strong ? "down" : "weak_down") : "flat", stretched = far >= 3 || r >= 75 ? "above" : far <= -3 || r <= 25 ? "below" : null;
  return { ...base, state, lean: !strong ? null : up ? "LONG" : dn ? "SHORT" : null, text: `${up ? "Averages point up" : dn ? "Averages point down" : "No clear direction"}, ADX ${a.toFixed(0)} (${strong ? "a real trend" : "weak"}), RSI ${r.toFixed(0)}.`, ...(stretched ? { caution: `Stretched: ${f2(Math.abs(far))} typical ${bar} ranges ${far >= 0 ? "above" : "below"} its 20-bar average.` } : {}) };
}
/** usual: for 15-minute candles, the volume normal at that time of day. The first candle of a day is always busy, so earlier candles are no guide. */
export function volumeView(p: Prep, usual?: (number | null)[]): Finding {
  const b = p.b, i = b.length - 1, base = { id: "volume" as const, label: "Volume and participation" }; let av = 0; for (let k = i - N; k < i; k++) av += (p.vol[k] ?? 0) / N; if (i < N || !(av > 0)) return { ...base, state: "unknown", lean: null, text: "No volume data." };
  if (usual) { const z = usual[i]; if (!z) return { ...base, state: "unknown", lean: null, text: "Cannot be judged yet: it needs five earlier days at this time of day." }; av = z; }
  let u = 0, d = 0; for (let k = i - 9; k <= i; k++) (b[k]!.close >= b[k - 1]!.close ? (u += p.vol[k]!) : (d += p.vol[k]!)); const r = p.vol[i]! / av, bal = u / Math.max(1, d);
  return { ...base, state: r >= 1.5 ? "heavy" : r < 0.7 ? "thin" : "normal", lean: bal >= 1.5 ? "LONG" : bal <= 1 / 1.5 ? "SHORT" : null, text: `${f2(r)}× usual volume${usual ? " for this time of day" : ""}. Over 10 bars, ${bal >= 1.5 ? "most volume came on rising bars" : bal <= 1 / 1.5 ? "most volume came on falling bars" : "volume was balanced"}.` };
}
export function volatilityView(p: Prep): Finding {
  const b = p.b, i = b.length - 1, base = { id: "volatility" as const, label: "Volatility", lean: null }; if (i < 60) return { ...base, state: "unknown", text: "Not enough bars." };
  const x = b[i]!, c = b[i - 1]!.close, tr = Math.max(x.high - x.low, Math.abs(x.high - c), Math.abs(x.low - c)) / p.atr[i - 1]!, w: number[] = []; for (let k = Math.max(20, i - 249); k <= i; k++) w.push(p.atr[k]! / b[k]!.close); const now = w.at(-1)!, pc = Math.round((100 * w.filter((z) => z <= now).length) / w.length);
  return { ...base, state: tr >= 2 ? "expanding" : pc >= 85 ? "high" : pc <= 15 ? "quiet" : "normal", text: `Latest range ${f2(tr)}× typical. Volatility is higher than on ${pc}% of the past ${w.length} bars.`, ...(tr >= 2 ? { caution: `Sudden expansion: the latest range was ${f2(tr)}× typical.` } : {}) };
}
export function strengthView(s: Pick<Stock, "symbol" | "sector">, ctx: Context): Finding {
  const rs = ctx.rs.get(s.symbol) ?? null, sec = s.sector ? ctx.sector.get(s.sector) ?? null : null, base = { id: "strength" as const, label: "Relative and sector strength" }; if (rs === null) return { ...base, state: "unknown", lean: null, text: "Not ranked." };
  const lean: Lean = rs >= 70 ? "LONG" : rs <= 30 ? "SHORT" : null, gap = sec !== null && ((rs >= 70 && sec <= 30) || (rs <= 30 && sec >= 70));
  return { ...base, state: rs >= 70 ? "strong" : rs <= 30 ? "weak" : "average", lean, text: `Stronger than ${rs}% of F&O stocks${sec === null ? "" : `; its sector ranks ${sec} of 100`}.`, ...(gap ? { caution: rs >= 70 ? "The stock is strong but its sector is weak, so it has no help from its group." : "The stock is weak but its sector is strong." } : {}) };
}
export function regimeView(ctx: Context): Finding { const r = ctx.reading.regime; return { id: "regime", label: "Market regime", state: r.id, lean: r.id === "trend_up" ? "LONG" : r.id === "trend_down" ? "SHORT" : null, text: `${r.label}.`, ...(r.id === "volatile" ? { caution: "The whole market is unusually volatile." } : {}) }; }

export function combine(symbol: string, as_of: string, basis: "live" | "eod", findings: Finding[]): Reading {
  const L = findings.filter((f) => f.lean === "LONG").length, S = findings.filter((f) => f.lean === "SHORT").length, conflict = Math.min(L, S) >= 2, lean: Lean = conflict ? null : L - S >= 2 ? "LONG" : S - L >= 2 ? "SHORT" : null, cautions = findings.flatMap((f) => (f.caution ? [f.caution] : []));
  return { symbol, as_of, basis, findings, for_long: L, for_short: S, lean, conflict, cautions, summary: conflict ? `Mixed: ${L} readings point up and ${S} point down.` : lean ? `${lean === "LONG" ? L : S} of ${findings.length} readings point ${lean === "LONG" ? "up" : "down"}, ${lean === "LONG" ? S : L} the other way.` : "No clear direction." };
}
export function readStock(s: Stock, ctx: Context, live?: { prep: Prep; as_of: string; usual: (number | null)[] }): Reading {
  const p = live?.prep ?? s.prep, oi = oiRead(s), f = [structureView(p, live?.usual), trendView(p, live ? "15-minute" : "daily"), volumeView(p, live?.usual), volatilityView(p), strengthView(s, ctx), regimeView(ctx)];
  if (oi) f.push({ id: "positioning", label: "Futures positioning", state: oi.label, lean: oi.side, text: `${oi.label}: ${oi.detail}.` }); return combine(s.symbol, live?.as_of ?? dayOf(p.b.at(-1)!.time), live ? "live" : "eod", f);
}
/** A 15-minute reading must hold for two finished candles before it gives a direction. One candle is noise. */
export function settle(now: Reading, before: Reading): Reading { return now.lean === null || now.lean === before.lean ? now : { ...now, lean: null, summary: `Not settled: the latest candle points ${now.lean === "LONG" ? "up" : "down"}, the one before did not.` }; }
