// The continuous part of the intelligence. It runs whether or not anyone is
// signed in: look, compare with the last known state, record what changed,
// and tell a trader only when something needs attention. Four separate jobs:
// market observation, opportunity discovery, trade validation, positions.
import { randomUUID } from "node:crypto";
import type { Store } from "../../db.ts";
import type { MarketService, Listed } from "../service.ts";
import { isPending } from "../book.ts";
import { addDays, istDate, lastCompleteDay, marketOpen } from "../calendar.ts";
import { prepare } from "../engines.ts";
import type { Stock } from "../analysis.ts";
import { approx, dayOf, type Bar } from "../types.ts";
import { reviewPosition, type Review } from "./position.ts";
import { readStock, settle, type Reading } from "./read.ts";
import { ageText, freshness, usualVolume } from "../feed.ts";
import { Memory, type Said } from "./memory.ts";
import { HOT, PATTERN_DAYS, behaviours, guardFor, profile, type Behaviour, type Cue, type Guard, type Profile } from "./trader.ts";

export type Stream = "system" | "market" | "opportunity" | "validation" | "position" | "trader" | "risk" | "news";
export interface Observation { id: number; at: string; user_id: string | null; stream: Stream; subject: string; state: string; title: string; detail: string; severity: number; basis: "live" | "eod" | "record"; data_as_of: string | null }
type Note = Omit<Observation, "id" | "at" | "user_id">;
export interface TraderState { guard: Guard; behaviours: (Behaviour & { times: number })[]; profile: Profile; reviews: Review[] }
export interface Developing { listed: Listed; reading: Reading | null; agrees: boolean }
const NOTE = "Breakout has not placed or changed any order.", GAP_MS = 10 * 60_000, FLAP_MS = 5 * 60_000, CONFIRM_MS = 3 * 60_000;
const NOTABLE: Record<string, string> = { breakout: "closed above its 20-day high", breakdown: "closed below its 20-day low", false_breakout: "false breakout", false_breakdown: "false breakdown", rejected_high: "rejected at its 20-day high", rejected_low: "held its 20-day low" };

export class Intel {
  private readonly s: MarketService; private readonly db: Store["db"]; private readonly store: Store; private readonly now: () => number;
  private memo = new Map<string, Reading>(); private memoFor = ""; private intra = new Map<string, { at: number; reading: Reading }>(); index: { ltp: number; prev: number; at: number } | null = null;
  constructor(s: MarketService, store: Store, now: () => number) { this.s = s; this.store = store; this.db = store.db; this.now = now; this.memory = new Memory(store, now); }
  readonly memory: Memory; private readonly breaks = new Map<string, { z: string; since: number }>();

  // --- memory ---------------------------------------------------------------------
  private last(user: string | null, stream: Stream, subject: string) { return this.db.prepare("SELECT state, at FROM observations WHERE user_id IS ? AND stream = ? AND subject = ? ORDER BY id DESC LIMIT 1").get(user, stream, subject) as { state: string; at: string } | undefined; }
  /** Records a change of state. The same state twice in a row is silence. Live states may not flip more than once in five minutes unless they matter. */
  note(user: string | null, o: Note): boolean {
    const l = this.last(user, o.stream, o.subject), t = this.now(); if (l?.state === o.state) return false; if (l && o.basis === "live" && o.severity < 3 && t - Date.parse(l.at) < FLAP_MS) return false;
    this.db.prepare("INSERT INTO observations (at,user_id,stream,subject,state,title,detail,severity,basis,data_as_of) VALUES (?,?,?,?,?,?,?,?,?,?)").run(new Date(t).toISOString(), user, o.stream, o.subject, o.state, o.title, o.detail, o.severity, o.basis, o.data_as_of); return true;
  }
  /** One user's view: the shared market stream (only with data rights) and their own. Never another person's. */
  observations(user: string, market: boolean, since: string, limit = 60): Observation[] { return this.db.prepare(`SELECT * FROM observations WHERE at >= ? AND (user_id = ?${market ? " OR user_id IS NULL" : ""}) ORDER BY id DESC LIMIT ?`).all(since, user, limit) as unknown as Observation[]; }
  /** Was this subject in another state before? The first thing ever seen of the market is a starting point, not a change. */
  changed(o: Observation): boolean { return Boolean(this.db.prepare("SELECT 1 FROM observations WHERE user_id IS ? AND stream = ? AND subject = ? AND id < ? LIMIT 1").get(o.user_id, o.stream, o.subject, o.id)); }
  private times(user: string, id: string) { return (this.db.prepare("SELECT COUNT(DISTINCT subject) n FROM observations WHERE user_id = ? AND stream = 'trader' AND subject LIKE ? AND state = 'seen' AND at >= ?").get(user, `${id}:%`, new Date(this.now() - PATTERN_DAYS * 86_400_000).toISOString()) as { n: number }).n; }
  turn(user: string, source: string, question: string | null, cues: Cue[], answer: unknown) { this.db.prepare("INSERT INTO companion_turns VALUES (?,?,?,?,?,?,?)").run(randomUUID(), new Date(this.now()).toISOString(), user, source, question, JSON.stringify(cues), JSON.stringify(answer)); }
  turns(user: string, limit = 20) { return (this.db.prepare("SELECT id, at, source, question, cues, answer FROM companion_turns WHERE user_id = ? AND source = 'warroom' ORDER BY at DESC, rowid DESC LIMIT ?").all(user, limit) as { id: string; at: string; source: string; question: string; cues: string; answer: string }[]).map((r) => ({ ...r, cues: JSON.parse(r.cues) as Cue[], answer: JSON.parse(r.answer) as unknown })); }
  private hot(user: string): { at: number; cue: Cue } | null { for (const r of this.db.prepare("SELECT at, cues FROM companion_turns WHERE user_id = ? AND at >= ? ORDER BY at DESC").all(user, new Date(this.now() - this.s.book.risk(user).cooloff_min * 60_000).toISOString()) as { at: string; cues: string }[]) { const c = (JSON.parse(r.cues) as Cue[]).find((x) => HOT.includes(x)); if (c) return { at: Date.parse(r.at), cue: c }; } return null; }
  cueCount(user: string, cue: Cue, sinceMs: number) { return (this.db.prepare("SELECT cues FROM companion_turns WHERE user_id = ? AND at >= ?").all(user, new Date(this.now() - sinceMs).toISOString()) as { cues: string }[]).filter((r) => (JSON.parse(r.cues) as Cue[]).includes(cue)).length; }

  // --- technical brain --------------------------------------------------------------
  /** Fresh 15-minute reading when the live feed supplies one, otherwise the daily reading. */
  reading(symbol: string, intraday = false): Reading | null {
    const u = this.s.universe(), c = this.s.context(), k = u?.stocks.get(symbol); if (!u || !c || !k) return null; const l = this.intra.get(symbol); if (intraday) return l && this.now() - l.at < 20 * 60_000 && marketOpen(this.now()) ? l.reading : null;
    if (this.memoFor !== u.asOf) { this.memo.clear(); this.memoFor = u.asOf; } const m = this.memo.get(symbol); if (m) return m; const r = readStock(k, c); this.memo.set(symbol, r); return r;
  }
  reset() { this.memo.clear(); }
  intraday(k: Stock, bars: Bar[]) { const c = this.s.contextNow()?.ctx ?? this.s.context(); if (!c || bars.length < 62) return; const at = bars.at(-1)!.time * 1000 + 900_000, as_of = new Date(at).toISOString(), usual = usualVolume(bars), read = (n: number) => readStock(k, c, { prep: prepare(bars.slice(0, n)), as_of, usual: usual.slice(0, n) }); this.intra.set(k.symbol, { at, reading: settle(read(bars.length), read(bars.length - 1)) }); }

  // --- trader brain and positions ------------------------------------------------------
  trader(user: string): TraderState {
    const s = this.s, t = this.now(), today = istDate(t), risk = s.book.risk(user), open = s.book.open(user), closed = s.book.closed(user, 200), ok = s.allowedId(user), isOpen = marketOpen(t), budget = risk.capital === null ? null : (risk.capital * risk.risk_per_trade_pct) / 100, b = behaviours(open, closed, risk, t), u = s.universe();
    const reviews = open.filter((p) => !isPending(p)).map((p) => {
      const k = ok ? u?.stocks.get(p.symbol) : undefined, z = k?.prep.b.at(-1), q = s.livePrice(user, p.symbol), same = open.filter((o) => o.kind === p.kind && o.symbol === p.symbol && o.side === p.side), f = p.side === "LONG" ? 1 : -1, ev = ok ? s.ms.upcoming(p.symbol, today, addDays(today, 5))[0] : undefined;
      return reviewPosition(p, { live: q && isOpen && t - q.at <= 120_000 ? q : null, eod: z ? { day: dayOf(z.time), low: z.low, high: z.high, close: z.close } : null, open: isOpen, now: t, actionSince: s.ms.actionBetween(p.symbol, istDate(Date.parse(p.opened_at)), today), budget: p.kind === "manual" ? budget : null, overBudget: risk.over_budget, symbolRisk: same.reduce((a, o) => a + Math.max(0, f * o.qty * (o.entry - o.stop)), 0), averaged: b.some((x) => x.id === "averaging_down" && same.some((o) => x.key.endsWith(o.id))), reading: ok ? this.reading(p.symbol, p.mode === "intraday" && s.canLive(user)) : null, banned: s.banned(p.symbol) === true, event: ev ? `${ev.kind === "corporate_action" ? "Corporate action" : "Board meeting"} on ${ev.event_date}: ${ev.title}.` : null });
    });
    const openLoss = reviews.reduce((a, r) => { const p = open.find((o) => o.id === r.id)!; return p.kind === "manual" && r.price !== null ? a + (p.side === "LONG" ? 1 : -1) * p.qty * (r.price - p.entry) : a; }, 0), pr = profile(open, closed, t), hot = this.hot(user), said = this.memory.get(user);
    return { guard: guardFor({ risk, realizedToday: s.book.realizedToday(user, "manual", today), openLoss, profile: pr, behaviours: b, hotCueAt: hot?.at ?? null, hotCue: hot?.cue ?? null, saidLoss: said?.loss_day === today ? said.loss : null, distress: Boolean(said?.distress_at && t - Date.parse(said.distress_at) < 12 * 3_600_000), now: t }), behaviours: b.map((x) => ({ ...x, times: Math.max(1, this.times(user, x.id)) })), profile: pr, reviews };
  }

  // --- opportunity discovery ---------------------------------------------------------------
  /** Ideas that are not rejected AND whose technical readings agree. One per stock. The reading ranks what is shown; it never changes a verdict. */
  developing(list: Listed[], max = 4): Developing[] {
    const seen = new Set<string>(), out: Developing[] = [];
    for (const l of [...list].sort((a, b) => b.opportunity.score - a.opportunity.score)) { const o = l.opportunity; if (l.decision.verdict === "SKIP" || seen.has(o.symbol)) continue; const r = this.reading(o.symbol, o.mode === "intraday"), bad = r?.findings[0]!.state === (o.side === "LONG" ? "false_breakout" : "false_breakdown"), agrees = Boolean(r && !r.conflict && r.lean === o.side && !bad); if (!agrees) continue; seen.add(o.symbol); out.push({ listed: l, reading: r, agrees }); if (out.length >= max) break; } return out;
  }

  // --- the loop --------------------------------------------------------------------------------
  cycle(): string {
    const t0 = performance.now(), t = this.now(), iso = new Date(t).toISOString(), prev = this.store.getKv("intel:last_cycle"); let n = 0;
    if (prev && t - Date.parse(prev) > GAP_MS && this.note(null, { stream: "system", subject: "watching", state: `gap:${prev}`, title: "Breakout was not watching", detail: `No observation between ${ist(prev)} and ${ist(iso)}. Anything that happened then was not seen at the time.`, severity: 2, basis: "record", data_as_of: null })) n++;
    n += this.market(); for (const w of this.store.listUsers()) if (!w.disabled) n += this.person(w.id);
    this.store.setKv("intel:last_cycle", iso); return `${n} change${n === 1 ? "" : "s"} noticed in the last look (${Math.round(performance.now() - t0)} ms). ${marketOpen(t) ? (["live", "delayed"].includes(this.s.dataState().live) ? "Watching today's prices." : this.s.dataState().live === "problem" ? "Today's prices are not usable at the moment." : "The market is open but no live price feed is connected, so price moves today are not seen.") : "The market is closed."}`;
  }
  private market(): number {
    const s = this.s, c = s.context(), u = s.universe(); if (!c || !u) return 0; const r = c.reading, day = r.as_of; let n = 0; const m = (subject: string, state: string, title: string, detail: string, severity = 1, basis: "live" | "eod" = "eod", as_of: string = day, stream: Stream = "market") => { if (this.note(null, { stream, subject, state, title, detail, severity, basis, data_as_of: as_of })) n++; };
    m("regime", r.regime.id, `Market: ${r.regime.label}`, r.regime.why, 2);
    const w = r.breadth.above50 >= 60 ? "broad" : r.breadth.above50 <= 40 ? "narrow" : "mixed"; m("breadth", w, w === "broad" ? "Most stocks are strong" : w === "narrow" ? "Most stocks are weak" : "Stocks are mixed", `${r.breadth.above50}% of F&O stocks are above their 50-day average; ${r.breadth.advancers} rose and ${r.breadth.decliners} fell.`);
    if (r.vix) m("vix", Math.abs(r.vix.d1) >= 10 ? `jump:${day}` : "normal", Math.abs(r.vix.d1) >= 10 ? `Volatility index moved ${r.vix.d1}%` : "Volatility index is steady", `India VIX ${r.vix.value}.`, Math.abs(r.vix.d1) >= 10 ? 2 : 1);
    if (r.sectors.length > 1) { const a = r.sectors[0]!, z = r.sectors.at(-1)!; m("sector_top", a.sector, `Strongest sector: ${a.sector}`, `${a.ret20}% over 20 days, ${a.above50}% of its stocks above their 50-day average.`); m("sector_bottom", z.sector, `Weakest sector: ${z.sector}`, `${z.ret20}% over 20 days, ${z.above50}% of its stocks above their 50-day average.`); }
    const fresh = day === lastCompleteDay(this.now()); m("data", fresh ? "current" : `late:${lastCompleteDay(this.now())}`, fresh ? "Closing data is current" : "Closing data is late", fresh ? `Holds the ${day} close.` : `Holds ${day}; the ${lastCompleteDay(this.now())} files are not in yet.`, fresh ? 1 : 2, "eod", day, "system");
    const who = s.liveAudience(), d0 = s.dataState(), ds = d0.live, own = (subject: string, state: string, title: string, detail: string, severity: number, as_of: string, stream: Stream = "market", basis: "live" | "eod" = "live") => { if (this.note(who, { stream, subject, state, title, detail, severity, basis, data_as_of: as_of })) n++; }; if (!d0.starting) own("live_feed", ds, ds === "live" ? "Live prices are arriving" : ds === "delayed" ? "Prices are arriving with a short delay" : ds === "problem" ? "Live prices have a problem" : ds === "not_connected" ? "No live price feed" : "Live feed ready, market closed", s.ms.healthAll().find((h) => h.source === "live_prices")?.detail ?? "Not checked yet.", ds === "problem" ? 2 : 1, day, "system", "eod");
    for (const k of u.stocks.values()) { const v = this.reading(k.symbol)!, st = v.findings[0]!, vol = v.findings[3]!.state === "expanding", flag = NOTABLE[st.state], what = flag ?? (vol ? "sudden volatility" : null), was = what ? undefined : this.last(null, "opportunity", k.symbol); if (what) m(k.symbol, `${st.state}${vol ? "+vol" : ""}`, `${k.symbol}: ${what}`, `${st.text}${v.cautions.length ? ` ${v.cautions.join(" ")}` : ""}`, 1, "eod", v.as_of, "opportunity"); else if (was && was.state !== "quiet") m(k.symbol, "quiet", `${k.symbol}: back to normal`, st.text, 1, "eod", v.as_of, "opportunity"); }
    // Live only: these need a feed and stay silent without one.
    const x = this.index, t = this.now(); if (x && ds !== "not_connected" && marketOpen(t) && t - x.at < 180_000 && x.prev > 0) { const p = (100 * (x.ltp - x.prev)) / x.prev, b = p >= 1 ? "up_strong" : p >= 0.4 ? "up" : p <= -1 ? "down_strong" : p <= -0.4 ? "down" : "flat"; own("nifty_today", `${istDate(t)}:${b}`, `Nifty is ${p >= 0 ? "up" : "down"} ${Math.abs(p).toFixed(1)}% today`, `${freshness(x, t) === "live" ? "Live" : `Traded ${ageText(t - x.at)} ago at`} ${x.ltp}, previous close ${x.prev}.`, b.endsWith("strong") ? 2 : 1, new Date(x.at).toISOString()); }
    const o = s.owner(), now15 = s.contextNow(); if (now15 && marketOpen(t)) { const g = now15.ctx.reading, as = new Date(now15.at).toISOString(); own("regime_today", `${istDate(t)}:${g.regime.id}`, `Market so far today: ${g.regime.label}`, `${g.breadth.advancers} F&O stocks are up and ${g.breadth.decliners} down. It can still change before the close.`, 1, as); if (g.sectors.length > 1) own("sector_today", `${istDate(t)}:${g.sectors[0]!.sector}`, `Strongest sector so far: ${g.sectors[0]!.sector}`, `Weakest: ${g.sectors.at(-1)!.sector}. Ranked on 20-day moves including today.`, 1, as); }
    // A move past the range is told only when it has held for three minutes.
    if (marketOpen(t) && o && ds !== "not_connected") for (const sym of u.stocks.keys()) {
      const q = s.livePrice(o, sym), k = u.stocks.get(sym); if (!q || freshness(q, t) === "stale" || !k || s.ms.actionBetween(sym, u.asOf, istDate(t))) continue; const b = k.prep.b.slice(-20), hi = Math.max(...b.map((z) => z.high)), lo = Math.min(...b.map((z) => z.low)), z = q.ltp > hi ? "above" : q.ltp < lo ? "below" : "inside", l = this.last(who, "opportunity", `${sym}:live`), h = this.breaks.get(sym); if (h?.z !== z) this.breaks.set(sym, { z, since: t }); if (z === "inside" && (!l || l.state.endsWith("inside"))) continue; if (h?.z !== z || t - h.since < CONFIRM_MS) continue;
      own(`${sym}:live`, `${istDate(t)}:${z}`, z === "inside" ? `${sym} fell back inside its 20-day range` : `${sym} is trading ${z} its 20-day ${z === "above" ? "high" : "low"}`, `${q.ltp}, traded ${ageText(t - q.at)} ago; range ${approx(lo)}–${approx(hi)}. It has held for ${ageText(t - h.since)}. A break counts only if it closes there on volume.`, z === "inside" ? 1 : 2, new Date(q.at).toISOString(), "opportunity");
    }
    return n;
  }
  private person(id: string): number {
    const s = this.s, ok = s.allowedId(id), st = this.trader(id), today = istDate(this.now()); let n = 0; const m = (o: Note) => { const y = this.note(id, o); if (y) n++; return y; }, tell = (key: string, title: string, text: string, pri: number, tag: string) => s.book.alert(id, `intel:${key}`, title, `${text} ${NOTE}`, pri, ["intel", tag]);
    const g = st.guard, day = g.state === "ok" ? "" : `:${today}`; if ((g.state !== "ok" || this.last(id, "risk", "guard")) && m({ stream: "risk", subject: "guard", state: `${g.state}${day}`, title: g.state === "ok" ? "The pause is over" : g.headline, detail: g.reasons.join(" ") || "The earlier reason no longer applies. Every other check still does.", severity: g.state === "stop" ? 4 : g.state === "pause" ? 3 : 1, basis: "record", data_as_of: null }) && g.state === "stop") tell(`stop:${today}`, "A limit for today has been reached", g.reasons.join(" "), 5, "guard");
    for (const b of st.behaviours) if (m({ stream: "trader", subject: b.key, state: "seen", title: b.label, detail: b.text, severity: b.severity, basis: "record", data_as_of: b.at }) && b.severity >= 3) tell(b.key, b.label, b.text, 4, "behaviour");
    for (const r of st.reviews) {
      const sev = r.verdict === "EXIT" ? 4 : r.verdict === "REDUCE" || r.code === "maybe_stopped" ? 3 : 1; if (!m({ stream: "position", subject: r.id, state: `${r.verdict ?? "none"}:${r.code}`, title: `${r.symbol} ${r.side}: ${r.label.toLowerCase()}`, detail: r.headline, severity: sev, basis: r.basis === "none" ? "record" : r.basis, data_as_of: r.as_of })) continue;
      const told = this.db.prepare("SELECT 1 FROM alerts WHERE user_id = ? AND id LIKE ?").get(id, `bo:${id}:${r.id}:${r.code}%`); if (sev >= 3 && !told && r.kind === "manual") tell(`${r.id}:${r.code}:${today}`, `${r.label}: ${r.symbol} ${r.side}`, r.headline, 5, "position"); // stop and target alerts already sent by the monitor are not repeated
    }
    if (!ok) return n; const list = s.list(id), last = this.db.prepare("SELECT verdict, blocker FROM decision_log WHERE user_id = ? AND opportunity_id = ? ORDER BY id DESC LIMIT 1"), add = this.db.prepare("INSERT INTO decision_log (at,user_id,opportunity_id,verdict,blocker,headline,basis,data_as_of) VALUES (?,?,?,?,?,?,?,?)"), at = new Date(this.now()).toISOString(), count = { TAKE: 0, SHADOW: 0, WAIT: 0, SKIP: 0 };
    s.ms.tx(() => { for (const l of list) { const d = l.decision, b = (d.gates.find((k) => k.state === "fail") ?? d.gates.find((k) => k.state === "wait" || (k.state === "unknown" && k.id !== "evidence")))?.id ?? "none", w = last.get(id, l.opportunity.id) as { verdict: string; blocker: string } | undefined; count[d.verdict]++; if (w?.verdict === d.verdict && w.blocker === b) continue; add.run(at, id, l.opportunity.id, d.verdict, b, d.headline, d.plan.price_basis, d.plan.data_as_of); } });
    if (list.length) m({ stream: "validation", subject: "ideas", state: `${count.TAKE}/${count.SHADOW}`, title: count.TAKE + count.SHADOW ? `${count.TAKE + count.SHADOW} ideas pass every live check` : "No idea passes every check", detail: `${list.length} ideas checked: ${count.WAIT} wait, ${count.SKIP} skip.${count.SHADOW ? " SHADOW ideas are research only." : ""}`, severity: 1, basis: ["live", "delayed"].includes(s.dataState(id).live) ? "live" : "eod", data_as_of: s.universe()?.asOf ?? null });
    const mine = new Set(s.book.open(id).map((p) => p.symbol)); for (const sym of mine) for (const e of s.ms.events(sym, 5)) if (e.published_at && this.now() - Date.parse(e.published_at) < 86_400_000 && m({ stream: "news", subject: e.id, state: "seen", title: `News on your ${sym} position`, detail: `${e.title}. ${e.detail}`.slice(0, 300), severity: 2, basis: "record", data_as_of: e.published_at })) tell(`news:${e.id}`, `News on your ${sym} position`, e.title.slice(0, 200), 3, "news");
    return n;
  }
}
export const ist = (iso: string) => `${new Date(Date.parse(iso) + 19_800_000).toISOString().slice(0, 16).replace("T", " ")} IST`;
