// The five trading modes. One market reading feeds all of them; each has its
// own horizon, stop, target, instrument and eligibility, so a move that is
// too late for one mode can still qualify for another.
import { swingStop, type Prep, type Signal } from "./engines.ts";
import { round2, type Mode, type Segment, type SetupId, type Side } from "./types.ts";

export interface ModeRule { id: Mode; label: string; shortLabel?: string; tf: "15minute" | "day"; hold: number; stopAtr: number; maxStopAtr: number; targetR: number; minNetRR: number; maxChase: number; setups: SetupId[]; long: Segment | null; short: Segment | null; note: string }
export const MODE_RULES: Record<Mode, ModeRule> = {
  intraday: { id: "intraday", label: "Intraday", tf: "15minute", hold: 1, stopAtr: 1.5, maxStopAtr: 3, targetR: 2.5, minNetRR: 1.5, maxChase: 0.4, setups: ["breakout", "breakout_watch", "retest", "pullback", "failed_break"], long: "EQ_I", short: "EQ_I", note: "Needs live prices. No new entries after 14:45; exit by 15:15 IST." },
  btst: { id: "btst", label: "BTST", shortLabel: "STBT", tf: "day", hold: 1, stopAtr: 0.7, maxStopAtr: 1.1, targetR: 2, minNetRR: 1.3, maxChase: 0.3, setups: ["breakout", "retest"], long: "EQ_D", short: "FUT", note: "Enter near the close, exit the next session. STBT needs futures." },
  swing: { id: "swing", label: "Swing", tf: "day", hold: 10, stopAtr: 1.5, maxStopAtr: 2.5, targetR: 2.2, minNetRR: 1.6, maxChase: 0.5, setups: ["breakout", "breakout_watch", "retest", "pullback", "failed_break"], long: "EQ_D", short: "FUT", note: "Up to 10 sessions." },
  short_term: { id: "short_term", label: "Short-term", tf: "day", hold: 30, stopAtr: 2.5, maxStopAtr: 3.5, targetR: 2.5, minNetRR: 1.8, maxChase: 0.6, setups: ["breakout", "retest", "pullback"], long: "EQ_D", short: "FUT", note: "Up to 30 sessions. Short futures must be rolled at expiry; roll cost is not included." },
  delivery: { id: "delivery", label: "Delivery", tf: "day", hold: 120, stopAtr: 4, maxStopAtr: 6, targetR: 3, minNetRR: 2, maxChase: 0.8, setups: ["breakout", "retest", "pullback"], long: "EQ_D", short: null, note: "Up to 120 sessions, above the 200-day average only. Shares cannot be sold short for delivery." },
};
export const segmentFor = (m: ModeRule, s: Side): Segment | null => (s === "LONG" ? m.long : m.short);
export const sideName = (m: ModeRule, s: Side) => (s === "SHORT" && m.shortLabel ? m.shortLabel : m.label);

export interface Levels { trigger: number; zone_low: number; zone_high: number; stop: number; target: number; risk: number }
/** Price levels in LONG orientation from a signal on bar i. Null when the structural stop is too far for the mode. */
export function levelsFor(m: ModeRule, p: Prep, i: number, s: Signal): Levels | null {
  const A = p.atr[i]!, e = s.trigger;
  const structural = Math.min(s.setup === "failed_break" ? p.b[i]!.low : s.level, swingStop(p.b, i) ?? Infinity) - 0.1 * A;
  let stop = Math.min(e - m.stopAtr * A, structural); if (e - stop > m.maxStopAtr * A) stop = e - m.stopAtr * A;
  if (s.setup === "failed_break" && e - (p.b[i]!.low - 0.1 * A) > m.maxStopAtr * A) return null;
  const risk = e - stop, target = e + m.targetR * risk; if (!(risk > 0)) return null;
  // Mirrored (SHORT) prices are negative. No level may cross zero: such a price cannot exist.
  if ([e - 0.3 * risk, stop, target].some((x) => !Number.isFinite(x) || Math.sign(x) !== Math.sign(e))) return null;
  return { trigger: e, zone_low: s.entry === "stop" ? e : e - 0.3 * risk, zone_high: e + m.maxChase * 0.5 * risk, stop, target, risk };
}
/** Mode-specific eligibility beyond the setup list. LONG orientation. */
export function eligible(m: ModeRule, p: Prep, i: number, s: Signal): boolean {
  if (!m.setups.includes(s.setup)) return false;
  const c = p.b[i]!.close;
  if (m.id === "short_term") return c > p.e50[i]!;
  if (m.id === "delivery") { if (i < 200) return false; let t = 0; for (let k = i - 199; k <= i; k++) t += p.b[k]!.close; return c > t / 200 && p.e20[i]! > p.e50[i]!; }
  return true;
}
/** Back from LONG orientation to real prices. */
export function orient(l: Levels, side: Side): Levels {
  const f = side === "LONG" ? 1 : -1, a = f * l.zone_low, b = f * l.zone_high;
  return { trigger: round2(f * l.trigger), zone_low: round2(Math.min(a, b)), zone_high: round2(Math.max(a, b)), stop: round2(f * l.stop), target: round2(f * l.target), risk: round2(l.risk) };
}
