// Support, resistance and trend summary for one instrument's chart page.
import { swingPoints } from "../structure.ts";
import { adx, rsi, type Prep } from "./engines.ts";
import { round2 } from "./types.ts";
export interface Zone { price: number; touches: number; last: number }
/** Swing prices within half an ATR of each other form one level; more touches rank higher. */
export function zones(p: { price: number; time: number }[], tol: number): Zone[] {
  const out: { sum: number; n: number; last: number }[] = []; for (const x of [...p].sort((a, b) => a.price - b.price)) { const z = out.at(-1); if (z && x.price - z.sum / z.n <= tol) { z.sum += x.price; z.n++; z.last = Math.max(z.last, x.time); } else out.push({ sum: x.price, n: 1, last: x.time }); } return out.map((z) => ({ price: round2(z.sum / z.n), touches: z.n, last: z.last }));
}
export function structureOf(p: Prep) {
  const b = p.b.slice(-250), c = b.at(-1)!.close, A = p.atr.at(-1)!, s = swingPoints(b), all = zones([...s.highs, ...s.lows].map((x) => ({ price: x.price, time: b[x.i]!.time })), A / 2), hh = s.highs.slice(-2).map((x) => x.price), ll = s.lows.slice(-2).map((x) => x.price);
  const swings = hh.length < 2 || ll.length < 2 ? "Not enough swings" : hh[1]! > hh[0]! && ll[1]! > ll[0]! ? "Higher highs and higher lows" : hh[1]! < hh[0]! && ll[1]! < ll[0]! ? "Lower highs and lower lows" : "Mixed swings", x = b.map((k) => k.close);
  return { close: c, atr: round2(A), rsi: Math.round(rsi(x).at(-1)!), adx: Math.round(adx(b).at(-1)!), ema20: round2(p.e20.at(-1)!), ema50: round2(p.e50.at(-1)!), swings, support: all.filter((z) => z.price < c).slice(-3).reverse(), resistance: all.filter((z) => z.price > c).slice(0, 3) };
}
