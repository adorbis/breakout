// The trader's own book: trades recorded by hand ("manual") and paper trades.
// Nothing here talks to a broker. Broker-confirmed positions are a separate,
// read-only list (broker.ts) and are never merged into this table.
import { randomUUID } from "node:crypto";
import type { Store } from "../db.ts";
import { DEFAULT_RISK, RiskSettings, tighter } from "./decide.ts";
import { planCost, rollsBetween, roundTrip } from "./costs.ts";
import { addDays, istDate, marketOpen } from "./calendar.ts";
import { round2, type Mode, type Segment, type Side } from "./types.ts";

export interface Position { id: string; user_id: string; kind: "manual" | "paper"; symbol: string; segment: Segment; side: Side; mode: Mode; qty: number; entry: number; stop: number; target: number; opportunity_id: string | null; plan: string | null; note: string | null; opened_at: string; last_price: number | null; last_price_at: string | null; closed_at: string | null; exit_price: number | null; exit_reason: string | null; costs: number | null; net_pnl: number | null }
export const isPending = (p: Position) => p.kind === "paper" && Boolean(p.plan && (JSON.parse(p.plan) as { pending?: boolean }).pending);
export class Book {
  private readonly db: Store["db"]; private readonly store: Store;
  private readonly now: () => number;
  constructor(store: Store, now: () => number = Date.now) { this.store = store; this.db = store.db; this.now = now; }
  private iso() { return new Date(this.now()).toISOString(); }
  risk(u: string): RiskSettings { const w = this.waiting(u); if (w && w.from_day <= istDate(this.now())) { this.store.db.prepare("DELETE FROM risk_pending WHERE user_id = ?").run(u); this.write(u, w.risk); } const r = this.db.prepare("SELECT body FROM risk_settings WHERE user_id = ?").get(u) as { body: string } | undefined; const p = RiskSettings.safeParse({ ...DEFAULT_RISK, ...(r ? JSON.parse(r.body) : {}) }); return p.success ? p.data : DEFAULT_RISK; }
  /** Looser limits the trader asked for during market hours, waiting for the next day. */
  waiting(u: string): { risk: RiskSettings; from_day: string } | null { const r = this.db.prepare("SELECT body, from_day FROM risk_pending WHERE user_id = ?").get(u) as { body: string; from_day: string } | undefined, p = r && RiskSettings.safeParse({ ...DEFAULT_RISK, ...JSON.parse(r.body) }); return r && p?.success ? { risk: p.data, from_day: r.from_day } : null; }
  /** A tighter limit works at once. A looser one asked for during market hours starts the next day, so a limit cannot be argued away in the middle of a bad session. */
  setRisk(u: string, want: RiskSettings): { waiting: string[]; from_day: string | null } {
    const saved = this.db.prepare("SELECT 1 FROM risk_settings WHERE user_id = ?").get(u), t = tighter(this.risk(u), want), hold = Boolean(saved) && marketOpen(this.now()) && t.loosened.length > 0, from = addDays(istDate(this.now()), 1); this.write(u, hold ? t.risk : want);
    if (hold) this.db.prepare("INSERT OR REPLACE INTO risk_pending VALUES (?,?,?)").run(u, JSON.stringify(want), from); else this.db.prepare("DELETE FROM risk_pending WHERE user_id = ?").run(u); return { waiting: hold ? t.loosened : [], from_day: hold ? from : null };
  }
  private write(u: string, r: RiskSettings) { this.db.prepare("INSERT OR REPLACE INTO risk_settings VALUES (?,?,?)").run(u, JSON.stringify(r), this.iso()); }
  open(u: string): Position[] { return this.db.prepare("SELECT * FROM book_positions WHERE user_id = ? AND closed_at IS NULL ORDER BY opened_at DESC").all(u) as unknown as Position[]; }
  closed(u: string, limit = 200): Position[] { return this.db.prepare("SELECT * FROM book_positions WHERE user_id = ? AND closed_at IS NOT NULL ORDER BY closed_at DESC LIMIT ?").all(u, limit) as unknown as Position[]; }
  allOpen(): Position[] { return this.db.prepare("SELECT p.* FROM book_positions p JOIN users u ON u.id = p.user_id WHERE p.closed_at IS NULL AND u.disabled = 0").all() as unknown as Position[]; }
  get(u: string, id: string): Position | undefined { return this.db.prepare("SELECT * FROM book_positions WHERE id = ? AND user_id = ?").get(id, u) as unknown as Position | undefined; }
  realizedToday(u: string, kind: "manual" | "paper", day: string): number { return (this.db.prepare("SELECT COALESCE(SUM(net_pnl),0) s FROM book_positions WHERE user_id = ? AND kind = ? AND closed_at IS NOT NULL AND date(closed_at, '+330 minutes') = ?").get(u, kind, day) as { s: number }).s; }
  add(p: Pick<Position, "user_id" | "kind" | "symbol" | "segment" | "side" | "mode" | "qty" | "entry" | "stop" | "target" | "opportunity_id" | "plan" | "note">): Position {
    const id = randomUUID(); this.db.prepare("INSERT INTO book_positions (id,user_id,kind,symbol,segment,side,mode,qty,entry,stop,target,opportunity_id,plan,note,opened_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(id, p.user_id, p.kind, p.symbol, p.segment, p.side, p.mode, p.qty, p.entry, p.stop, p.target, p.opportunity_id, p.plan, p.note, this.iso()); return this.get(p.user_id, id)!;
  }
  fill(p: Position, entry: number, at: string) { this.db.prepare("UPDATE book_positions SET entry = ?, opened_at = ?, plan = NULL WHERE id = ?").run(entry, at, p.id); }
  price(p: Position, ltp: number, at: string) { this.db.prepare("UPDATE book_positions SET last_price = ?, last_price_at = ? WHERE id = ?").run(ltp, at, p.id); }
  levels(u: string, id: string, stop: number, target: number) { return Number(this.db.prepare("UPDATE book_positions SET stop = ?, target = ? WHERE id = ? AND user_id = ? AND closed_at IS NULL").run(stop, target, id, u).changes) > 0; }
  /** Median rupee turnover of the last 20 stored sessions. */
  turnover(symbol: string): number | null { const r = (this.db.prepare("SELECT turnover t FROM md_bars WHERE symbol = ? AND turnover > 0 ORDER BY date DESC LIMIT 20").all(symbol) as { t: number }[]).map((x) => x.t).sort((a, b) => a - b); return r.length < 20 ? null : r[r.length >> 1]!; }
  private entryExec(p: Position): "btst_close" | "trigger" | "open" { if (p.mode === "btst") return "btst_close"; const r = p.opportunity_id ? (this.db.prepare("SELECT body FROM opportunities WHERE id = ?").get(p.opportunity_id) as { body: string } | undefined) : undefined; return r && (JSON.parse(r.body) as { entry?: string }).entry === "stop" ? "trigger" : "open"; }
  close(p: Position, exit: number, reason: string, at = this.iso()) {
    // A manual exit price is what was really paid, so only charges apply. A paper trade also carries the plan's spread and slippage estimate.
    const exec = reason === "stop" ? "trigger" : reason === "target" ? "target" : "close", costs = p.kind === "paper" ? planCost(p.segment, p.side, p.qty, { price: p.entry, exec: this.entryExec(p) }, { price: exit, exec }, this.turnover(p.symbol), p.segment === "FUT" ? rollsBetween(istDate(Date.parse(p.opened_at)), istDate(Date.parse(at))) : 0).total : roundTrip(p.segment, p.side, p.qty, p.entry, exit).charges, pnl = round2((p.side === "LONG" ? 1 : -1) * p.qty * (exit - p.entry) - costs);
    this.db.prepare("UPDATE book_positions SET closed_at = ?, exit_price = ?, exit_reason = ?, costs = ?, net_pnl = ? WHERE id = ? AND closed_at IS NULL").run(at, exit, reason, costs, pnl, p.id);
  }
  cancel(p: Position, reason: string) { this.db.prepare("UPDATE book_positions SET closed_at = ?, exit_reason = ?, costs = 0, net_pnl = 0 WHERE id = ?").run(this.iso(), reason, p.id); }
  remove(u: string, id: string) { return Number(this.db.prepare("DELETE FROM book_positions WHERE id = ? AND user_id = ?").run(id, u).changes) > 0; }
  /** One alert per event id, ever. Returns true only when it is new. */
  alert(u: string, key: string, title: string, message: string, priority: number, tags: string[]): boolean {
    const t = this.iso(); return Number(this.db.prepare("INSERT OR IGNORE INTO alerts (id,source,topic,event_time,title,message,priority,tags,received_at,user_id) VALUES (?,?,?,?,?,?,?,?,?,?)").run(`bo:${u}:${key}`, "breakout", "breakout", t, title, message, priority, JSON.stringify(tags), t, u).changes) > 0;
  }
  /** Set when a signed-in browser has actually fetched the alert. A stored row alone is not a delivery. */
  markShown(u: string, ids: string[]) { const s = this.db.prepare("UPDATE alerts SET shown_at = ? WHERE id = ? AND user_id = ? AND shown_at IS NULL"), t = this.iso(); for (const id of ids) s.run(t, id, u); }
  delivery(u: string) { return this.db.prepare("SELECT COUNT(*) created, COUNT(shown_at) shown FROM alerts WHERE user_id = ? AND source = 'breakout'").get(u) as { created: number; shown: number }; }
}
