// Storage for market data and the trader book. Every user_id query is scoped.
import type { Store } from "../db.ts";
import type { CashRow, DerivRow, EventRow, InstrumentRow, Rename } from "./sources.ts";
import { SUPPLEMENT, factorFor, parsePurpose, type Action, type Factor } from "./actions.ts";
import { dayOf, type Bar } from "./types.ts";

const now = () => new Date().toISOString();
const T = (d: string) => Date.parse(`${d}T00:00:00Z`) / 1000;
/** `demergers`: bar positions of a demerger, or of a split, bonus or rights issue without a second official record. Neither is trusted, see analysis.ts.
 *  `dividends`: rupees a share, on the same scale as the bars. `ended`: no trading on the latest stored day. */
export interface Series { symbol: string; bars: Bar[]; turnover: number[]; demergers: number[]; dividends: { i: number; amount: number }[]; ended: boolean }
export interface Member { expiry: string | null }
export interface DerivView extends DerivRow { date: string }
export interface ActionRow extends Action { confirmed: number; source: string; kind: string | null; price_factor: number | null; volume_factor: number | null; status: string | null; method: string | null; second_record: string | null }
export class MarketStore {
  private dirty = true; // the first read in every process rebuilds the adjusted series
  readonly db: Store["db"]; readonly store: Store;
  constructor(store: Store) { this.store = store; this.db = store.db; }
  private renames: Rename[] = [];
  /** Today's name for a share that NSE listed as `symbol` on `day`. */
  current(symbol: string, day: string): string { for (const r of this.renames) if (r.date > day && r.from === symbol) symbol = r.to; return symbol; }
  /** Remembers NSE's symbol changes and carries stored history to the new name. Returns how many stocks gained history. */
  useRenames(all: Rename[]): number {
    this.renames = all; let n = 0; const has = this.db.prepare("SELECT 1 FROM md_bars WHERE symbol = ? AND date < ? LIMIT 1"), known = this.tracked();
    this.tx(() => { for (const r of all) { if (!known.has(r.to) || !has.get(r.from, r.date)) continue; let c = 0;
      for (const [table, col, cols] of [["md_bars", "date", "date,o,h,l,c,prev,v,turnover,deliv"], ["md_derivs", "date", "date,fut_close,fut_oi,fut_oi_chg,fut_expiry,lot,opt_expiry,pcr,max_pain,call_wall,put_wall,atm_iv"], ["md_actions", "ex_date", "ex_date,purpose,confirmed,source,updated_at"], ["md_members", "date", "date,expiry"], ["md_bans", "date", "date"]] as const) c += Number(this.db.prepare(`INSERT OR IGNORE INTO ${table} (symbol,${cols}) SELECT ?,${cols} FROM ${table} WHERE symbol = ? AND ${col} < ?`).run(r.to, r.from, r.date).changes);
      this.db.prepare("UPDATE book_positions SET symbol = ? WHERE symbol = ? AND closed_at IS NULL AND opened_at < ?").run(r.to, r.from, r.date);
      for (const table of ["md_members", "md_bans"]) this.db.prepare(`DELETE FROM ${table} WHERE symbol = ? AND date < ?`).run(r.from, r.date);
      if (c) { n++; this.dirty = true; } } }); return n;
  }
  tx<R>(f: () => R): R { this.db.exec("BEGIN"); try { const r = f(); this.db.exec("COMMIT"); return r; } catch (e) { this.db.exec("ROLLBACK"); throw e; } }
  hasFile(name: string) { return Boolean(this.db.prepare("SELECT 1 FROM md_files WHERE name = ?").get(name)); }
  private file(name: string, day: string, kind: string, rows: number) { this.db.prepare("INSERT OR REPLACE INTO md_files VALUES (?,?,?,?,?)").run(name, day, kind, rows, now()); }
  markAbsent(name: string, day: string) { this.file(name, day, "absent", 0); }
  latestDay(kind: string): string | null { return (this.db.prepare("SELECT MAX(trade_date) d FROM md_files WHERE kind = ?").get(kind) as { d: string | null }).d; }
  countDays(kind: string): number { return (this.db.prepare("SELECT COUNT(*) n FROM md_files WHERE kind = ?").get(kind) as { n: number }).n; }
  saveCash(day: string, rows: CashRow[], keep: Set<string>) { this.dirty = true; this.tx(() => { const s = this.db.prepare("INSERT OR REPLACE INTO md_bars VALUES (?,?,?,?,?,?,?,?,?,?)"); let n = 0; for (const x of rows) { const r = { ...x, symbol: this.current(x.symbol, day) }; if (!keep.has(r.symbol)) continue; s.run(r.symbol, day, r.o, r.h, r.l, r.c, r.prev, r.v, r.turnover, r.deliv); n++; } this.file(`cash:${day}`, day, "cash", n); }); }
  saveIndex(day: string, rows: { name: string; o: number; h: number; l: number; c: number }[]) { this.dirty = true; this.tx(() => { const s = this.db.prepare("INSERT OR REPLACE INTO md_index VALUES (?,?,?,?,?,?)"); for (const r of rows) s.run(r.name, day, r.o, r.h, r.l, r.c); this.file(`index:${day}`, day, "index", rows.length); }); }
  saveDerivs(day: string, rows: DerivRow[]) { this.tx(() => { const s = this.db.prepare("INSERT OR REPLACE INTO md_derivs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)"); const m = this.db.prepare("INSERT OR REPLACE INTO md_members VALUES (?,?,?)"); this.dirty = true;
    for (const x of rows) { const r = { ...x, symbol: this.current(x.symbol, day) }; if (r.fut_expiry) m.run(r.symbol, day, r.fut_expiry); s.run(r.symbol, day, r.fut_close, r.fut_oi, r.fut_oi_chg, r.fut_expiry, r.lot, r.opt_expiry, r.pcr, r.max_pain, r.call_wall, r.put_wall, r.atm_iv); } this.file(`fo:${day}`, day, "fo", rows.length); }); }
  saveInstruments(rows: InstrumentRow[]) { this.tx(() => { const s = this.db.prepare("INSERT INTO md_instruments (symbol,name,sector,lot,updated_at) VALUES (?,?,?,?,?) ON CONFLICT(symbol) DO UPDATE SET name=excluded.name, sector=excluded.sector, lot=excluded.lot, updated_at=excluded.updated_at"); const t = now(); for (const r of rows) s.run(r.symbol, r.name, r.sector, r.lot, t); }); }
  saveBan(day: string, symbols: string[]) { this.tx(() => { this.db.prepare("UPDATE md_instruments SET banned_for = NULL").run(); const s = this.db.prepare("UPDATE md_instruments SET banned_for = ? WHERE symbol = ?"); const h = this.db.prepare("INSERT OR IGNORE INTO md_bans VALUES (?,?)"); for (const x of symbols) { s.run(day, x); h.run(x, day); } this.db.prepare("INSERT INTO kv (key,value,updated_at) VALUES ('nse:ban_day',?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").run(day, now()); }); }
  /** The trading day the newest stored ban list is for. */
  banDay(): string | null { return (this.db.prepare("SELECT value v FROM kv WHERE key = 'nse:ban_day'").get() as { v: string } | undefined)?.v ?? null; }
  /** Is the share banned on that day? null = that day's list is not stored, which is not the same as "no". */
  bannedOn(symbol: string, day: string): boolean | null { const d = this.banDay(); if (this.db.prepare("SELECT 1 FROM md_bans WHERE symbol = ? AND date = ?").get(symbol, day)) return true; return d === day || Boolean(this.db.prepare("SELECT 1 FROM md_bans WHERE date = ? LIMIT 1").get(day)) ? false : null; }
  /** Every share whose prices are kept: today's F&O list and those that left it. */
  tracked(): Set<string> { return new Set([...this.instruments().map((i) => i.symbol), ...(this.db.prepare("SELECT DISTINCT symbol FROM md_members").all() as { symbol: string }[]).map((r) => r.symbol)]); }
  /** Day → shares with a listed future that day. A day that is not here is unknown, not empty. */
  members(): Map<string, Map<string, Member>> { const m = new Map<string, Map<string, Member>>(); for (const r of this.db.prepare("SELECT date, symbol, expiry FROM md_members ORDER BY date").iterate() as Iterable<{ date: string; symbol: string; expiry: string | null }>) (m.get(r.date) ?? m.set(r.date, new Map()).get(r.date)!).set(r.symbol, { expiry: r.expiry }); return m; }
  bans(): Set<string> { return new Set((this.db.prepare("SELECT symbol, date FROM md_bans").all() as { symbol: string; date: string }[]).map((r) => `${r.symbol}|${r.date}`)); }
  instruments(): { symbol: string; name: string; sector: string | null; lot: number | null; banned_for: string | null; updated_at: string }[] { return this.db.prepare("SELECT * FROM md_instruments ORDER BY symbol").all() as never; }
  saveEvents(rows: EventRow[]) {
    const norm = (s: string) => s.toUpperCase().replace(/\b(LIMITED|LTD|THE|COMPANY|CO|CORPORATION|CORP)\b|[^A-Z0-9]/g, ""); const by = new Map(this.instruments().map((i) => [norm(i.name), i.symbol]));
    const s = this.db.prepare("INSERT OR IGNORE INTO md_events VALUES (?,?,?,?,?,?,?,?,?)"); let n = 0; const t = now(); this.tx(() => { for (const r of rows) n += Number(s.run(r.id, r.kind, by.get(norm(r.company)) ?? null, r.title, r.detail, r.url, r.event_date, r.published_at, t).changes); }); return n;
  }
  events(symbol: string | null, limit = 40) { return (symbol ? this.db.prepare("SELECT * FROM md_events WHERE symbol = ? ORDER BY published_at DESC LIMIT ?").all(symbol, limit) : this.db.prepare("SELECT * FROM md_events WHERE symbol IS NOT NULL ORDER BY published_at DESC LIMIT ?").all(limit)) as { id: string; kind: string; symbol: string | null; title: string; detail: string; url: string; event_date: string | null; published_at: string | null }[]; }
  upcoming(symbol: string, from: string, to: string) { return this.db.prepare("SELECT kind, title, detail, event_date FROM md_events WHERE symbol = ? AND event_date BETWEEN ? AND ? AND kind != 'announcement'").all(symbol, from, to) as { kind: string; title: string; detail: string; event_date: string }[]; }
  health(source: string, state: "ok" | "error" | "waiting" | "off", detail: string) { const t = now(); this.db.prepare("INSERT INTO md_health VALUES (?,?,?,?,?) ON CONFLICT(source) DO UPDATE SET state=excluded.state, detail=excluded.detail, last_ok_at=COALESCE(excluded.last_ok_at, last_ok_at), last_attempt_at=excluded.last_attempt_at").run(source, state, detail, state === "ok" ? t : null, t); }
  healthAll() { return this.db.prepare("SELECT * FROM md_health ORDER BY source").all() as { source: string; state: string; detail: string | null; last_ok_at: string | null; last_attempt_at: string }[]; }

  /** `day` is the file's own date: an action listed in its ex-date's file is confirmed. */
  saveActions(day: string, rows: Action[], keep: Set<string>) { this.dirty = true; this.tx(() => { const s = this.db.prepare("INSERT INTO md_actions (symbol,ex_date,purpose,confirmed,source,updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT(symbol,ex_date,purpose) DO UPDATE SET confirmed = MAX(confirmed, excluded.confirmed), source = CASE WHEN excluded.confirmed THEN excluded.source ELSE source END, updated_at = excluded.updated_at"); const t = now(); let n = 0; for (const x of rows) { const r = { ...x, symbol: this.current(x.symbol, day) }; if (!keep.has(r.symbol)) continue; s.run(r.symbol, r.ex_date, r.purpose, r.ex_date === day ? 1 : 0, `NSE daily corporate-action file, ${day}`, t); n++; } this.file(`ca:${day}`, day, "ca", n); }); }
  actions(): ActionRow[] { return this.db.prepare("SELECT * FROM md_actions ORDER BY symbol, ex_date, purpose").all() as unknown as ActionRow[]; }
  /** Stocks with a corporate action or price jump nobody has explained. They are not analysed. */
  blocked(): Map<string, string> { return new Map((this.db.prepare("SELECT symbol, ex_date, purpose FROM md_actions WHERE status = 'review'").all() as { symbol: string; ex_date: string; purpose: string }[]).map((r) => [r.symbol, `${r.ex_date}: ${r.purpose}`])); }
  /** Price multiplier now applied to a stored day: 1 unless an action followed it. */
  isins(): Map<string, string> { return new Map((this.db.prepare("SELECT symbol, isin FROM md_isin").all() as { symbol: string; isin: string }[]).map((r) => [r.symbol, r.isin])); }
  saveIsins(rows: { symbol: string; isin: string }[]) { this.tx(() => { const s = this.db.prepare("INSERT OR REPLACE INTO md_isin VALUES (?,?)"); for (const r of rows) s.run(r.symbol, r.isin); return rows.length; }); }
  adjustment(symbol: string, day: string): number { return (this.db.prepare("SELECT price_factor f FROM md_bars_adj WHERE symbol = ? AND date <= ? ORDER BY date DESC LIMIT 1").get(symbol, day) as { f: number } | undefined)?.f ?? 1; }

  /** Is there an action after `after`, up to and including `upto`, that changes what one share is? Includes ex-dates that have not traded yet. */
  actionBetween(symbol: string, after: string, upto: string): boolean { return Boolean(this.db.prepare("SELECT 1 FROM md_actions WHERE symbol = ? AND ex_date > ? AND ex_date <= ? AND kind IN ('split','bonus','rights','demerger','review') AND status IN ('applied','future','review') LIMIT 1").get(symbol, after, upto)); }

  /** Rebuilds md_bars_adj from the untouched md_bars and md_actions. An action counts only once its ex-date has traded. */
  private rebuild() {
    type R = { symbol: string; date: string; o: number; h: number; l: number; c: number; v: number }; const by = new Map<string, R[]>();
    for (const r of this.db.prepare("SELECT symbol,date,o,h,l,c,v FROM md_bars ORDER BY symbol, date").iterate() as Iterable<R>) (by.get(r.symbol) ?? by.set(r.symbol, []).get(r.symbol)!).push(r);
    const last = this.latestDay("cash") ?? "", files = new Set((this.db.prepare("SELECT trade_date d FROM md_files WHERE kind = 'ca'").all() as { d: string }[]).map((r) => r.d)), nifty = new Map<string, number>(); let pc = 0;
    for (const r of this.db.prepare("SELECT date,o,c FROM md_index WHERE name = 'Nifty 50' ORDER BY date").all() as { date: string; o: number; c: number }[]) { if (pc) nifty.set(r.date, r.o / pc); pc = r.c; }
    this.tx(() => {
      const t = now(); this.db.exec("DELETE FROM md_bars_adj; DELETE FROM md_actions WHERE kind = 'unexplained'; UPDATE md_actions SET kind = NULL, price_factor = NULL, volume_factor = NULL, status = NULL, method = NULL");
      const add = this.db.prepare("INSERT OR IGNORE INTO md_actions (symbol,ex_date,purpose,confirmed,source,updated_at) VALUES (?,?,?,1,?,?)"); for (const x of SUPPLEMENT) if (by.has(x.symbol)) add.run(x.symbol, x.ex_date, x.purpose, x.source, t);
      const set = this.db.prepare("UPDATE md_actions SET kind=?, price_factor=?, volume_factor=?, status=?, method=? WHERE symbol=? AND ex_date=? AND purpose=?"), ins = this.db.prepare("INSERT INTO md_bars_adj VALUES (?,?,?,?,?,?,?,?,?)"), odd = this.db.prepare("INSERT INTO md_actions VALUES (?,?,?,1,'price check','unexplained',NULL,NULL,'review','no official action found; stock left out until checked',?,NULL)");
      const acts = new Map<string, ActionRow[]>(); for (const x of this.actions()) (acts.get(x.symbol) ?? acts.set(x.symbol, []).get(x.symbol)!).push(x);
      for (const [symbol, raw] of by) {
        const at = new Map<number, { p: number; v: number }>(), cash = new Map<number, number>(), once = new Set<string>();
        for (const x of acts.get(symbol) ?? []) {
          const put = (kind: string, f: { price?: number; volume?: number; status: string; method: string }) => set.run(kind, f.price ?? null, f.volume ?? null, f.status, f.method, symbol, x.ex_date, x.purpose), k = parsePurpose(x).kind;
          if (x.ex_date > last) { put(k, { status: "future", method: "ex-date has not traded yet" }); continue; }
          if (!x.confirmed && files.has(x.ex_date)) { put(k, { status: "not_confirmed", method: "missing from its ex-date's own file, so not used" }); continue; }
          const i = raw.findIndex((r) => r.date >= x.ex_date); if (i <= 0) { put(k, { status: "not_needed", method: "no stored prices before the ex-date" }); continue; }
          let f: Factor = factorFor(x, raw[i - 1]!.c, raw[i]!.o); const key = `${i}:${k}`; if (f.status === "applied" && k !== "dividend" && once.has(key)) f = { price: 1, volume: 1, status: "review", method: `two ${k} entries on one day` }; once.add(key);
          put(k, f); if (f.status === "cash") cash.set(i, (cash.get(i) ?? 0) + parsePurpose(x).amount! / raw[i - 1]!.c); if (f.status === "applied") { const q = at.get(i) ?? { p: 1, v: 1 }; at.set(i, { p: q.p * f.price, v: q.v * f.volume }); }
        }
        // A jump that the market did not share and no action explains is never adjusted by guesswork.
        for (let i = 1; i < raw.length; i++) { const r = raw[i]!, g = r.o / (raw[i - 1]!.c * (at.get(i)?.p ?? 1) * (1 - (cash.get(i) ?? 0))) / (nifty.get(r.date) ?? 1); if (g < 0.82 || g > 1.25) odd.run(symbol, r.date, `opened ${(100 * (g - 1)).toFixed(1)}% from the expected price`, t); }
        let p = 1, v = 1; for (let i = raw.length - 1; i >= 0; i--) { const r = raw[i]!; ins.run(symbol, r.date, r.o * p, r.h * p, r.l * p, r.c * p, r.v * v, p, v); const q = at.get(i); if (q) { p *= q.p; v *= q.v; } }
      }
    });
    this.confirm(); this.dirty = false; const n = this.db.prepare("SELECT SUM(status='applied') a, SUM(status='review') r FROM md_actions").get() as { a: number | null; r: number | null }, bad = [...this.blocked()].map(([s, w]) => `${s} (${w})`);
    this.adjusted = { applied: n.a ?? 0, review: bad };
  }
  /** Second official record: NSE changes the futures contract size by the same ratio on the ex-date. */
  private confirm() {
    const lot = (s: string, d: string, before: boolean) => (this.db.prepare(`SELECT lot FROM md_derivs WHERE symbol = ? AND date ${before ? "<" : ">="} ? AND lot > 0 ORDER BY date ${before ? "DESC" : "ASC"} LIMIT 1`).get(s, d) as { lot: number } | undefined)?.lot, by = new Map<string, ActionRow[]>();
    for (const r of this.actions()) if (["split", "bonus", "rights"].includes(r.kind ?? "") && r.status === "applied" && !r.second_record) { const k = `${r.symbol}|${r.ex_date}`; (by.get(k) ?? by.set(k, []).get(k)!).push(r); }
    for (const v of by.values()) { const { symbol, ex_date } = v[0]!, a = lot(symbol, ex_date, true), b = lot(symbol, ex_date, false), f = v.reduce((p, r) => p * r.price_factor!, 1); if (a && b && Math.abs(a / b / f - 1) < 0.03) this.db.prepare("UPDATE md_actions SET second_record = ? WHERE symbol = ? AND ex_date = ? AND kind IN ('split','bonus','rights')").run(`NSE futures contract size ${a} to ${b}`, symbol, ex_date); }
  }
  adjusted: { applied: number; review: string[] } = { applied: 0, review: [] };
  /** The adjusted series, for all analysis. Scaling the past never changes a signal: every rule is a ratio of prices. */
  series(): Map<string, Series> {
    if (this.dirty) this.rebuild(); const out = new Map<string, Series>(), skip = this.blocked(), dem = new Map<string, string[]>(); for (const r of this.db.prepare("SELECT symbol, ex_date FROM md_actions WHERE status = 'applied' AND (kind = 'demerger' OR second_record IS NULL)").all() as { symbol: string; ex_date: string }[]) (dem.get(r.symbol) ?? dem.set(r.symbol, []).get(r.symbol)!).push(r.ex_date); const last = this.latestDay("cash"), divs = new Map<string, ActionRow[]>(); for (const r of this.actions()) if (r.status === "cash") (divs.get(r.symbol) ?? divs.set(r.symbol, []).get(r.symbol)!).push(r); type R = { symbol: string; date: string; o: number; h: number; l: number; c: number; v: number; turnover: number | null; deliv: number | null; rc: number; rv: number };
    for (const r of this.db.prepare("SELECT a.symbol, a.date, a.o, a.h, a.l, a.c, a.v, b.turnover, b.deliv, b.c rc, b.v rv FROM md_bars_adj a JOIN md_bars b ON b.symbol = a.symbol AND b.date = a.date ORDER BY a.symbol, a.date").iterate() as Iterable<R>) {
      if (skip.has(r.symbol)) continue; const s = out.get(r.symbol) ?? out.set(r.symbol, { symbol: r.symbol, bars: [], turnover: [], demergers: [], dividends: [], ended: false }).get(r.symbol)!; s.bars.push({ time: T(r.date), open: r.o, high: r.h, low: r.l, close: r.c, volume: r.v, deliv: r.deliv }); s.turnover.push(r.turnover ?? r.rc * r.rv); }
    for (const s of out.values()) for (const d of dem.get(s.symbol) ?? []) { const i = s.bars.findIndex((b) => b.time >= T(d)); if (i > 0) s.demergers.push(i); }
    for (const s of out.values()) { s.ended = last !== null && s.bars.at(-1)!.time < T(last); for (const d of divs.get(s.symbol) ?? []) { const i = s.bars.findIndex((b) => b.time >= T(d.ex_date)); if (i > 0) s.dividends.push({ i, amount: parsePurpose(d).amount! * this.adjustment(s.symbol, dayOf(s.bars[i - 1]!.time)) }); } }
    return out;
  }
  /** Copies records to the write-once archive, checks the copy, then removes them from the current tables. */
  invalidate(batch: string, reason: string): { opportunities: number; edge_stats: number } {
    const n = { opportunities: 0, edge_stats: 0 }; this.tx(() => { const t = now(), s = this.db.prepare("INSERT INTO invalidated_records (batch,kind,record_id,reason,invalidated_at,original) VALUES (?,?,?,?,?,?)");
      for (const [kind, id] of [["opportunities", "id"], ["edge_stats", "key"]] as const) { const rows = this.db.prepare(`SELECT * FROM ${kind}`).all() as Record<string, string>[]; for (const r of rows) s.run(batch, kind, r[id]!, reason, t, JSON.stringify(r)); n[kind] = rows.length;
        const kept = (this.db.prepare("SELECT COUNT(*) n FROM invalidated_records WHERE batch = ? AND kind = ?").get(batch, kind) as { n: number }).n; if (kept !== rows.length) throw new Error("Archive copy is incomplete."); this.db.exec(`DELETE FROM ${kind}`); } }); return n;
  }
  invalidatedCount(): number { return (this.db.prepare("SELECT COUNT(*) n FROM invalidated_records").get() as { n: number }).n; }
  index(name: string): Bar[] { return (this.db.prepare("SELECT * FROM md_index WHERE name = ? ORDER BY date").all(name) as { date: string; o: number; h: number; l: number; c: number }[]).map((r) => ({ time: T(r.date), open: r.o, high: r.h, low: r.l, close: r.c, volume: 0 })); }
  indexNames(): string[] { return (this.db.prepare("SELECT DISTINCT name FROM md_index").all() as { name: string }[]).map((r) => r.name); }
  derivs(): Map<string, DerivView[]> { const m = new Map<string, DerivView[]>(); for (const r of this.db.prepare("SELECT * FROM md_derivs ORDER BY symbol, date").all() as unknown as DerivView[]) (m.get(r.symbol) ?? m.set(r.symbol, []).get(r.symbol)!).push(r); return m; }
}
