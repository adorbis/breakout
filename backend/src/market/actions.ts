// Corporate actions: what each one does to prices recorded before its ex-date.
// Ratios come from NSE's daily corporate-action file (EQ series, listed in the
// ex-date's own file). Nothing is inferred from a price gap: an action whose
// terms are not known is "review", and the stock is left out until it is.
//   split, bonus   price × ratio, volume ÷ ratio
//   rights         price × theoretical ex-rights price; volume unchanged
//   demerger       price × (ex-date open ÷ previous close). NSE files carry no
//                  ratio; that open is the price NSE discovers in its special
//                  pre-open session. It includes any market move that night.
//   dividend       never changes the price series. Charts and signals use traded
//                  prices; every cash dividend is counted in results instead
export type ActionKind = "split" | "bonus" | "rights" | "demerger" | "dividend" | "none" | "review";
export interface Action { symbol: string; ex_date: string; purpose: string }
export interface Terms { kind: ActionKind; a?: number; b?: number; premium?: number; amount?: number; note?: string }
export interface Factor { price: number; volume: number; status: "applied" | "cash" | "not_needed" | "review"; method: string }

/** Face values for rights issues (NSE EQUITY_L.csv). The file gives only the premium. */
const FACE: Record<string, number> = { "ADANIENT|2025-11-17": 1, "INOXWIND|2025-07-29": 10, "M&MFIN|2025-05-14": 2 };
/** Preference shares given as a bonus are a distribution of their face value, not extra equity. */
const PREFERENCE_VALUE: Record<string, { amount: number; note: string }> = { "TVSMOTOR|2025-08-25": { amount: 40, note: "4 preference shares of Rs 10 each per share (company scheme, listed by NSE and BSE)" } };
/** Official actions missing from NSE's daily file. */
export const SUPPLEMENT: (Action & { source: string })[] = [{ symbol: "SHRIRAMFIN", ex_date: "2025-01-10", purpose: "FVSPLT FRM RS 10 TO RS 2", source: "NSE circular NSE/CML/65743 of 2024-12-23" }];

export function parsePurpose(x: Action): Terms {
  const p = x.purpose.toUpperCase(), key = `${x.symbol}|${x.ex_date}`, n = String.raw`(\d+(?:\.\d+)?)`; let m;
  if ((m = new RegExp(String.raw`^F\.?V\.?\s*SPLI?T\s+FRM\s+R[SE]\.?\s*${n}\s+TO\s+R[SE]\.?\s*${n}$`).exec(p))) return Number(m[2]) > 0 && Number(m[2]) < Number(m[1]) ? { kind: "split", a: Number(m[1]), b: Number(m[2]) } : { kind: "review" };
  if (/NCRPS|PREFERENCE/.test(p)) { const v = PREFERENCE_VALUE[key]; return v ? { kind: "dividend", ...v } : { kind: "review" }; }
  if ((m = /^BONUS\s+(\d+):(\d+)$/.exec(p)) && Number(m[1]) > 0 && Number(m[2]) > 0) return { kind: "bonus", a: Number(m[1]), b: Number(m[2]) };
  if ((m = new RegExp(String.raw`^RIGHTS\s+(\d+):(\d+)\s*@\s*PRM\s+R[SE]\.?\s*${n}(?:/-)?$`).exec(p))) return FACE[key] ? { kind: "rights", a: Number(m[1]), b: Number(m[2]), premium: Number(m[3]) } : { kind: "review" };
  if (/^(DEMERGER|DE-MERGER|SPIN[ -]?OFF)$/.test(p)) return { kind: "demerger" };
  if (/BONUS|SPLI?T|RIGHT|DEMERG|SCH|ARRANG|AMALG|MERGER|REDUC|CONSOL/.test(p)) return { kind: "review" };
  if (/DIV|DV/.test(p)) { const amount = [...p.matchAll(new RegExp(String.raw`(?:R[SE]\.?\s*|&\s*)${n}`, "g"))].reduce((s, z) => s + Number(z[1]), 0) || Number(new RegExp(`${n} R[SE] PER SH`).exec(p)?.[1] ?? 0); return amount > 0 ? { kind: "dividend", amount } : { kind: "review" }; }
  if (/BUY[ -]?BACK|^AGM$|^ANNUAL GENERAL MEETING$|^EGM|CL(ASS)? R[SE]|CALL|INTEREST/.test(p)) return { kind: "none" };
  return { kind: "review" };
}
/** The multiplier for everything before the ex-date, from the terms, the previous close and (demergers only) the ex-date open. */
export function factorFor(x: Action, prev: number, open: number): Factor {
  const t = parsePurpose(x), keep = (method: string): Factor => ({ price: 1, volume: 1, status: "not_needed", method });
  switch (t.kind) {
    case "split": { const f = t.b! / t.a!; return { price: f, volume: 1 / f, status: "applied", method: `face value ${t.a} to ${t.b}` }; }
    case "bonus": { const f = t.b! / (t.a! + t.b!); return { price: f, volume: 1 / f, status: "applied", method: `${t.a} new for ${t.b} held` }; }
    case "rights": { const issue = FACE[`${x.symbol}|${x.ex_date}`]! + t.premium!; return issue >= prev ? keep("rights priced above the market") : { price: (t.b! * prev + t.a! * issue) / (t.a! + t.b!) / prev, volume: 1, status: "applied", method: `theoretical ex-rights price, ${t.a} for ${t.b} at Rs ${issue}` }; }
    case "demerger": return { price: open / prev, volume: 1, status: "applied", method: "NSE-discovered ex-date open / previous close" };
    case "dividend": { const r = t.amount! / prev; return r < 1 ? { price: 1, volume: 1, status: "cash", method: `Rs ${t.amount} (${(100 * r).toFixed(2)}% of the previous close): counted in results, not in chart prices` } : { price: 1, volume: 1, status: "review", method: "dividend larger than the share price" }; }
    case "none": return keep("no effect on the share price series");
    default: return { price: 1, volume: 1, status: "review", method: "terms not recognised; stock left out until checked" };
  }
}
