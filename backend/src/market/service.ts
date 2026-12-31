// The continuous part: runs on the server whether or not anyone is signed in.
//   evening   end-of-day files → adjust → score past ideas → scan → replay
//   session   live quotes each minute, 15-minute scans, BTST scan before the
//             close, position monitoring and alerts
//   always    NSE notices every 5 minutes, broker reads for connected users
// Every task records its result in md_health; a failure is visible there and
// never stops the other tasks.
import type { Config } from "../config.ts";
import type { Store } from "../db.ts";
import type { MarketData } from "../marketdata.ts";
import { log } from "../log.ts";
import { EVIDENCE_RULE, edges, loadUniverse, demergerNear, marketReading, reality, replay, scanBtst, scanDaily, scanIntraday, simulate, type Context, type Edge, type Opportunity, type Outcome, type Stock, type Trade, type Universe } from "./analysis.ts";
import { Book, isPending, type Position } from "./book.ts";
import { BrokerReader } from "./broker.ts";
import { addDays, istDate, istMinutes, isTradingDay, lastCompleteDay, marketOpen, nextSession } from "./calendar.ts";
import { decide, PLAN_LABEL, validUntil, type Decision, type LivePrice, type OpenPosition } from "./decide.ts";
import { mirror, regimeAt, type RegimeId } from "./engines.ts";
import { ingest, ingestNews } from "./ingest.ts";
import { MODE_RULES } from "./modes.ts";
import { MarketStore } from "./store.ts";
import { approx, dayOf, type Bar, type Side } from "./types.ts";
import { fetchBan, type Fetch } from "./sources.ts";
import { FeedBars, PriceBook, RECENT_MS, TradeosFeed, freshness, parseMinute, type FeedPoll, type MinuteBar } from "./feed.ts";
import { fetchIsins } from "./sources.ts";
import { Intel } from "./intel/engine.ts";
import type { Guard } from "./intel/trader.ts";

interface OppRow { id: string; as_of: string; symbol: string; mode: string; side: string; setup: string; score: number; body: string; status: string; created_at: string; triggered_at: string | null; closed_at: string | null; exit_price: number | null; net_r: number | null }
export interface Listed { opportunity: Opportunity; status: string; decision: Decision; live: LivePrice | null }
const PER_MIN = 85; // the adapter allows 120 a minute per route; the rest is left for charts
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class MarketService {
  readonly ms: MarketStore; readonly book: Book; readonly broker: BrokerReader; readonly intel: Intel; readonly enabled: boolean;
  private readonly cfg: Config; private readonly store: Store; private readonly md: MarketData; private readonly f: Fetch; private readonly now: () => number;
  private u: Universe | null = null; private ctx: Context | null = null; private edge = new Map<string, Edge>(); private readonly prices = new PriceBook(); private readonly bars: FeedBars; private readonly tos: TradeosFeed | null; private down = ""; private now15: { at: number; ctx: Context } | null = null; private ownerMemo: { at: number; id: string | null } | null = null; private turn = 0; private readonly fill = new Map<string, string>();
  private lastChange = 0; private firstPoll = 0; private frozen = false; private timer: NodeJS.Timeout | null = null; private running = new Set<string>(); private last = new Map<string, number>(); private stopped = false; private slot = "";
  constructor(d: { cfg: Config; store: Store; marketdata: MarketData; fetch?: Fetch; feedFetch?: typeof fetch; now?: () => number }) {
    this.cfg = d.cfg; this.store = d.store; this.md = d.marketdata; this.f = d.fetch ?? fetch; this.now = d.now ?? Date.now; this.enabled = d.cfg.BREAKOUT_MARKET_ENABLED; this.bars = new FeedBars(d.store); this.tos = d.cfg.BREAKOUT_TRADEOS_FEED_URL ? new TradeosFeed(d.cfg.BREAKOUT_TRADEOS_FEED_URL, d.feedFetch ?? fetch, d.feedFetch ? 0 : 20) : null;
    this.ms = new MarketStore(d.store); this.book = new Book(d.store, this.now); this.broker = new BrokerReader(d.store, d.cfg.BREAKOUT_SECRET_KEY, d.fetch); this.intel = new Intel(this, d.store, this.now);
  }
  /** Exchange data may not be shown to customers until display rights exist, so the default audience is the operator. */
  allowed(user: { role: string }) { return this.enabled && (this.cfg.BREAKOUT_MARKET_AUDIENCE === "all" || user.role === "admin"); }

  // --- who may see session prices --------------------------------------------------
  /** The one person whose feed this is, "shared" only under a display licence, or null: then nobody has session prices. */
  owner(): string | null { if (this.cfg.BREAKOUT_FEED_SCOPE === "licensed_shared") return "shared"; const t = Date.now(); if (!this.ownerMemo || t - this.ownerMemo.at > 5_000) { const w = this.cfg.BREAKOUT_FEED_OWNER ? this.store.listUsers().find((x) => x.username === this.cfg.BREAKOUT_FEED_OWNER && !x.disabled) : undefined; this.ownerMemo = { at: t, id: w && this.allowed(w) ? w.id : null }; } return this.ownerMemo.id; }
  canLive(userId: string): boolean { const o = this.owner(); return o !== null && (o === "shared" ? userId === "shared" || this.allowedId(userId) : o === userId); }
  /** Whose record an observation made from session prices belongs to. null = everyone with data rights. */
  liveAudience(): string | null { const o = this.owner(); return o === "shared" ? null : o; }
  get feedReady() { return this.owner() !== null && (this.tos !== null || this.md.configured); }
  get origin() { return this.tos ? "TradeOS minute bars" : "OpenAlgo quotes"; }

  /** Trade ideas and plans are a separate permission from market data (see BREAKOUT_PLANS_AUDIENCE). Every idea a person can be shown passes through list, get, results or announce. */
  canPlans(id: string): boolean { const p = this.store.getProfile(id); return Boolean(p && this.allowed(p) && (this.cfg.BREAKOUT_PLANS_AUDIENCE === "all" || p.role === "admin")); }
  allowedId(id: string) { const p = this.store.getProfile(id); return Boolean(p && this.allowed(p)); }
  dailyBars(userId: string, symbol: string) {
    const b = this.allowedId(userId) ? this.u?.stocks.get(symbol)?.prep.b.slice(-250) : undefined; if (!b?.length) return null; const day = dayOf(b.at(-1)!.time);
    return { source: "nse_eod" as const, as_of: day, candles: b.map((x) => ({ time: x.time, open: x.open, high: x.high, low: x.low, close: x.close, volume: Math.round(x.volume) })), data_state: { state: "closed" as const, label: "DAILY CLOSE", detail: `Official NSE closing data for ${day}, adjusted for corporate actions. Not live.`, last_bar_at: null, lag_seconds: null } };
  }

  start() { if (!this.enabled || this.timer) return; try { this.load(); } catch (e) { log.error("market.load", { error: e }); } this.timer = setInterval(() => void this.tick(), 10_000); this.timer.unref(); void this.tick(); }
  stop() { this.stopped = true; if (this.timer) clearInterval(this.timer); this.timer = null; }

  /** Rebuild the in-memory picture from stored data. */
  load() { this.u = loadUniverse(this.ms); this.ctx = this.u ? marketReading(this.u, this.ms) : null; this.intel.reset(); this.edge = new Map((this.store.db.prepare("SELECT body FROM edge_stats").all() as { body: string }[]).map((r) => JSON.parse(r.body) as Edge).map((e) => [e.key, e])); }
  clock() { return new Date(this.now()).toISOString(); } lastLook() { return this.store.getKv("intel:last_cycle") ?? null; }
  /** The first day a new futures position could be opened: today while the market is open, otherwise the next session. */
  private entryDay() { const t = this.now(); return marketOpen(t) ? istDate(t) : nextSession(t); }
  banned(symbol: string): boolean | null { return this.ms.bannedOn(symbol, this.entryDay()); }
  /** NSE publishes the next day's ban list in the evening. One small request at a time until the needed list is stored. */
  async refreshBan(): Promise<string> { const b = await fetchBan(this.f); this.ms.saveBan(b.day, b.symbols); const ban = new Set(b.symbols); for (const s of this.u?.stocks.values() ?? []) s.banned_for = ban.has(s.symbol) ? b.day : null; const d = `Ban list for ${b.day}: ${b.symbols.length} stocks.${b.day < this.entryDay() ? ` The list for ${this.entryDay()} is not published yet.` : ""}`; this.ms.health("nse_fo_ban", "ok", d); return d; }
  universe() { return this.u; } context() { return this.ctx; } edges() { return [...this.edge.values()]; }

  private task(name: string, everyMs: number, run: () => Promise<string | void>) {
    if (this.running.has(name) || this.now() - (this.last.get(name) ?? -Infinity) < everyMs) return; this.running.add(name); this.last.set(name, this.now());
    run().then((d) => { if (d && !this.stopped) this.ms.health(name, "ok", d); }, (e: unknown) => { log.error("market.task", { task: name, error: e }); if (!this.stopped) this.ms.health(name, "error", e instanceof Error ? e.message.slice(0, 200) : "failed"); }).finally(() => this.running.delete(name));
  }
  async tick() {
    if (this.stopped) return; const t = this.now(), day = istDate(t), m = istMinutes(t), open = marketOpen(t);
    this.task("nse_news_reader", 5 * 60_000, async () => { await ingestNews(this.ms, this.f); });
    if (this.u && (this.ms.banDay() ?? "") < this.entryDay()) this.task("nse_fo_ban", 10 * 60_000, () => this.refreshBan());
    if (this.u) this.task("intelligence", open ? (this.tos ? 90_000 : 60_000) : 5 * 60_000, async () => this.intel.cycle());
    const due = ["cash", "index", "fo", "ca"].some((k) => this.ms.latestDay(k) !== lastCompleteDay(t)); if (due || !this.u) this.task("daily_analysis", 20 * 60_000, () => this.daily());
    for (const id of this.broker.users()) this.task(`broker:${id}`, open ? 60_000 : 10 * 60_000, () => this.broker.refresh(id));
    if (!this.feedReady) { this.task("live_prices", 60 * 60_000, async () => { this.ms.health("live_prices", "off", this.tos || this.md.configured ? "A price connection is set up, but no feed owner is named, so its prices are not used." : "No live market-data connection is configured. Intraday, BTST and live checks cannot run."); }); return; }
    if (this.tos && !this.ms.isins().size) { this.task("share_codes", 60 * 60_000, async () => { const r = await fetchIsins(this.f); this.ms.saveIsins(r); return `${r.length} share codes stored.`; }); return; }
    if (!open) { this.task("live_link", 10 * 60_000, async () => { if (this.tos) { const c = await this.tos.connected(this.now()); this.bars.prune(this.now()); this.ms.health("live_prices", c.ok ? "ok" : "error", c.ok ? "TradeOS answers. The market is closed." : c.reason); return; } const p = await this.md.ping(); this.ms.health("live_prices", p.state === "ok" ? "ok" : "error", p.state === "ok" ? "Connection answers. The market is closed." : p.reason); }); this.closeSession(day, m); return; }
    if (!this.u) return;
    // Both read the adapter's quote route, which has one shared rate limit, so they take turns.
    if (!this.running.has("btst_scan")) if (!this.tos || (Math.floor(t / 1000) + 59) % 60 < 20) this.task("live_quotes", this.tos ? 35_000 : 60_000, async () => { await this.pollQuotes(); await this.monitor(); if (this.tos) this.task("intelligence", 30_000, async () => this.intel.cycle()); /* look while the prices are freshest */ });
    const slot = Math.floor((m - 555) / 15); // candle that has just completed
    if (slot >= 2 && (m - 555) % 15 >= (this.tos ? 2 : 1) && m <= 885 && this.slot !== `${day}:${slot}` && !this.running.has("intraday_scan")) { this.slot = `${day}:${slot}`; this.task("intraday_scan", 0, () => this.intraday()); }
    if (m >= 890 && m < 922 && !this.running.has("live_quotes") && !this.fill.size && (!this.tos || this.prices.all(this.owner()!).size > 0)) this.task("btst_scan", 12 * 60_000, () => this.btst(day));
  }

  async daily(): Promise<string> {
    const r = await ingest(this.ms, this.f, { days: this.cfg.BREAKOUT_MARKET_HISTORY_DAYS, derivDays: 25, now: this.now(), pauseMs: this.f === fetch ? 150 : 0 });
    if (this.stopped) return ""; this.load(); if (!this.u || !this.ctx) throw new Error(r.error ?? "Not enough history stored yet.");
    const a = this.ms.adjusted, old = this.ms.invalidatedCount(); const held = [...this.u.stocks.values()].filter((s) => demergerNear(s, s.prep.b.length - 1)).map((s) => s.symbol).sort(), wait = held.length ? ` No ideas for ${held.join(", ")} yet: fewer than 200 sessions since a demerger, or since a split or bonus that has no second official record.` : ""; this.ms.health("price_adjustment", a.review.length ? "error" : "ok", a.review.length ? `Left out until checked: ${a.review.join("; ")}`.slice(0, 400) : `${a.applied} corporate actions applied from NSE files.${old ? ` ${old} earlier results are kept as INVALIDATED and are not used.` : ""}${wait}`);
    this.outcomesDaily(); this.monitorDaily(); this.save(scanDaily(this.u, this.ctx));
    const tr = await replay(this.u, () => sleep(5)); if (this.stopped) return ""; this.saveEdges([...edges(tr), ...edges(this.forwardIntraday())]);
    const done = `${r.loaded} new files. Analysis is for ${this.u.asOf}: ${this.u.stocks.size} stocks, ${tr.length} replayed trades. The F&O list is known for ${this.u.members.size} past sessions; the replay uses only those.`; this.ms.health("daily_analysis", "ok", done); return done;
  }
  private saveEdges(e: Edge[]) { const t = new Date().toISOString(); this.ms.tx(() => { const s = this.store.db.prepare("INSERT OR REPLACE INTO edge_stats VALUES (?,?,?)"); for (const x of e) s.run(x.key, JSON.stringify(x), t); }); this.edge = new Map([...this.edge, ...e.map((x) => [x.key, x] as const)]); }
  /** The first record of an idea is kept as it was; it is never rewritten with hindsight. */
  save(o: Opportunity[]) { const t = new Date(this.now()).toISOString(); this.ms.tx(() => { const s = this.store.db.prepare("INSERT OR IGNORE INTO opportunities (id,as_of,symbol,mode,side,setup,score,body,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,'waiting',?,?)"); for (const x of o) s.run(x.id, x.as_of, x.symbol, x.mode, x.side, x.setup, x.score, JSON.stringify(x), t, t); }); }
  private rows(where: string, ...a: string[]) { return this.store.db.prepare(`SELECT * FROM opportunities WHERE ${where}`).all(...a) as unknown as OppRow[]; }
  private settle(id: string, o: Outcome) {
    const iso = (t: number | null) => (t === null ? null : new Date(t * 1000).toISOString());
    this.store.db.prepare("UPDATE opportunities SET status = ?, updated_at = ?, triggered_at = ?, closed_at = ?, exit_price = ?, net_r = ? WHERE id = ?").run(o.state, new Date(this.now()).toISOString(), iso(o.entryTime), iso(o.exitTime), o.exit, o.netR, id);
  }
  /** Scores recorded ideas with later bars, using exactly the replay's rules. */
  private score(o: Opportunity, s: Stock, bars: Bar[], last?: number): Outcome | null {
    const i = bars.findIndex((b) => b.time === o.bar_time); if (i < 0) return null; const k = o.mode === "intraday" ? 1 : this.ms.adjustment(o.symbol, dayOf(o.bar_time)), f = o.side === "LONG" ? k : -k, L = o.levels; // k: corporate actions since the idea was recorded
    return simulate(o.side === "LONG" ? bars : mirror(bars), i, MODE_RULES[o.mode], { entry: o.entry }, { trigger: f * L.trigger, zone_low: f * (o.side === "LONG" ? L.zone_low : L.zone_high), zone_high: f * (o.side === "LONG" ? L.zone_high : L.zone_low), stop: f * L.stop, target: f * L.target, risk: k * L.risk }, o.side, last, 3, reality(this.u!, s, i));
  }
  private outcomesDaily() { for (const r of this.rows("mode != 'intraday' AND status IN ('waiting','open')")) { const o = JSON.parse(r.body) as Opportunity, s = this.u!.stocks.get(r.symbol) ?? this.u!.past.get(r.symbol), x = s && this.score(o, s, s.prep.b); if (x) this.settle(r.id, x); } }
  private outcomesIntraday(sym: string, bars: Bar[], dayDone: boolean) {
    for (const r of this.rows("mode = 'intraday' AND status IN ('waiting','open') AND symbol = ?", sym)) { const o = JSON.parse(r.body) as Opportunity, day = r.as_of.slice(0, 10); let last = -1; bars.forEach((b, i) => { if (istDate(b.time * 1000) === day && istMinutes(b.time * 1000) < 915) last = i; }); if (last < 0) continue;
      const done = dayDone || istDate(this.now()) > day, m = { ...MODE_RULES.intraday, hold: 99 }, i = bars.findIndex((b) => b.time === o.bar_time); if (i < 0) continue; const f = o.side === "LONG" ? 1 : -1, L = o.levels;
      const x = simulate(o.side === "LONG" ? bars : mirror(bars), i, m, { entry: o.entry }, { ...L, trigger: f * L.trigger, zone_low: f * (f > 0 ? L.zone_low : L.zone_high), zone_high: f * (f > 0 ? L.zone_high : L.zone_low), stop: f * L.stop, target: f * L.target }, o.side, done ? last : Infinity); this.settle(r.id, x); }
  }
  forwardIntraday(): Trade[] { return this.rows("mode = 'intraday' AND net_r IS NOT NULL").map((r) => { const o = JSON.parse(r.body) as Opportunity; return { key: `intraday:${r.side}:${r.setup}`, symbol: r.symbol, time: o.bar_time, regime: o.regime as RegimeId, netR: r.net_r!, grossR: r.net_r!, costR: 0, hold: 1 }; }); }

  // --- session ------------------------------------------------------------------
  private async each<T>(items: T[], f: (x: T) => Promise<void>) { const gap = (4 * 60_000) / PER_MIN; let i = 0; const wait = this.now === Date.now && !this.tos ? gap : 0; /* reading our own record needs no pacing */ await Promise.all([0, 1, 2, 3].map(async (w) => { await sleep((w * wait) / 4); while (i < items.length && !this.stopped) { const t = Date.now(); await f(items[i++]!); await sleep(Math.max(0, wait - (Date.now() - t))); } })); }
  private today() { const d = istDate(this.now()); return this.rows("status = 'waiting' AND as_of >= ? ORDER BY score DESC", addDays(d, -7)).map((r) => JSON.parse(r.body) as Opportunity).filter((o) => Date.parse(validUntil(o)) > this.now() && !this.ms.actionBetween(o.symbol, o.as_of.slice(0, 10), validUntil(o).slice(0, 10))); }
  watch(): string[] { return [...new Set([...this.book.allOpen().map((p) => p.symbol), ...this.today().map((o) => o.symbol)])]; }
  private put(sym: string, ltp: number, volume: number | null, traded: string | null | undefined) { const o = this.owner(), t = this.now(); if (!o) return; const b4 = this.prices.get(o, sym); if (b4 && b4.ltp !== ltp) this.lastChange = t; const at = traded ? Date.parse(traded) : NaN; if (at <= t + 5_000) this.prices.put(o, sym, { ltp, at, seen: t, origin: "openalgo_quote", volume }); else if (!traded) this.prices.putUntimed(o, sym, ltp, volume, t, "openalgo_quote"); }
  /** The day so far, from recorded minutes. null when the record does not start at the open, because the volume would be wrong. */
  private dayBar(sym: string): { open: number; high: number; low: number; ltp: number; volume: number } | null { const o = this.owner(), from = Date.parse(`${istDate(this.now())}T09:15:00+05:30`) / 1000; if (!o) return null; const r = this.store.db.prepare("SELECT MIN(t) a, MAX(t) z, COUNT(*) n, MAX(h) h, MIN(l) l, SUM(v) v FROM feed_minutes WHERE owner = ? AND symbol = ? AND t >= ?").get(o, sym, from) as { a: number | null; z: number; n: number; h: number; l: number; v: number | null }; if (r.a === null || r.a > from + 120 || r.n < (0.97 * (r.z - r.a)) / 60) return null; const g = this.store.db.prepare("SELECT o, c FROM feed_minutes WHERE owner = ? AND symbol = ? AND t = ?"), x = g.get(o, sym, r.a) as { o: number }, y = g.get(o, sym, r.z) as { c: number }; return { open: x.o, high: r.h, low: r.l, ltp: y.c, volume: r.v ?? 0 }; }
  /** One minute of the private TradeOS feed: finished minute bars for every F&O stock and three indices. No broker call is made. */
  async pollTradeos(): Promise<FeedPoll> {
    const o = this.owner()!, u = this.u!, t = this.now(), t0 = performance.now(), isin = this.ms.isins(), r: FeedPoll = { ok: false, reason: "", instruments: 0, live: 0, delayed: 0, stale: 0, missing: 0, rejected: 0, oldest_s: null, ms: 0 }, ages: Record<string, [number, number] | null> = {};
    const end = () => { this.bars.saveAges(o, t, this.tos!.source, ages); r.ms = Math.round(performance.now() - t0); this.down = r.ok ? "" : r.reason; this.bars.log(o, "tradeos_1m", t, r); this.ms.health("live_prices", r.ok ? "ok" : "error", `${r.ok ? `From TradeOS's minute bars: ${r.live} live, ${r.delayed} delayed, ${r.stale} stale, ${r.missing} missing, ${r.rejected} refused of ${r.instruments}.` : r.reason}`); return r; };
    if (this.tos!.resting(t)) { this.tos!.source = { asked: false }; r.reason = "Breakout is leaving TradeOS alone for a few minutes after failed or slow answers."; return end(); }
    const c = await this.tos!.connected(t); if (!c.ok) { r.reason = c.reason; return end(); }
    const list = [["NIFTY", "NSE_INDEX|Nifty 50", u.nifty.at(-1)?.close], ["BANKNIFTY", "NSE_INDEX|Nifty Bank", undefined], ["INDIAVIX", "NSE_INDEX|India VIX", undefined], ...[...u.stocks.values()].map((s) => [s.symbol, isin.has(s.symbol) ? `NSE_EQ|${isin.get(s.symbol)}` : "", this.ms.actionBetween(s.symbol, u.asOf, istDate(t)) ? undefined : s.prep.b.at(-1)!.close])] as [string, string, number | undefined][], open = Date.parse(`${istDate(t)}T09:15:00+05:30`) / 1000;
    for (const [sym, key, prev] of list) {
      if (this.stopped) break; r.instruments++; ages[sym] = null; if (!key) { r.missing++; continue; } if (this.tos!.resting(t)) { r.reason = "TradeOS stopped answering during the read."; break; }
      const last = Math.max(open - 60, this.bars.lastMinute(o, sym) ?? 0), want = Math.max(3, Math.ceil(t / 60_000 - last / 60) + 1), n = Math.min(5, want); if (want > n) this.fill.set(sym, key); const raw = await this.tos!.bars(key, n, t); if (!raw) { r.missing++; continue; }
      const good = []; for (const x of raw) { const b = parseMinute(x, this.now(), prev ?? null); if (typeof b === "string") r.rejected++; else if (b.open_at / 1000 >= open) good.push(b); } this.bars.save(o, sym, good);
      const z = good.sort((a, b) => a.open_at - b.open_at).at(-1); if (z) { if (this.prices.get(o, sym)?.ltp !== z.close) this.lastChange = this.now(); this.prices.put(o, sym, { ltp: z.close, at: z.traded_at, seen: this.now(), origin: "tradeos_1m", volume: z.volume, prev: prev ?? null }); }
      const p = this.prices.get(o, sym); if (!p) { r.missing++; continue; } ages[sym] = [Math.round(p.at / 1000), Math.round((p.seen ?? p.at) / 1000)]; r[freshness(p, this.now())]++; const age = Math.round((this.now() - p.at) / 1000); r.oldest_s = Math.max(r.oldest_s ?? 0, age);
    }
    const usable = r.live + r.delayed; r.ok = !r.reason && usable >= r.instruments / 2; if (!r.ok && !r.reason) r.reason = `Only ${usable} of ${r.instruments} prices are recent, so none is used as current.`;
    const n = this.prices.get(o, "NIFTY"), pn = u.nifty.at(-1)?.close; if (r.ok && n && pn) this.intel.index = { ltp: n.ltp, prev: pn, at: n.at }; end(); if (r.ok) await this.backfill(o, open, 20); this.refreshNow(); return r;
  }
  /** Earlier minutes of today, a few stocks per round, after the current prices are in. A whole day is a slow answer for TradeOS, so it is never asked for in bulk. */
  private async backfill(o: string, open: number, max: number) {
    for (const [sym, key] of [...this.fill].slice(0, max)) { const t = this.now(); if (this.stopped || this.tos!.resting(t)) return; const raw = await this.tos!.bars(key, Math.min(400, Math.ceil(t / 60_000 - open / 60) + 1), t); if (!raw) return; const prev = this.u!.stocks.get(sym)?.prep.b.at(-1)!.close ?? null; this.bars.save(o, sym, raw.map((x) => parseMinute(x, this.now(), this.ms.actionBetween(sym, this.u!.asOf, istDate(t)) ? null : prev)).filter((b) => typeof b !== "string" && b.open_at / 1000 >= open) as MinuteBar[]); this.fill.delete(sym); }
  }
  /** The evening calculation run again on today's prices, for description only: regime, breadth, relative strength and sectors. Needs 70% of the stocks. */
  private refreshNow() {
    const o = this.owner(), u = this.u, t = this.now(), day = istDate(t); this.now15 = null; if (!o || !u || day <= u.asOf || this.down) return; const time = Date.parse(`${day}T00:00:00Z`) / 1000, fresh = (s: string) => { const p = this.prices.get(o, s); return p && t - p.at <= 5 * 60_000 ? p : null; }, n = fresh("NIFTY"); if (!n) return;
    const bar = (sym: string, p: number): Bar => { const d = this.dayBar(sym); return { time, open: d?.open ?? p, high: d?.high ?? p, low: d?.low ?? p, close: p, volume: d?.volume ?? 0 }; }, stocks = new Map<string, Stock>(); let above = 0;
    for (const s of u.stocks.values()) { const p = fresh(s.symbol); if (!p || this.ms.actionBetween(s.symbol, u.asOf, day)) continue; const b = [...s.prep.b.slice(-260), bar(s.symbol, p.ltp)]; stocks.set(s.symbol, { ...s, prep: { ...s.prep, b } }); const w = b.slice(-50); if (w.length === 50 && p.ltp > w.reduce((a, x) => a + x.close, 0) / 50) above++; }
    if (stocks.size < 0.7 * u.stocks.size) return; const nifty = [...u.nifty, bar("NIFTY", n.ltp)], v = fresh("INDIAVIX"), vix = v ? [...u.vix, { time, open: v.ltp, high: v.ltp, low: v.ltp, close: v.ltp, volume: 0 }] : u.vix;
    this.now15 = { at: t, ctx: marketReading({ ...u, asOf: day, nifty, vix, stocks, regimes: new Map([...u.regimes, [time, regimeAt(nifty, nifty.length - 1, vix.map((x) => x.close), (100 * above) / stocks.size)]]) }, this.ms) };
  }
  /** Today's context so far, for the feed's owner. null = only the last close is known. */
  contextNow(userId?: string): { at: number; ctx: Context } | null { return this.now15 && !this.down && !this.frozen && this.now() - this.now15.at < 5 * 60_000 && (userId === undefined || this.canLive(userId)) ? this.now15 : null; }
  async pollQuotes() {
    if (this.tos) { await this.pollTradeos(); return; }
    try { const r = await this.md.quote("system", { exchange: "NSE_INDEX", symbol: "NIFTY" }); const o = this.owner(), was = this.lastChange; if (o && r.state === "ok" && r.data.ltp && r.data.prev_close) { this.put("NIFTY", r.data.ltp, r.data.volume, r.data.traded_at); this.lastChange = was; const x = this.prices.get(o, "NIFTY"); if (x) this.intel.index = { ltp: x.ltp, prev: r.data.prev_close, at: x.at }; } } catch { /* the index is context only; the stock poll below reports feed problems */ }
    // Positions first, then ideas in turn, inside the share of the broker's limit that Breakout allows itself.
    const every = this.watch(), held = new Set(this.book.allOpen().filter((p) => this.canLive(p.user_id)).map((p) => p.symbol)), first = every.filter((s) => held.has(s)), rest = every.filter((s) => !held.has(s)), room = Math.max(5, Math.floor(this.cfg.BREAKOUT_QUOTES_PER_30MIN / 30) - 1), k = Math.max(0, Math.min(rest.length, room - first.length)), w = [...first.slice(0, room), ...Array.from({ length: k }, (_, i) => rest[(this.turn + i) % rest.length]!)]; this.turn = rest.length ? (this.turn + k) % rest.length : 0;
    if (!w.length) { this.ms.health("live_prices", "ok", "Connected; nothing to watch yet."); return; } let ok = 0, idle = 0, why = ""; if (!this.firstPoll) this.firstPoll = this.lastChange = this.now();
    await this.each(w, async (symbol) => { const r = await this.md.quote("system", { exchange: "NSE", symbol }); if (r.state !== "ok") { why = r.reason; return; } if (!r.data.volume) { idle++; return; } ok++; this.put(symbol, r.data.ltp!, r.data.volume, r.data.traded_at); });
    // A second guard for the whole feed: if no price at all moves for five minutes the feed is stuck, whatever its timestamps say.
    this.frozen = ok >= 5 && this.now() - this.lastChange > 5 * 60_000;
    this.ms.health("live_prices", this.frozen || ok < w.length / 2 ? "error" : "ok", this.frozen ? "Prices have not moved for five minutes. They are not treated as live." : ok < w.length / 2 ? why || `${idle} of ${w.length} stocks show no trading today.` : `${ok} of ${w.length} watched stocks updated.`);
  }
  /** The latest price this person may see, or null. Its age is the trade's age; callers decide with freshness(). */
  livePrice(userId: string, sym: string): LivePrice | null { const o = this.owner(); return this.frozen || this.down || !o || !this.canLive(userId) ? null : this.prices.get(o, sym); }
  async intraday(): Promise<string> {
    const u = this.u!, ctx = this.ctx!, t = this.now(), to = istDate(t), from = addDays(to, -9); let n = 0, bad = 0, found = 0;
    // Unadjusted candles on both sides of a split cannot be compared.
    await this.each([...u.stocks.values()].filter((s) => !this.ms.actionBetween(s.symbol, from, to)), async (s) => {
      const raw = await this.candles(s.symbol, from, to); if (!raw) { bad++; return; }
      const bars = raw.filter((c) => (c.time + 900) * 1000 <= this.now()); if (!bars.length || istDate(bars.at(-1)!.time * 1000) !== to || this.now() / 1000 - bars.at(-1)!.time > 2700) { bad++; return; }
      n++; this.intel.intraday(s, bars); this.outcomesIntraday(s.symbol, bars, false); if (istMinutes(this.now()) > 870) return; const o = scanIntraday(s, bars, ctx); found += o.length; this.save(o);
    });
    if (n < u.stocks.size / 2) throw new Error(`Only ${n} of ${u.stocks.size} stocks had fresh 15-minute candles.`); return `${n} stocks read, ${bad} without fresh candles, ${found} setups on the latest candle.`;
  }
  /** 15-minute candles from whichever source is in use. From TradeOS they come from Breakout's own record, so the first days have too few. */
  private async candles(symbol: string, from: string, to: string): Promise<Bar[] | null> { if (this.tos) { const b = this.bars.slots(this.owner()!, symbol, this.now()); return b.length && b.at(-1)!.complete ? b.filter((x) => x.complete) : null; } const r = await this.md.history("system", { exchange: "NSE", symbol, interval: "15minute", from, to }); return r.state === "ok" ? r.data.candles : null; }
  async btst(day: string): Promise<string> {
    const u = this.u!, ctx = this.ctx!; let n = 0, found = 0;
    await this.each([...u.stocks.values()].filter((s) => !this.ms.actionBetween(s.symbol, u.asOf, day)), async (s) => { let q: { ltp: number | null; open: number | null; high: number | null; low: number | null; volume: number | null }; if (this.tos) { const d = this.dayBar(s.symbol), p = this.livePrice(this.owner()!, s.symbol); if (!d || !p || this.now() - p.at > RECENT_MS) return; q = d; } else { const r = await this.md.quote("system", { exchange: "NSE", symbol: s.symbol }); if (r.state !== "ok") return; q = r.data; this.put(s.symbol, q.ltp!, q.volume, r.data.traded_at); } if (!q.ltp || !q.open || !q.high || !q.low || !q.volume) return; n++; if (this.frozen) return; const o = scanBtst(s, { open: q.open, high: q.high, low: q.low, ltp: q.ltp, volume: q.volume }, day, ctx); found += o.length; this.save(o); });
    await this.monitor(); if (n < u.stocks.size / 2) throw new Error(`Only ${n} of ${u.stocks.size} stocks had a usable quote.`); return `${n} stocks read, ${found} BTST/STBT setups.`;
  }
  /** After 15:30: finish the day's intraday ideas, once. */
  private closeSession(day: string, m: number) {
    if (!isTradingDay(day) || m < 935) return; const left = [...new Set(this.rows("mode = 'intraday' AND status IN ('waiting','open')").map((r) => r.symbol))]; if (!left.length) return;
    this.task("intraday_results", 30 * 60_000, async () => { await this.each(left, async (symbol) => { const b = await this.candles(symbol, addDays(day, -9), day); if (b) this.outcomesIntraday(symbol, b, true); }); this.saveEdges(edges(this.forwardIntraday())); return `Results recorded for ${left.length} stocks.`; });
  }

  // --- positions and alerts -------------------------------------------------------
  async monitor() {
    const t = this.now(), late = istMinutes(t) >= 915;
    for (const p of this.book.allOpen()) {
      const q = this.livePrice(p.user_id, p.symbol); if (!q || t - q.at > RECENT_MS || this.actionSince(p)) continue; const f = p.side === "LONG" ? 1 : -1, at = new Date(q.at).toISOString();
      if (isPending(p)) { this.book.fill(p, q.ltp, at); this.book.alert(p.user_id, `${p.id}:fill`, `Paper trade filled: ${p.symbol}`, `Simulated ${p.side} ${p.qty} at ${q.ltp}. No real order exists.`, 3, ["paper"]); continue; }
      this.book.price(p, q.ltp, at); if (f * (q.ltp - p.stop) <= 0) this.hit(p, "stop", q.ltp, "live price"); else if (f * (q.ltp - p.target) >= 0) this.hit(p, "target", q.ltp, "live price");
      else if (late && (p.mode === "intraday" || (p.mode === "btst" && istDate(Date.parse(p.opened_at)) < istDate(t)))) this.hit(p, "time", q.ltp, "live price"); else if (f * (q.ltp - p.stop) < 0.25 * Math.abs(p.entry - p.stop)) this.book.alert(p.user_id, `${p.id}:near:${istDate(t)}`, `${p.symbol} is close to your stop`, `Price ${q.ltp}, stop ${p.stop}. ${NOTE}`, 4, ["near_stop"]);
    }
    this.announce();
  }
  private hit(p: Position, what: "stop" | "target" | "time", px: number, basis: string) {
    const name = what === "stop" ? "stop" : what === "target" ? "target" : "exit time";
    if (p.kind === "paper") { this.book.close(p, px, what); this.book.alert(p.user_id, `${p.id}:${what}`, `Paper trade closed at ${name}: ${p.symbol}`, `Simulated exit at ${px} (${basis}). No real order exists.`, 3, ["paper", what]); }
    else this.book.alert(p.user_id, `${p.id}:${what}:${p.stop}:${p.target}`, `${p.symbol} reached your ${name}`, `Price ${px} (${basis}), ${what === "time" ? "15:15 IST" : `${name} ${what === "stop" ? p.stop : p.target}`}. ${NOTE}`, 5, [what]);
  }
  /** A position opened before a split is in old prices. Its stop cannot be compared until the trader updates it. */
  private actionSince(p: Position): boolean {
    const day = istDate(Date.parse(p.opened_at)); if (!this.ms.actionBetween(p.symbol, day, istDate(this.now()))) return false;
    this.book.alert(p.user_id, `${p.id}:action`, `${p.symbol}: update this position`, `A split, bonus or similar action changed what one share is after you recorded this. Stop and target checks are paused. Close this record and add it again with the new quantity, entry, stop and target. ${NOTE}`, 5, ["corporate_action"]); return true;
  }
  /** What kind of prices are on screen. End-of-day data is never called live, and nothing that needs a live feed is offered without one. */
  dataState(userId?: string) {
    const eod = this.ms.latestDay("cash"), h = this.ms.healthAll(), at = (k: string) => h.find((x) => x.source === k), live = at("live_prices");
    const mine = this.feedReady && (userId === undefined || this.canLive(userId)), o = this.owner(), t = this.now(), all = o && mine ? [...this.prices.all(o).values()] : [], cur = all.filter((p) => freshness(p, t) !== "stale"), now = cur.filter((p) => freshness(p, t) === "live").length;
    const starting = mine && marketOpen(t) && !all.length; // set up, but no price has arrived yet: nothing may be called live
    const state = !mine || !live || live.state === "off" ? "not_connected" as const : live.state === "error" || starting || (marketOpen(t) && all.length > 0 && !cur.length && !all.some((p) => t - (p.seen ?? 0) < 90_000)) /* read a moment ago but past two minutes old is a delay, not a fault */ ? "problem" as const : !marketOpen(t) ? "connected_market_closed" as const : all.length > 0 && (!cur.length || now < cur.length / 2) ? "delayed" as const : "live" as const, ages = all.filter((p) => t - (p.seen ?? 0) < 90_000).map((p) => t - p.at).sort((a, b) => a - b);
    return { source: "NSE end-of-day files", latest_close: eod, stale: eod !== lastCompleteDay(this.now()), last_refresh: at("nse_cash_eod")?.last_ok_at ?? null, live: state, starting, origin: mine ? this.origin : null, typical_age_s: ages.length ? Math.round(ages[ages.length >> 1]! / 1000) : null, today: this.contextNow(userId) ? new Date(this.now15!.at).toISOString() : null, intraday_btst: mine, stop_checks: mine ? "live" as const : "evening" as const };
  }
  /** With end-of-day data only: fills pending paper trades at the next open and checks each day's range. */
  private monitorDaily() {
    for (const p of this.book.allOpen()) {
      const s = this.u!.stocks.get(p.symbol); if (!s || this.actionSince(p)) continue; const b = s.prep.b, z = b.at(-1)!, f = p.side === "LONG" ? 1 : -1, opened = istDate(Date.parse(p.opened_at)), at = `${dayOf(z.time)}T10:00:00.000Z`; let q = p, from = opened;
      if (isPending(p)) { const x = b.find((k) => dayOf(k.time) > opened || (dayOf(k.time) === opened && istMinutes(Date.parse(p.opened_at)) < 555)); if (!x) continue; if (f * (x.open - p.stop) <= 0 || f * (x.open - p.target) >= 0) { this.book.cancel(p, "Opened outside the plan"); continue; } const day = dayOf(x.time); this.book.fill(p, x.open, `${day}T03:45:00.000Z`); q = this.book.get(p.user_id, p.id)!; from = addDays(day, -1); }
      this.book.price(q, z.close, at);
      for (const x of b) { if (dayOf(x.time) <= from) continue; const st = f > 0 ? x.low <= q.stop : x.high >= q.stop, tg = f > 0 ? x.high >= q.target : x.low <= q.target; if (!st && !tg) continue; const lv = st ? q.stop : q.target, px = st ? (f * (x.open - lv) < 0 ? x.open : lv) : f * (x.open - lv) > 0 ? x.open : lv; this.hit(q, st ? "stop" : "target", px, `end-of-day data for ${dayOf(x.time)}`); break; }
    }
  }
  /** Tells a trader once when an idea passes all of THEIR live checks. */
  private announce() {
    const day = istDate(this.now()), opps = this.today().slice(0, 60);
    for (const w of this.store.listUsers()) { if (w.disabled || !this.canPlans(w.id)) continue; const risk = this.book.risk(w.id); if (!risk.opportunity_alerts || risk.capital === null) continue; const guard = this.intel.trader(w.id).guard; if (guard.state !== "ok") continue; let n = (this.store.db.prepare("SELECT COUNT(*) n FROM alerts WHERE user_id = ? AND id LIKE ?").get(w.id, `bo:${w.id}:idea:${day}%`) as { n: number }).n;
      for (const o of opps) { if (n >= 10) break; const d = this.decideFor(w.id, o, "manual", guard); if (d.verdict !== "TAKE" && d.verdict !== "SHADOW") continue; const q = d.plan; if (this.book.alert(w.id, `idea:${day}:${o.id}`, `${d.verdict}: ${o.symbol} ${o.side} (${q.mode_label})`, `${PLAN_LABEL}. Entry about ${approx(q.entry_low)}–${approx(q.entry_high)}, stop about ${approx(q.stop)}, target about ${approx(q.target)}, reward/risk after estimated costs about ${q.net_rr}. ${d.verdict === "SHADOW" ? "Unproven rule: tracked, not recommended. " : ""}${NOTE}`, 4, ["idea", d.verdict.toLowerCase()])) n++; } }
  }

  // --- answers for one user ---------------------------------------------------------
  openPositions(u: string, kind: "manual" | "paper"): OpenPosition[] {
    const sec = (s: string) => this.u?.stocks.get(s)?.sector ?? null, own = this.book.open(u).filter((p) => p.kind === kind).map((p) => ({ symbol: p.symbol, side: p.side, qty: p.qty, entry: p.entry, mode: MODE_RULES[p.mode].label, sector: sec(p.symbol) })); if (kind === "paper") return own;
    const b = this.broker.view(u); const seen = new Set(own.map((p) => p.symbol)); // last known broker positions count even when stale: assuming none would be the unsafe side
    return [...own, ...(b.account?.positions ?? []).filter((p) => p.qty !== 0).map((p) => ({ symbol: p.symbol.replace(/\d{2}[A-Z]{3}\d{2}.*$/, ""), side: (p.qty > 0 ? "LONG" : "SHORT") as Side, qty: Math.abs(p.qty), entry: p.avg_price ?? p.ltp ?? 0, mode: "broker", sector: sec(p.symbol) })).filter((p) => !seen.has(p.symbol))];
  }
  decideFor(userId: string, o: Opportunity, kind: "manual" | "paper" = "manual", guard: Guard | undefined = kind === "manual" ? this.intel.trader(userId).guard : undefined): Decision {
    const t = this.now(), want = lastCompleteDay(t), have = this.u?.asOf ?? "none", fresh = have === want, horizon = addDays(istDate(t), Math.ceil(MODE_RULES[o.mode].hold * 1.5));
    return decide(o, { risk: this.book.risk(userId), positions: this.openPositions(userId, kind), realizedToday: this.book.realizedToday(userId, kind, istDate(t)), live: this.livePrice(userId, o.symbol), liveReason: !this.feedReady || !this.canLive(userId) ? "No live price connection. Breakout cannot confirm the entry." : !marketOpen(t) ? "No live price while the market is closed." : this.down || this.frozen ? "The price feed has a problem, so its prices are not used." : "No live price has arrived for this stock.", dailyFresh: fresh, dailyNote: fresh ? `Uses official NSE data for ${have}.` : `Data is for ${have}; the latest session is ${want}.`, events: this.ms.upcoming(o.symbol, istDate(t), horizon), edge: this.edge.get(`${o.mode}:${o.side}:${o.setup}`) ?? null, now: t, takeLocked: this.cfg.BREAKOUT_TAKE_LOCKED, guard, ban: { day: this.entryDay(), banned: this.banned(o.symbol) }, trading: this.trading(o.symbol) });
  }
  /** What the cost estimate needs from the share's own history: median turnover of 20 sessions, and the overnight gap exceeded on 1 night in 20 over a year. */
  private trading(symbol: string) { const s = this.u?.stocks.get(symbol), b = s?.prep.b ?? [], g: number[] = []; for (let i = Math.max(1, b.length - 250); i < b.length; i++) g.push(Math.abs(b[i]!.open / b[i - 1]!.close - 1) * 100); g.sort((x, y) => x - y); return { turnover: this.book.turnover(symbol), gap95: g.length >= 100 ? Math.round(g[Math.floor(g.length * 0.95)]! * 100) / 100 : null }; }
  /** One idea per stock, side and mode: the newest. Older ones stay on record and are still scored. */
  list(userId: string, guard: Guard = this.intel.trader(userId).guard): Listed[] { if (!this.u || !this.canPlans(userId)) return []; const see = this.canLive(userId), all = this.today().filter((o) => see || (o.mode !== "intraday" && o.mode !== "btst")), key = (o: Opportunity) => `${o.symbol}:${o.side}:${o.mode}`, newest = new Map<string, string>(); for (const o of all) if ((newest.get(key(o)) ?? "") < o.as_of) newest.set(key(o), o.as_of); return all.filter((o) => newest.get(key(o)) === o.as_of).map((o) => ({ opportunity: o, status: "waiting", decision: this.decideFor(userId, o, "manual", guard), live: this.livePrice(userId, o.symbol) })); }
  get(userId: string, id: string): Listed | null { const r = this.rows("id = ?", id)[0]; if (!r || !this.canPlans(userId)) return null; const o = JSON.parse(r.body) as Opportunity; if ((o.mode === "intraday" || o.mode === "btst") && !this.canLive(userId)) return null; return { opportunity: o, status: r.status, decision: this.decideFor(userId, o), live: this.livePrice(userId, o.symbol) }; }
  results(userId: string) { if (!this.canPlans(userId)) return { rule: "", edges: [], forward: [], recent: [] }; const own = this.canLive(userId) ? "1" : "mode NOT IN ('intraday','btst')", r = this.store.db.prepare(`SELECT mode, side, setup, status, COUNT(*) n, AVG(net_r) net_r, SUM(net_r > 0) wins FROM opportunities WHERE ${own} GROUP BY mode, side, setup, status`).all(); return { rule: EVIDENCE_RULE, edges: this.edges(), forward: r, recent: this.store.db.prepare(`SELECT id, as_of, symbol, mode, side, setup, score, status, triggered_at, closed_at, exit_price, net_r FROM opportunities WHERE net_r IS NOT NULL AND ${own} ORDER BY closed_at DESC LIMIT 100`).all() }; }
}
const NOTE = "Breakout has not placed or changed any order.";
