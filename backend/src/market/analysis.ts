// From stored bars to ranked opportunities, and the same rules replayed over
// history. Scan, replay and forward outcomes share detect(), levelsFor() and
// simulate(), so what is measured is what is shown.
import { REGIME_LABEL, adx, detect, mirror, prepare, regimeAt, type Prep, type Regime, type RegimeId, type Signal } from "./engines.ts";
import { MODE_RULES, eligible, levelsFor, orient, segmentFor, type Levels, type ModeRule } from "./modes.ts";
import { tradeCost, type Exec } from "./costs.ts";
import { dayOf, round2, type Bar, type Mode, type SetupId, type Side } from "./types.ts";
import type { DerivView, MarketStore, Member, Series } from "./store.ts";

export const NOTIONAL = 200_000; // reference trade size for replay costs
export const SECTOR_INDEX: Record<string, string> = { "Automobile and Auto Components": "Nifty Auto", "Financial Services": "Nifty Financial Services", "Information Technology": "Nifty IT", Healthcare: "Nifty Pharma", "Metals & Mining": "Nifty Metal", Realty: "Nifty Realty", "Fast Moving Consumer Goods": "Nifty FMCG", "Oil Gas & Consumable Fuels": "Nifty Energy", Power: "Nifty Energy", "Consumer Durables": "Nifty Consumer Durables", "Media Entertainment & Publication": "Nifty Media" };
const pct = (a: number, b: number) => (b ? (100 * (a - b)) / b : 0);

export interface Stock { symbol: string; name: string; sector: string | null; lot: number | null; banned_for: string | null; prep: Prep; mprep: Prep; at: Map<number, number>; turnover: number[]; derivs: DerivView[]; demergers: number[]; dividends: { i: number; amount: number }[]; ended: boolean }
/** `stocks`: today's F&O list, for scans. `past`: shares that left it, for the replay and market breadth only. `members`: who had futures on each past day. */
export interface Universe { asOf: string; stocks: Map<string, Stock>; past: Map<string, Stock>; members: Map<string, Map<string, Member>>; bans: Set<string>; nifty: Bar[]; niftyAt: Map<number, number>; vix: Bar[]; regimes: Map<number, Regime>; breadth: Map<number, { above50: number; n: number }> }
export function loadUniverse(ms: MarketStore): Universe | null {
  const nifty = ms.index("Nifty 50"), vix = ms.index("India VIX"); if (nifty.length < 61) return null;
  const meta = new Map(ms.instruments().map((i) => [i.symbol, i])), dv = ms.derivs(), members = ms.members(), stocks = new Map<string, Stock>(), past = new Map<string, Stock>(), breadth = new Map<number, { above50: number; n: number }>();
  for (const [sym, s] of ms.series() as Map<string, Series>) {
    const m = meta.get(sym); if (s.bars.length < 61) continue; const prep = prepare(s.bars);
    (m ? stocks : past).set(sym, { symbol: sym, name: m?.name ?? sym, sector: m?.sector ?? null, lot: m?.lot ?? null, banned_for: m?.banned_for ?? null, prep, mprep: prepare(mirror(s.bars)), at: new Map(s.bars.map((b, i) => [b.time, i])), turnover: s.turnover, derivs: dv.get(sym) ?? [], demergers: s.demergers, dividends: s.dividends, ended: s.ended });
    let sum = 0; s.bars.forEach((b, i) => { sum += b.close; if (i >= 50) sum -= s.bars[i - 50]!.close; if (i < 49 || !(members.get(dayOf(b.time))?.has(sym) ?? Boolean(m))) return; const e = breadth.get(b.time) ?? { above50: 0, n: 0 }; e.n++; if (b.close > sum / 50) e.above50++; breadth.set(b.time, e); });
  }
  const regimes = new Map<number, Regime>(); let v = 0; const vx: number[] = [];
  nifty.forEach((b, i) => { while (v < vix.length && vix[v]!.time <= b.time) vx.push(vix[v++]!.close); const br = breadth.get(b.time); regimes.set(b.time, regimeAt(nifty, i, vx, br && br.n > 50 ? (100 * br.above50) / br.n : null)); });
  return { asOf: dayOf(nifty.at(-1)!.time), stocks, past, members, bans: ms.bans(), nifty, niftyAt: new Map(nifty.map((b, i) => [b.time, i])), vix, regimes, breadth };
}
/** NSE gives no ratio for a demerger, and the price-based factor includes that night's market move. A split, bonus or
 *  rights issue without a second official record is treated the same way. No idea or
 *  result may rest on it: the look-back (200 sessions) and the holding period must both be clear of one. */
export const DEMERGER_LOOKBACK = 200;
export const demergerNear = (s: Pick<Stock, "demergers">, i: number, exit = i) => s.demergers.some((d) => (d <= i ? d >= i - DEMERGER_LOOKBACK : d <= exit));
/** A break against the market's regime is not taken; a failed break is a reversal, so it may be. */
export const opposed = (r: RegimeId, side: Side, setup: SetupId) => setup !== "failed_break" && ((r === "trend_down" && side === "LONG") || (r === "trend_up" && side === "SHORT"));

export interface Outcome { state: "waiting" | "open" | "expired" | "target" | "stop" | "time"; entry: number | null; entryTime: number | null; exit: number | null; exitTime: number | null; netR: number | null; grossR: number | null; costR: number | null }
/**
 * What happened after a signal on bar i. LONG orientation.
 * Conservative: if stop and target fall in one bar the stop counts first, a gap
 * through the stop fills at the open, and charges plus slippage are deducted.
 * With `x` it also applies what was true at the time: dividends received or
 * owed, liquidity, F&O bans, expiries crossed, and a contract or share that
 * stopped trading. A day that traded at one price only gives no entry.
 */
export interface Reality { turnover: number; dividends: { i: number; amount: number }[]; ended: boolean; listed: (day: string) => boolean; banned: (day: string) => boolean; expiry: (day: string) => boolean }
const NO_REALITY: Reality = { turnover: Infinity, dividends: [], ended: false, listed: () => true, banned: () => false, expiry: () => false };
export function simulate(b: Bar[], i: number, m: ModeRule, s: Pick<Signal, "entry">, l: Levels, side: Side, last = Infinity, valid = 3, x: Reality = NO_REALITY): Outcome {
  const none: Outcome = { state: "waiting", entry: null, entryTime: null, exit: null, exitTime: null, netR: null, grossR: null, costR: null };
  let e = NaN, k = i; const seg = segmentFor(m, side)!, fut = seg === "FUT";
  if (m.id === "btst") e = b[i]!.close; // entered near the close of the signal day
  else for (k = i + 1; ; k++) {
    if (k > i + (s.entry === "stop" ? valid : 1)) return { ...none, state: "expired" };
    if (k > last) return { ...none, state: "expired" };
    const q = b[k]; if (!q) return none;
    if (s.entry === "stop") { if (q.high < l.trigger) continue; e = Math.max(q.open, l.trigger); } else e = q.open;
    if (e > l.zone_high || e <= l.stop) return { ...none, state: "expired" };
    break;
  }
  const d0 = dayOf(b[k]!.time); if (x !== NO_REALITY && b[k]!.high === b[k]!.low) return { ...none, state: "expired" };
  if (fut && (!x.listed(d0) || x.banned(d0))) return { ...none, state: "expired" };
  const inX: Exec = m.id === "btst" ? "btst_close" : s.entry === "stop" ? "trigger" : "open", risk = e - l.stop, start = b[k]!.time, first = m.id === "btst" ? k + 1 : k, end = Math.min(last, first + m.hold - 1);
  const done = (state: Outcome["state"], px: number, j: number): Outcome => {
    let rolls = 0, div = 0; if (fut) for (let n = k; n < j; n++) if (x.expiry(dayOf(b[n]!.time))) rolls++;
    for (const d of x.dividends) if (d.i > k && d.i <= j) div += side === "LONG" ? d.amount : -d.amount;
    const t = b[j]!.time, c = tradeCost(seg, side, { day: d0, price: Math.abs(e), exec: inX }, { day: dayOf(t), price: Math.abs(px), exec: state === "stop" ? "trigger" : state === "target" ? "target" : "close" }, x.turnover, NOTIONAL, rolls);
    return { state, entry: round2(Math.abs(e)), entryTime: start, exit: round2(Math.abs(px)), exitTime: t, grossR: round2((px - e + div) / risk), costR: round2(c / risk), netR: round2((px - e + div - c) / risk) };
  };
  for (let j = first; j <= end; j++) {
    const q = b[j]; if (!q) return x.ended && j - 1 >= k ? done("time", b[j - 1]!.close, j - 1) : { ...none, state: "open", entry: round2(Math.abs(e)), entryTime: start };
    if (fut && j > k && !x.listed(dayOf(q.time))) return done("time", b[j - 1]!.close, j - 1); // no contract left to hold
    if (j > k && q.open <= l.stop) return done("stop", q.open, j); if (q.low <= l.stop) return done("stop", l.stop, j);
    if (j > k && q.open >= l.target) return done("target", q.open, j); if (q.high >= l.target) return done("target", l.target, j);
  }
  return done("time", b[end]!.close, end);
}

export interface Trade { key: string; symbol: string; time: number; regime: RegimeId; netR: number; grossR: number; costR: number; hold: number }
const DAILY: Mode[] = ["btst", "swing", "short_term", "delivery"];
/** What the replay may know about a share on a past day. Unknown days (no F&O file stored) are not treated as "left the list". */
export function reality(u: Universe, s: Stock, i: number): Reality {
  const w = s.turnover.slice(Math.max(0, i - 19), i + 1).sort((a, b) => a - b), at = (d: string) => u.members.get(d)?.get(s.symbol);
  return { turnover: w[w.length >> 1] ?? 0, dividends: s.dividends, ended: s.ended, listed: (d) => !u.members.has(d) || Boolean(at(d)), banned: (d) => u.bans.has(`${s.symbol}|${d}`), expiry: (d) => at(d)?.expiry === d };
}
/** Replays the scanner over stored history, on the F&O list of each day. A day whose list is not stored gives no trades. Yields between stocks so the server stays responsive. */
export async function replay(u: Universe, pause: () => Promise<void> = async () => {}): Promise<Trade[]> {
  const out: Trade[] = [];
  for (const s of [...u.stocks.values(), ...u.past.values()]) {
    for (const side of ["LONG", "SHORT"] as const) {
      const p = side === "LONG" ? s.prep : s.mprep, busy = new Map<string, number>();
      for (let i = 60; i < p.b.length - 1; i++) {
        const sigs = detect(p, i); if (!sigs.length) continue; const t = p.b[i]!.time, reg = u.regimes.get(t)?.id ?? "unknown"; if (!u.members.get(dayOf(t))?.has(s.symbol)) continue; const real = reality(u, s, i);
        for (const g of sigs) { if (opposed(reg, side, g.setup)) continue;
          for (const id of DAILY) { const m = MODE_RULES[id]; if (!segmentFor(m, side) || !eligible(m, p, i, g)) continue; const key = `${id}:${side}:${g.setup}`; if ((busy.get(key) ?? 0) >= t) continue;
            const l = levelsFor(m, p, i, g); if (!l) continue; const o = simulate(p.b, i, m, g, l, side, Infinity, 3, real); if (o.netR === null || demergerNear(s, i, s.at.get(o.exitTime!))) continue;
            busy.set(key, o.exitTime!); out.push({ key, symbol: s.symbol, time: t, regime: reg, netR: o.netR, grossR: o.grossR!, costR: o.costR!, hold: m.hold }); } }
      }
    }
    await pause();
  }
  return out;
}

export interface Stat { n: number; win_rate: number; net_r: number; gross_r: number; cost_r: number; low: number | null; blocks: number; max_drawdown_r: number; worst_streak: number }
export const Z = 3; // about 40 rules are tested at once, so 95 % confidence would pass some by luck
/** Mean net R with a confidence bound over time blocks: trades in one market move are not independent. */
export function stat(t: Trade[], blockDays: number): Stat {
  const n = t.length; if (!n) return { n: 0, win_rate: 0, net_r: 0, gross_r: 0, cost_r: 0, low: null, blocks: 0, max_drawdown_r: 0, worst_streak: 0 };
  const mean = t.reduce((a, x) => a + x.netR, 0) / n, by = new Map<number, number>(); let eq = 0, pk = 0, dd = 0, st = 0, ws = 0;
  for (const x of [...t].sort((a, b) => a.time - b.time)) { const k = Math.floor(x.time / 86400 / blockDays); by.set(k, (by.get(k) ?? 0) + x.netR - mean); eq += x.netR; pk = Math.max(pk, eq); dd = Math.max(dd, pk - eq); st = x.netR < 0 ? st + 1 : 0; ws = Math.max(ws, st); }
  const B = by.size, se = B > 1 ? Math.sqrt(([...by.values()].reduce((a, v) => a + v * v, 0) * B) / (B - 1)) / n : null;
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  return { n, win_rate: Math.round((100 * t.filter((x) => x.netR > 0).length) / n), net_r: r3(mean), gross_r: r3(t.reduce((a, x) => a + x.grossR, 0) / n), cost_r: r3(t.reduce((a, x) => a + x.costR, 0) / n), low: se === null ? null : r3(mean - Z * se), blocks: B, max_drawdown_r: round2(dd), worst_streak: ws };
}
export interface Edge { key: string; mode: Mode; side: Side; setup: SetupId; from: string; to: string; split: string; in_sample: Stat; out_sample: Stat; regimes: Record<string, { n: number; net_r: number }>; proven: boolean; why: string }
export const EVIDENCE_RULE = `Proven needs, after charges and slippage: at least 100 later-period trades over at least 12 separate time blocks, a positive average in both halves of history, a lower confidence bound above zero (${Z} standard errors), and no loss on average in any market regime with 20 or more trades.`;
export function edges(tr: Trade[]): Edge[] {
  if (!tr.length) return []; const ts = tr.map((t) => t.time), from = ts.reduce((a, b) => Math.min(a, b)), to = ts.reduce((a, b) => Math.max(a, b)), split = from + 0.6 * (to - from), g = new Map<string, Trade[]>(); for (const t of tr) (g.get(t.key) ?? g.set(t.key, []).get(t.key)!).push(t);
  return [...g].map(([key, t]) => {
    const [mode, side, setup] = key.split(":") as [Mode, Side, SetupId], hold = MODE_RULES[mode].hold, block = Math.max(5, Math.ceil(hold * 1.5));
    // Embargo: a trade still open at the split belongs to neither half.
    const a = stat(t.filter((x) => x.time < split - hold * 1.5 * 86400), block), b = stat(t.filter((x) => x.time >= split), block), regimes: Edge["regimes"] = {};
    for (const r of new Set(t.map((x) => x.regime))) { const z = t.filter((x) => x.regime === r); regimes[r] = { n: z.length, net_r: Math.round((1000 * z.reduce((q, x) => q + x.netR, 0)) / z.length) / 1000 }; }
    const bad = Object.entries(regimes).find(([, r]) => r.n >= 20 && r.net_r <= 0);
    const why = b.n < 100 ? `Only ${b.n} later-period trades; 100 are needed.` : b.blocks < 12 ? `Only ${b.blocks} separate time blocks; 12 are needed.` : b.net_r <= 0 ? `Lost ${Math.abs(b.net_r)}R per trade in the later period, after costs.` : a.net_r <= 0 ? `Lost ${Math.abs(a.net_r)}R per trade in the earlier period.` : (b.low ?? -1) <= 0 ? `Average is +${b.net_r}R, but it could be luck (lower bound ${b.low}R).` : bad ? `Loses in one regime: ${REGIME_LABEL[bad[0] as RegimeId]}.` : "Meets every evidence rule.";
    return { key, mode, side, setup, from: dayOf(from), to: dayOf(to), split: dayOf(split), in_sample: a, out_sample: b, regimes, proven: why === "Meets every evidence rule.", why };
  }).sort((x, y) => y.out_sample.net_r - x.out_sample.net_r);
}

export interface Evidence { id: string; label: string; value: string; effect: "for" | "against" | "neutral" }
export interface Opportunity { id: string; as_of: string; symbol: string; name: string; sector: string | null; mode: Mode; side: Side; setup: SetupId; entry: Signal["entry"]; score: number; levels: Levels; level: number; close: number; atr: number; why: string; evidence: Evidence[]; regime: RegimeId; opposed: boolean; turnover: number; avg_volume: number; lot: number | null; banned_for: string | null; bar_time: number }
export interface SectorRow { sector: string; stocks: number; ret20: number; above50: number; index: string | null }
export interface Reading { as_of: string; regime: Regime; breadth: { above50: number; above200: number | null; advancers: number; decliners: number; highs20: number; lows20: number; n: number }; indices: { name: string; close: number; d1: number; d20: number }[]; sectors: SectorRow[]; leaders: Mover[]; laggards: Mover[]; vix: { value: number; d1: number; pct: number | null } | null }
export interface Mover { symbol: string; sector: string | null; rs: number; d1: number; d20: number; close: number }
export const SETUP_LABEL: Record<SetupId, string> = { breakout: "Breakout", breakout_watch: "Near breakout", retest: "Retest", pullback: "Pullback", failed_break: "Failed break" };

export interface Context { rs: Map<string, number>; sector: Map<string, number>; reading: Reading }
export function marketReading(u: Universe, ms: MarketStore): Context {
  const t = u.nifty.at(-1)!.time, nb = u.nifty, r = (b: Bar[], n: number) => (b.length > n ? pct(b.at(-1)!.close, b.at(-1 - n)!.close) : 0);
  const live = [...u.stocks.values()].filter((s) => s.prep.b.at(-1)!.time === t); const raw = live.map((s) => [s.symbol, 0.5 * (r(s.prep.b, 60) - r(nb, 60)) + 0.5 * (r(s.prep.b, 20) - r(nb, 20))] as const).sort((a, b) => a[1] - b[1]);
  const rs = new Map(raw.map(([s], i) => [s, Math.round((100 * i) / Math.max(1, raw.length - 1))])), bySec = new Map<string, Stock[]>(); for (const s of live) if (s.sector) (bySec.get(s.sector) ?? bySec.set(s.sector, []).get(s.sector)!).push(s);
  const above = (s: Stock, n: number) => { const b = s.prep.b; if (b.length < n) return null; let q = 0; for (let k = b.length - n; k < b.length; k++) q += b[k]!.close; return b.at(-1)!.close > q / n; };
  const sectors = [...bySec].filter(([, v]) => v.length >= 3).map(([sector, v]) => ({ sector, stocks: v.length, ret20: round2(v.reduce((a, s) => a + r(s.prep.b, 20), 0) / v.length), above50: Math.round((100 * v.filter((s) => above(s, 50)).length) / v.length), index: SECTOR_INDEX[sector] ?? null })).sort((a, b) => b.ret20 - a.ret20);
  const mv = live.map((s) => ({ symbol: s.symbol, sector: s.sector, rs: rs.get(s.symbol)!, d1: round2(r(s.prep.b, 1)), d20: round2(r(s.prep.b, 20)), close: round2(s.prep.b.at(-1)!.close) })).sort((a, b) => b.rs - a.rs);
  const ext = (s: Stock, hi: boolean) => { const b = s.prep.b, x = b.at(-1)!, w = b.slice(-21, -1); return hi ? x.high >= Math.max(...w.map((q) => q.high)) : x.low <= Math.min(...w.map((q) => q.low)); };
  const a200 = live.map((s) => above(s, 200)).filter((x) => x !== null), cnt = (f: (s: Stock) => boolean | null) => live.filter(f).length;
  const idx = ["Nifty 50", "Nifty Bank", "Nifty Next 50", "Nifty Midcap 100", "Nifty Smallcap 100", ...new Set(Object.values(SECTOR_INDEX))].flatMap((name) => { const b = ms.index(name); return b.length > 20 ? [{ name, close: b.at(-1)!.close, d1: round2(r(b, 1)), d20: round2(r(b, 20)) }] : []; });
  const v = u.vix.at(-1), regime = u.regimes.get(t)!;
  return { rs, sector: new Map(sectors.map((s, i) => [s.sector, Math.round(100 - (100 * i) / Math.max(1, sectors.length - 1))])), reading: { as_of: u.asOf, regime,
    breadth: { above50: Math.round((100 * cnt((s) => above(s, 50))) / live.length), above200: a200.length ? Math.round((100 * a200.filter(Boolean).length) / a200.length) : null, advancers: cnt((s) => r(s.prep.b, 1) > 0), decliners: cnt((s) => r(s.prep.b, 1) < 0), highs20: cnt((s) => ext(s, true)), lows20: cnt((s) => ext(s, false)), n: live.length },
    indices: idx, sectors, leaders: mv.slice(0, 10), laggards: mv.slice(-10).reverse(), vix: v ? { value: v.close, d1: round2(r(u.vix, 1)), pct: regime.vix_pct } : null } };
}
export function oiRead(s: Stock): { label: string; side: Side | null; detail: string } | null {
  const d = s.derivs.at(-1), p = s.prep.b; if (!d || !d.fut_oi || d.fut_oi_chg === null || d.date !== dayOf(p.at(-1)!.time)) return null;
  const c = pct(d.fut_oi, d.fut_oi - d.fut_oi_chg), m = pct(p.at(-1)!.close, p.at(-2)!.close); const k = Math.abs(c) < 1 ? null : c > 0 ? (m > 0 ? "Long build-up" : "Short build-up") : m > 0 ? "Short covering" : "Long unwinding";
  return { label: k ?? "Little change", side: k === "Long build-up" ? "LONG" : k === "Short build-up" ? "SHORT" : null, detail: `price ${m.toFixed(1)}%, futures open interest ${c > 0 ? "+" : ""}${c.toFixed(1)}%` };
}
/** Scores one signal. Weights are fixed and documented; the score ranks, it never authorises. */
export function toOpportunity(s: Stock, side: Side, m: ModeRule, p: Prep, i: number, g: Signal, l: Levels, ctx: Context, asOf: string): Opportunity {
  const f = side === "LONG" ? 1 : -1, rs = ctx.rs.get(s.symbol) ?? 50, rsF = side === "LONG" ? rs : 100 - rs, sec = s.sector ? ctx.sector.get(s.sector) ?? null : null, secF = sec === null ? 50 : side === "LONG" ? sec : 100 - sec;
  const reg = ctx.reading.regime.id, opp = opposed(reg, side, g.setup), withReg = (reg === "trend_up" && side === "LONG") || (reg === "trend_down" && side === "SHORT"), up = p.e20[i]! > p.e50[i]!, oi = oiRead(s), A = adx(s.prep.b).at(-1)!, dl = s.prep.b.at(-1)!.deliv ?? null, w = s.prep.b.slice(-21, -1).map((b) => b.deliv).filter((v): v is number => v != null), dAvg = w.length ? w.reduce((a, b) => a + b, 0) / w.length : null;
  const ev: Evidence[] = [
    { id: "structure", label: "Structure", value: g.why, effect: "for" },
    { id: "rs", label: "Relative strength", value: `Stronger than ${rs}% of F&O stocks`, effect: rsF >= 60 ? "for" : rsF <= 40 ? "against" : "neutral" },
    { id: "sector", label: "Sector", value: s.sector ? `${s.sector}${sec === null ? "" : `, rank ${sec}/100`}` : "Not classified", effect: sec === null ? "neutral" : secF >= 60 ? "for" : secF <= 40 ? "against" : "neutral" },
    { id: "regime", label: "Market regime", value: ctx.reading.regime.label, effect: opp ? "against" : withReg ? "for" : "neutral" },
    { id: "trend", label: "Trend", value: `20-bar average ${up === (side === "LONG") ? "above" : "below"} 50-bar, ADX ${A.toFixed(0)}`, effect: up ? "for" : "against" },
    { id: "volume", label: "Volume", value: `${g.volRatio}× the 20-bar average${dl !== null && dAvg ? `; delivery ${dl.toFixed(0)}% vs ${dAvg.toFixed(0)}% usual` : ""}`, effect: g.volRatio >= 1.5 ? "for" : g.volRatio < 0.7 ? "against" : "neutral" },
    { id: "oi", label: "Futures positioning", value: oi ? `${oi.label} (${oi.detail})` : "No data", effect: !oi?.side ? "neutral" : oi.side === side ? "for" : "against" },
  ];
  const score = 0.3 * rsF + 0.15 * secF + 15 * (withReg ? 1 : opp ? 0 : 0.5) + (up ? 15 : 0) + 15 * Math.min(1, g.volRatio / 2) + 10 * (oi?.side === side ? 1 : oi?.side ? 0 : 0.5);
  let v = 0, tn = 0; const D = s.prep.b.length; for (let k = D - 20; k < D; k++) { v += s.prep.b[k]!.volume / 20; tn += s.turnover[k]! / 20; }
  return { id: `${asOf}:${m.id}:${side}:${g.setup}:${s.symbol}`, as_of: asOf, symbol: s.symbol, name: s.name, sector: s.sector, mode: m.id, side, setup: g.setup, entry: g.entry, score: Math.round(score), levels: orient(l, side), level: round2(f * g.level), close: round2(f * p.b[i]!.close), atr: round2(p.atr[i]!), why: g.why, evidence: ev, regime: reg, opposed: opp, turnover: Math.round(tn), avg_volume: Math.round(v), lot: s.lot, banned_for: s.banned_for, bar_time: p.b[i]!.time };
}
/** One opportunity per stock, side and mode: the best-scoring setup. */
export function dedupe(o: Opportunity[]): Opportunity[] { const best = new Map<string, Opportunity>(); for (const x of o) { const k = `${x.symbol}:${x.side}:${x.mode}`, y = best.get(k); if (!y || x.score > y.score) best.set(k, x); } return [...best.values()].sort((a, b) => b.score - a.score); }
/** BTST needs an entry before the close, so it is scanned on a live provisional bar, not on yesterday's file. */
export function scanDaily(u: Universe, ctx: Context, modes: Mode[] = ["swing", "short_term", "delivery"]): Opportunity[] {
  const out: Opportunity[] = [], t = u.nifty.at(-1)!.time;
  for (const s of u.stocks.values()) for (const side of ["LONG", "SHORT"] as const) {
    const p = side === "LONG" ? s.prep : s.mprep, i = p.b.length - 1; if (p.b[i]!.time !== t || demergerNear(s, i)) continue;
    for (const g of detect(p, i)) for (const id of modes) { const m = MODE_RULES[id]; if (!segmentFor(m, side) || !eligible(m, p, i, g)) continue; const l = levelsFor(m, p, i, g); if (l) out.push(toOpportunity(s, side, m, p, i, g, l, ctx, u.asOf)); }
  }
  return dedupe(out);
}
/** BTST/STBT before the close: today's live quote becomes a provisional daily bar. */
export function scanBtst(s: Stock, q: { open: number; high: number; low: number; ltp: number; volume: number }, day: string, ctx: Context): Opportunity[] {
  if (demergerNear(s, s.prep.b.length)) return []; const bar: Bar = { time: Date.parse(`${day}T00:00:00Z`) / 1000, open: q.open, high: Math.max(q.high, q.ltp, q.open), low: Math.min(q.low, q.ltp, q.open), close: q.ltp, volume: q.volume }, bars = [...s.prep.b.filter((b) => b.time < bar.time), bar], m = MODE_RULES.btst, out: Opportunity[] = [];
  for (const side of ["LONG", "SHORT"] as const) { const p = prepare(side === "LONG" ? bars : mirror(bars)), i = bars.length - 1; for (const g of detect(p, i)) { if (!eligible(m, p, i, g)) continue; const l = levelsFor(m, p, i, g); if (l) out.push(toOpportunity(s, side, m, p, i, g, l, ctx, day)); } }
  return dedupe(out);
}
/** Intraday setups on one stock's completed 15-minute candles. `asOf` includes the candle time. */
export function scanIntraday(s: Stock, bars: Bar[], ctx: Context): Opportunity[] {
  if (bars.length < 61 || demergerNear(s, s.prep.b.length)) return []; const out: Opportunity[] = [], m = MODE_RULES.intraday, i = bars.length - 1, asOf = new Date(bars[i]!.time * 1000 + 19_800_000).toISOString().slice(0, 16);
  for (const side of ["LONG", "SHORT"] as const) { const p = prepare(side === "LONG" ? bars : mirror(bars)); for (const g of detect(p, i)) { const l = levelsFor(m, p, i, g); if (l) out.push(toOpportunity(s, side, m, p, i, g, l, ctx, asOf)); } }
  return dedupe(out);
}
