// What the trader said earlier in this conversation, so "should I exit it?"
// has a meaning. It is what they TOLD us, never a record: it is not written to
// the position book, it expires, and they can clear it at any time.
import type { Store } from "../../db.ts";
import { istDate } from "../calendar.ts";
import { clean, statedLoss } from "./cues.ts";

export interface Said { symbol: string | null; side: "LONG" | "SHORT" | null; qty: number | null; unit: "shares" | "lots"; entry: number | null; stop: number | null; holding: boolean; loss: number | null; loss_day: string | null; distress_at: string | null; at: string; topic_at: string }
export const REMEMBER_MS = 12 * 3_600_000, TOPIC_MS = 60 * 60_000;
const num = (s: string | undefined) => (s ? Number(s.replaceAll(",", "")) : null), P = "(?:rs\\.? ?|₹ ?)?(\\d[\\d,]*(?:\\.\\d+)?)(?![\\d,.]*\\d)(?! ?(?:%|percent|lots?|shares?|qty|k\\b|lakh|minutes?|days?))";
export interface Facts { side: Said["side"]; qty: number | null; unit: Said["unit"]; entry: number | null; stop: number | null; holding: boolean; closed: boolean }
/** Only what is stated plainly. Anything unclear stays null; nothing is guessed. */
export function readFacts(text: string): Facts {
  const t = clean(text), g = (r: string) => num(new RegExp(r).exec(t)?.slice(1).find(Boolean)), hypo = /\b(should i|can i|shall i|thinking of|want to|planning|if i|would|kya main|lu kya|le lu)\b/.test(t);
  const holding = /\b(i|we)( have|'ve| had)?( just| already)? (bought|entered|shorted|sold short|took|hold|own|am in)\b|\b(i'm|i am|im)( already| still)? (in|long|short|holding|stuck)\b|\b(my|the|this|open|losing) (position|holding|trade)\b.{0,40}\b(is|at|in|against|losing)\b|\b(maine|mere paas|mera)\b.{0,40}\b(liya|le liya|khare+da|kharida|becha|hai|hold)\b|\bhold kar rah[ai]\b/.test(t) && !/\b(sold it|exited|closed (it|my|the)|nikal gaya|bech diya)\b/.test(t);
  const qm = /(\d[\d,]*)\s*(shares?|qty|quantity|lots?)\b/.exec(t), stop = g(`\\b(?:stop[- ]?loss|stoploss|stop|sl)\\b(?: (?:is|was|at|of|to|kept|set|lagaya|rakha|hai))* ?[:=@]? ?${P}`), entry = g(`\\b(?:bought|entered|shorted|sold short|short|long|entry|average|avg|buy price|cost)\\b[^.!?;]{0,40}?(?:\\bat\\b|@|\\bis\\b|\\bprice\\b|\\bof\\b) ?${P}`) ?? g(`${P} (?:pe|par|me|mein) (?:liya|le liya|khare+da|kharida|entry|short|becha)`);
  return { side: /\b(shorted|sold short|i'?m short|am short|short position|short kiya|becha hai)\b/.test(t) ? "SHORT" : /\b(bought|i'?m long|am long|long position|khare+da|kharida)\b/.test(t) ? "LONG" : null, qty: qm ? num(qm[1]) : null, unit: qm && /lot/.test(qm[2]!) ? "lots" : "shares", entry: entry && entry > 0 ? entry : null, stop: stop && stop > 0 ? stop : null, holding: holding && !hypo ? true : holding && /\b(i|we)( have|'ve)?( just| already)? (bought|entered|shorted)\b/.test(t), closed: /\b(sold it|exited|squared off|closed (it|my|the) ?(position|trade)?|nikal gaya|bech diya)\b/.test(t) };
}
export const POINTS_BACK = /\b(it|its|that|this|same|the (stock|trade|position|share)|there|them|isme|isko|iska|usme|usko|uska|uski|wahi|ye|yeh|woh|wo)\b/;
const EMPTY = (at: string): Said => ({ symbol: null, side: null, qty: null, unit: "shares", entry: null, stop: null, holding: false, loss: null, loss_day: null, distress_at: null, at, topic_at: at });

export class Memory {
  private readonly db: Store["db"]; private readonly now: () => number; constructor(s: Store, now: () => number) { this.db = s.db; this.now = now; }
  get(user: string): Said | null { const r = this.db.prepare("SELECT body, updated_at FROM conversation_context WHERE user_id = ?").get(user) as { body: string; updated_at: string } | undefined; if (!r) return null; if (this.now() - Date.parse(r.updated_at) > REMEMBER_MS) { this.clear(user); return null; } return JSON.parse(r.body) as Said; }
  clear(user: string) { this.db.prepare("DELETE FROM conversation_context WHERE user_id = ?").run(user); }
  /** Joins this message to what is already known. A different stock starts afresh; the day's stated loss is kept. */
  hear(user: string, text: string, symbol: string | null, distress: boolean): Said | null {
    const at = new Date(this.now()).toISOString(), old = this.get(user), f = readFacts(text), loss = statedLoss(text); if (/\b(forget (that|it|this|everything|what i said)|bhool ja\w*)\b/i.test(text)) { this.clear(user); return null; }
    const had = f.holding || f.entry !== null || f.stop !== null || f.qty !== null || f.side !== null; if (!symbol && !had && !f.closed && loss === null && !distress) return old;
    let s = old ?? EMPTY(at); if (symbol && s.symbol && symbol !== s.symbol) s = { ...EMPTY(at), loss: s.loss, loss_day: s.loss_day, distress_at: s.distress_at }; if (f.closed) s = { ...s, side: null, qty: null, entry: null, stop: null, holding: false };
    else s = { ...s, side: f.side ?? s.side, qty: f.qty ?? s.qty, unit: f.qty !== null ? f.unit : s.unit, entry: f.entry ?? s.entry, stop: f.stop ?? s.stop, holding: s.holding || f.holding };
    s = { ...s, symbol: symbol ?? s.symbol, at, topic_at: symbol || had ? at : s.topic_at, ...(loss !== null ? { loss, loss_day: istDate(this.now()) } : {}), ...(distress ? { distress_at: at } : {}) };
    if (s.side === null && s.entry !== null && s.stop !== null && s.entry !== s.stop) s.side = s.stop < s.entry ? "LONG" : "SHORT";
    this.db.prepare("INSERT OR REPLACE INTO conversation_context VALUES (?,?,?)").run(user, JSON.stringify(s), at); return s;
  }
}
/** What Breakout understood, in one line, so the trader can correct it. */
export function recap(s: Said | null): string | null {
  if (!s) return null; const p = s.holding && (s.symbol || s.entry !== null) ? `you hold ${s.symbol ?? "a stock"}${s.side ? ` ${s.side}` : ""}${s.qty ? `, ${s.qty.toLocaleString("en-IN")} ${s.qty === 1 ? s.unit.slice(0, -1) : s.unit}` : ""}${s.entry ? `, entry ${s.entry}` : ""}${s.stop ? `, stop ${s.stop}` : s.entry ? ", no stop mentioned" : ""}` : s.symbol ? `we are talking about ${s.symbol}${s.stop ? `, stop ${s.stop}` : ""}` : null, l = s.loss !== null ? `you lost about ₹${Math.round(s.loss).toLocaleString("en-IN")} today` : null; return p || l ? [p, l].filter(Boolean).join("; ") : null;
}
