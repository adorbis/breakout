// Prices during the session: where they came from, when the trade happened,
// and who may see them.
//
//   * The age of a price is the age of the TRADE, never of our request.
//   * Prices are kept per owner. A personal feed is visible to its owner only.
//   * The TradeOS reader uses two fixed GET paths on a private address. It
//     cannot start, stop or change that feed, and opens no broker connection.
//   * A bar that is malformed, from the future, out of order or implausible is
//     rejected and counted. Nothing is ever filled in.
import type { Store } from "../db.ts";
import type { Bar } from "./types.ts";

export type Origin = "tradeos_1m" | "openalgo_quote";
export interface LivePrice { ltp: number; /** When the last trade happened (ms). */ at: number; seen?: number; origin?: Origin; volume?: number | null; prev?: number | null }
export const LIVE_MS = 15_000, RECENT_MS = 120_000;
export type Freshness = "live" | "delayed" | "stale";
/** LIVE: traded within 15 s. DELAYED: within 2 minutes; usable, never called live. STALE: not used for anything. */
export const freshness = (p: Pick<LivePrice, "at">, now: number): Freshness => (now - p.at <= LIVE_MS ? "live" : now - p.at <= RECENT_MS ? "delayed" : "stale");
export const ageText = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); return s < 150 ? `${s} seconds` : `${Math.round(s / 60)} minutes`; };

/** owner -> symbol -> price. There is no way to read across owners. */
export class PriceBook {
  private by = new Map<string, Map<string, LivePrice>>();
  get(owner: string, sym: string): LivePrice | null { return this.by.get(owner)?.get(sym) ?? null; }
  all(owner: string): ReadonlyMap<string, LivePrice> { return this.by.get(owner) ?? new Map(); }
  put(owner: string, sym: string, p: LivePrice) { const m = this.by.get(owner) ?? this.by.set(owner, new Map()).get(owner)!; const old = m.get(sym); if (!old || p.at >= old.at) m.set(sym, p); }
  /** For a source that gives no trade time: the trade is as old as the last change we saw. Nothing is known at first sight, so the price is not current until it moves. */
  putUntimed(owner: string, sym: string, ltp: number, volume: number | null, now: number, origin: Origin) { const o = this.get(owner, sym), moved = o && (o.ltp !== ltp || (volume !== null && o.volume != null && volume !== o.volume)); this.put(owner, sym, { ltp, volume, origin, seen: now, at: moved ? now : o?.at ?? 0 }); }
  clear(owner: string) { this.by.delete(owner); }
}

export interface MinuteBar { open_at: number; open: number; high: number; low: number; close: number; volume: number | null; traded_at: number; valid: boolean }
export interface FeedPoll { ok: boolean; reason: string; instruments: number; live: number; delayed: number; stale: number; missing: number; rejected: number; oldest_s: number | null; ms: number }
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
/** One bar from TradeOS, or the reason it is refused. */
export function parseMinute(r: Record<string, unknown>, now: number, prevClose: number | null): MinuteBar | string {
  const [o, h, l, c, x] = ["open", "high", "low", "close", "exchange_ts_ms"].map((k) => num(r[k])), t = Date.parse(String(r.candle_open_at ?? "")), v = r.volume === null || r.volume === undefined ? null : num(r.volume);
  if (o == null || h == null || l == null || c == null || Math.min(o, h, l, c) <= 0 || h < Math.max(o, c) || l > Math.min(o, c)) return "bad prices"; if (!Number.isFinite(t) || x == null) return "no exchange time"; if (v !== null && v < 0) return "bad volume";
  if (x > now + 5_000 || t > now) return "time in the future"; if (x < t - 1_000 || x > t + 62_000) return "trade time outside its minute"; if (prevClose && Math.abs(c / prevClose - 1) > 0.3) return "price too far from the last close";
  return { open_at: t, open: o, high: h, low: l, close: c, volume: v, traded_at: x, valid: r.quality_status === "DATA_VALID" };
}

/** The few facts about TradeOS's feed that are worth keeping with each reading. */
export function sourceState(s: Record<string, unknown> | null): Record<string, unknown> {
  if (!s) return { answered: false }; const v = (s.supervisor ?? {}) as Record<string, unknown>, b = (s.bars ?? {}) as Record<string, unknown>; return { answered: true, connected: s.connected === true, state: s.state ?? null, last_tick_age_s: num(s.last_tick_age_sec), reconnects: num(v.reconnects), gaps: num(b.gaps_total), token_errors: num(v.token_errors), keys_stale: num(v.keys_stale) };
}

/** Reads finished 1-minute bars that TradeOS has already built. Two GET paths, one request at a time. */
export class TradeosFeed {
  private readonly base: string; private readonly f: typeof fetch; private readonly gap: number; private rest = 0; private fails = 0; readonly seen = new Set<string>();
  constructor(base: string, f: typeof fetch = fetch, gapMs = 20) { this.base = base.replace(/\/+$/, ""); this.f = f; this.gap = gapMs; }
  /** After five failed or slow answers in a row Breakout leaves TradeOS alone for five minutes. */
  resting(now: number) { return now < this.rest; }
  private async get(path: string, now: number): Promise<Record<string, unknown> | null> {
    this.seen.add(path.split("?")[0]!); const t0 = performance.now(); let out: Record<string, unknown> | null = null;
    try { const r = await this.f(`${this.base}${path}`, { method: "GET", redirect: "error", signal: AbortSignal.timeout(2_000), headers: { accept: "application/json", "user-agent": "breakout-feed-reader" } }), t = r.ok ? await r.text() : ""; if (t && t.length < 1_000_000) out = JSON.parse(t) as Record<string, unknown>; } catch { out = null; }
    const slow = performance.now() - t0 > 1_000; this.fails = !out || slow ? this.fails + 1 : 0; if (this.fails >= 5) { this.rest = now + 5 * 60_000; this.fails = 0; } return out;
  }
  /** What TradeOS last said about its own feed. */
  source: Record<string, unknown> = {};
  async connected(now: number): Promise<{ ok: boolean; reason: string }> { const s = await this.get("/market/ws-status", now); this.source = sourceState(s); return !s ? { ok: false, reason: "TradeOS did not answer." } : s.connected !== true ? { ok: false, reason: "TradeOS's own price feed is not connected." } : s.stale === true ? { ok: false, reason: "TradeOS reports its own feed as stale." } : { ok: true, reason: "" }; }
  async bars(key: string, n: number, now: number): Promise<Record<string, unknown>[] | null> { const r = await this.get(`/market/ws-bars?key=${encodeURIComponent(key)}&n=${n}`, now); if (this.gap) await new Promise((k) => setTimeout(k, n > 10 ? this.gap * 15 : this.gap)); return r && r.status === "ok" && r.connected === true && Array.isArray(r.bars) ? (r.bars as Record<string, unknown>[]) : null; }
}

// --- 15-minute candles built from minutes, kept per owner -------------------------------
export interface SlotBar extends Bar { complete: boolean }
export class FeedBars {
  private readonly db: Store["db"]; constructor(s: Store) { this.db = s.db; }
  save(owner: string, sym: string, m: MinuteBar[]) {
    const put = this.db.prepare("INSERT OR IGNORE INTO feed_minutes VALUES (?,?,?,?,?,?,?,?,?,?)"); for (const b of m) put.run(owner, sym, b.open_at / 1000, b.open, b.high, b.low, b.close, b.volume, b.traded_at, b.valid ? 1 : 0);
  }
  lastMinute(owner: string, sym: string): number | null { return (this.db.prepare("SELECT MAX(t) t FROM feed_minutes WHERE owner = ? AND symbol = ?").get(owner, sym) as { t: number | null }).t; }
  /** Finished 15-minute candles up to now. A candle with more than one missing or damaged minute is marked incomplete and not analysed. */
  slots(owner: string, sym: string, now: number, days = 30): SlotBar[] {
    const rows = this.db.prepare("SELECT t, o, h, l, c, v, ok FROM feed_minutes WHERE owner = ? AND symbol = ? AND t >= ? ORDER BY t").all(owner, sym, now / 1000 - days * 86_400) as { t: number; o: number; h: number; l: number; c: number; v: number | null; ok: number }[], out: (SlotBar & { n: number })[] = [];
    for (const r of rows) { const s = Math.floor((r.t + 19_800) / 900) * 900 - 19_800; let b = out.at(-1); if (!b || b.time !== s) out.push((b = { time: s, open: r.o, high: r.h, low: r.l, close: r.c, volume: 0, complete: false, n: 0 })); b.high = Math.max(b.high, r.h); b.low = Math.min(b.low, r.l); b.close = r.c; b.volume += r.v ?? 0; if (r.ok) b.n++; b.complete = b.n >= 14; }
    return out.filter((b) => (b.time + 900) * 1000 <= now).map(({ n, ...b }) => b);
  }
  prune(now: number) { this.db.prepare("DELETE FROM feed_minutes WHERE t < ?").run(now / 1000 - 40 * 86_400); this.db.prepare("DELETE FROM feed_ages WHERE at < ?").run(new Date(now - 40 * 86_400_000).toISOString()); this.db.prepare("DELETE FROM feed_log WHERE at < ?").run(new Date(now - 40 * 86_400_000).toISOString()); }
  /** Seconds are enough: [trade time, time received]. null = no price for this instrument today. */
  saveAges(owner: string, at: number, source: Record<string, unknown>, ages: Record<string, [number, number] | null>) { this.db.prepare("INSERT OR IGNORE INTO feed_ages VALUES (?,?,?,?)").run(new Date(at).toISOString(), owner, JSON.stringify(source), JSON.stringify(ages)); }
  log(owner: string | null, origin: Origin, at: number, p: FeedPoll) { this.db.prepare("INSERT INTO feed_log (at,owner,origin,ok,reason,instruments,live,delayed,stale,missing,rejected,oldest_s,ms) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)").run(new Date(at).toISOString(), owner, origin, p.ok ? 1 : 0, p.reason, p.instruments, p.live, p.delayed, p.stale, p.missing, p.rejected, p.oldest_s, p.ms); }
}
/** The usual volume of each candle's own time of day: the median of the same slot on 5 to 10 earlier days. null = not enough days. */
export function usualVolume(b: Bar[]): (number | null)[] {
  const by = new Map<number, number[]>(); return b.map((x) => { const slot = (x.time + 19_800) % 86_400, h = by.get(slot) ?? by.set(slot, []).get(slot)!, w = h.slice(-10).sort((p, q) => p - q); h.push(x.volume); return w.length >= 5 && w[w.length >> 1]! > 0 ? w[w.length >> 1]! : null; });
}
