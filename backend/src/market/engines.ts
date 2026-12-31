// Breakout's own analytical engines. Pure functions over bars: no I/O, no AI.
// SHORT readings reuse the LONG code on mirrored prices, so both directions
// are judged by exactly the same rules.
import { swingPoints } from "../structure.ts";
import type { Bar, SetupId } from "./types.ts";

export const mirror = (b: Bar[]): Bar[] => b.map((x) => ({ ...x, open: -x.open, high: -x.low, low: -x.high, close: -x.close }));
export const sma = (x: number[], n: number, end = x.length) => { if (end < n) return null; let s = 0; for (let i = end - n; i < end; i++) s += x[i]!; return s / n; };
export function ema(x: number[], n: number): number[] { const k = 2 / (n + 1), out: number[] = []; x.forEach((v, i) => out.push(i ? v * k + out[i - 1]! * (1 - k) : v)); return out; }
/** Wilder's ATR; out[i] uses bars up to and including i. */
export function atr(b: Bar[], n = 14): number[] {
  const out: number[] = [];
  b.forEach((x, i) => { const p = i ? b[i - 1]!.close : x.open; const tr = Math.max(x.high - x.low, Math.abs(x.high - p), Math.abs(x.low - p)); out.push(i ? out[i - 1]! + (tr - out[i - 1]!) / Math.min(n, i + 1) : tr); });
  return out;
}
export function rsi(c: number[], n = 14): number[] {
  let g = 0, l = 0; return c.map((v, i) => { if (!i) return 50; const d = v - c[i - 1]!, k = Math.min(n, i); g += (Math.max(d, 0) - g) / k; l += (Math.max(-d, 0) - l) / k; return g + l === 0 ? 50 : (100 * g) / (g + l); });
}
export function adx(b: Bar[], n = 14): number[] {
  let tr = 0, p = 0, m = 0, a = 0; return b.map((x, i) => { if (!i) return 0; const q = b[i - 1]!; const up = x.high - q.high, dn = q.low - x.low;
    const T = Math.max(x.high - x.low, Math.abs(x.high - q.close), Math.abs(x.low - q.close)); tr += (T - tr) / n; p += ((up > dn && up > 0 ? up : 0) - p) / n; m += ((dn > up && dn > 0 ? dn : 0) - m) / n;
    const dx = p + m > 0 ? (100 * Math.abs(p - m)) / (p + m) : 0; a += (dx - a) / n; return a; });
}

export interface Prep { b: Bar[]; atr: number[]; e20: number[]; e50: number[]; rsi: number[]; vol: number[] }
export function prepare(b: Bar[]): Prep { const c = b.map((x) => x.close); return { b, atr: atr(b), e20: ema(c, 20), e50: ema(c, 50), rsi: rsi(c), vol: b.map((x) => x.volume) }; }
const avgVol = (p: Prep, i: number, n = 20) => { let s = 0; for (let k = i - n; k < i; k++) s += p.vol[k]!; return s / n; };

export interface Signal { setup: SetupId; level: number; entry: "stop" | "market"; trigger: number; volRatio: number; why: string }
const N = 20;
/** Setups on bar i, using bars 0..i only. LONG orientation: mirror first for SHORT. */
export function detect(p: Prep, i: number): Signal[] {
  if (i < 60) return [];
  const { b } = p, x = b[i]!, y = b[i - 1]!, A = p.atr[i]!; if (!(A > 0)) return [];
  let hi = -Infinity, lo = Infinity; for (let k = i - N; k < i; k++) { hi = Math.max(hi, b[k]!.high); lo = Math.min(lo, b[k]!.low); }
  const vr = x.volume / Math.max(1, avgVol(p, i)), rng = Math.max(1e-9, x.high - x.low), pos = (x.close - x.low) / rng;
  const up = p.e20[i]! > p.e50[i]! && p.e20[i]! > p.e20[i - 5]!; const out: Signal[] = [];
  const add = (setup: SetupId, level: number, entry: Signal["entry"], trigger: number, why: string) => out.push({ setup, level, entry, trigger, volRatio: Math.round(vr * 100) / 100, why });
  if (x.close > hi && y.close <= hi && vr >= 1.5 && pos >= 0.6 && x.close - hi <= 1.5 * A) add("breakout", hi, "market", x.close, `closed beyond the prior ${N}-bar extreme on ${vr.toFixed(1)}× average volume`);
  else if (x.close <= hi && hi - x.close <= 0.6 * A && up && pos >= 0.4) add("breakout_watch", hi, "stop", hi, `within ${((hi - x.close) / A).toFixed(1)} ATR of the ${N}-bar extreme with the trend behind it`);
  for (let k = i - 8; k <= i - 2; k++) { // a break 2–8 bars ago, now retested and held
    if (k < N + 1) continue; let h = -Infinity; for (let j = k - N; j < k; j++) h = Math.max(h, b[j]!.high);
    if (b[k]!.close > h && b[k - 1]!.close <= h && x.low <= h + 0.35 * A && x.close > h && x.close > x.open && pos >= 0.6 && x.close - h <= A) { add("retest", h, "market", x.close, `broke the level ${i - k} bars ago, came back to it and held`); break; }
  }
  if (up && x.close > p.e50[i]! && Math.min(x.low, y.low) <= p.e20[i]! + 0.2 * A && x.close > y.high && p.rsi[i]! >= 45 && p.rsi[i]! <= 68) add("pullback", p.e20[i]!, "market", x.close, "pulled back to the 20-bar average in a trend and turned");
  if (x.low < lo && x.close > lo && pos >= 0.65 && vr >= 1.2) add("failed_break", lo, "market", x.close, `took out the ${N}-bar extreme and closed back inside on ${vr.toFixed(1)}× volume`);
  return out;
}
/** Nearest swing low under the price (LONG orientation), or null. */
export function swingStop(b: Bar[], i: number, look = 40): number | null {
  const s = swingPoints(b.slice(Math.max(0, i - look), i + 1)); const c = b[i]!.close; const below = s.lows.map((l) => l.price).filter((v) => v < c); return below.length ? Math.max(...below) : null;
}

export type RegimeId = "trend_up" | "trend_down" | "range" | "volatile" | "unknown";
export interface Regime { id: RegimeId; label: string; adx: number | null; vix: number | null; vix_pct: number | null; breadth50: number | null; why: string }
export const REGIME_LABEL: Record<RegimeId, string> = { trend_up: "Trending up", trend_down: "Trending down", range: "Range-bound", volatile: "Volatile", unknown: "Unknown" };
export function regimeAt(nifty: Bar[], i: number, vix: number[], breadth50: number | null): Regime {
  if (i < 60) return { id: "unknown", label: REGIME_LABEL.unknown, adx: null, vix: null, vix_pct: null, breadth50, why: "Not enough index history." };
  const from = Math.max(0, i - 250), w = nifty.slice(from, i + 1), c = w.map((x) => x.close), A = adx(w).at(-1)!, s50 = sma(c, 50)!, s20 = sma(c, 20)!, last = c.at(-1)!;
  const v = vix.at(-1) ?? null, past = vix.slice(-250), vp = v !== null && past.length > 60 ? (100 * past.filter((z) => z <= v).length) / past.length : null;
  const id: RegimeId = vp !== null && vp >= 90 && v! > 18 ? "volatile" : last > s50 && s20 > s50 && (breadth50 ?? 50) >= 45 ? "trend_up" : last < s50 && s20 < s50 && (breadth50 ?? 50) <= 55 ? "trend_down" : "range";
  const r1 = (n: number) => Math.round(n * 10) / 10;
  return { id, label: REGIME_LABEL[id], adx: r1(A), vix: v, vix_pct: vp === null ? null : Math.round(vp), breadth50: breadth50 === null ? null : Math.round(breadth50),
    why: `Nifty ${last > s50 ? "above" : "below"} its 50-day average, 20-day ${s20 > s50 ? "above" : "below"} 50-day, ADX ${r1(A)}${breadth50 !== null ? `, ${Math.round(breadth50)}% of stocks above their 50-day average` : ""}${v !== null ? `, VIX ${v}` : ""}.` };
}
