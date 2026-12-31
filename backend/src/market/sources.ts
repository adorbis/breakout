// NSE public end-of-day files and official RSS feeds. GET only, fixed hosts
// and paths, size-bounded, no credentials. These are the exchange's own
// published files; redistribution to customers needs NSE's permission, so the
// beta uses them for the operator's own account only (docs/market/README.md).
import { inflateRawSync } from "node:zlib";

const BASE = "https://nsearchives.nseindia.com";
export type Fetch = typeof fetch;
export class SourceError extends Error { readonly missing: boolean; constructor(m: string, missing = false) { super(m); this.missing = missing; } }

async function get(path: string, f: Fetch, max = 12_000_000): Promise<Buffer> {
  let r: Response;
  try { r = await f(`${BASE}${path}`, { headers: { "user-agent": "Mozilla/5.0 (compatible; market-data-reader)", accept: "*/*" }, redirect: "error", signal: AbortSignal.timeout(25_000) }); }
  catch (e) { throw new SourceError(`NSE did not answer (${e instanceof Error ? e.name : "error"}).`); }
  if (r.status === 404) throw new SourceError("NSE has not published this file.", true);
  if (!r.ok) throw new SourceError(`NSE returned HTTP ${r.status}.`);
  const b = Buffer.from(await r.arrayBuffer()); if (b.length > max) throw new SourceError("NSE file exceeded the size limit."); return b;
}
/** One entry of a zip file: the first, or the first whose name matches. */
export function unzipFirst(b: Buffer, name?: RegExp): string {
  let e = b.length - 22; while (e >= 0 && b.readUInt32LE(e) !== 0x06054b50) e--; if (e < 0) throw new SourceError("The NSE archive is damaged.");
  let cd = b.readUInt32LE(e + 16); if (b.readUInt32LE(cd) !== 0x02014b50) throw new SourceError("The NSE archive is damaged.");
  if (name) while (!name.test(b.toString("latin1", cd + 46, cd + 46 + b.readUInt16LE(cd + 28)))) { cd += 46 + b.readUInt16LE(cd + 28) + b.readUInt16LE(cd + 30) + b.readUInt16LE(cd + 32); if (cd + 46 > b.length || b.readUInt32LE(cd) !== 0x02014b50) throw new SourceError("The NSE archive has no such file."); }
  const method = b.readUInt16LE(cd + 10), size = b.readUInt32LE(cd + 20), off = b.readUInt32LE(cd + 42); if (b.readUInt32LE(cd + 24) > 80_000_000) throw new SourceError("The NSE archive is too large.");
  const s = off + 30 + b.readUInt16LE(off + 26) + b.readUInt16LE(off + 28), raw = b.subarray(s, s + size); return (method === 8 ? inflateRawSync(raw, { maxOutputLength: 80_000_000 }) : raw).toString("utf8");
}
const csv = (t: string) => t.split(/\r?\n/).filter((l) => l.trim()).map((l) => l.split(",").map((x) => x.trim()));
const num = (x: string | undefined) => { const n = Number(x); return x && x !== "-" && Number.isFinite(n) ? n : null; };
const MON = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
export function isoDate(s: string): string | null {
  let m = /^(\d{2})-([A-Za-z]{3})-(\d{4})/.exec(s); if (m) { const k = MON.indexOf(m[2]!.toUpperCase()); return k < 0 ? null : `${m[3]}-${String(k + 1).padStart(2, "0")}-${m[1]}`; }
  m = /^(\d{2})-(\d{2})-(\d{4})$/.exec(s); return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
}
const dmy = (d: string) => `${d.slice(8)}${d.slice(5, 7)}${d.slice(0, 4)}`;

export interface CashRow { symbol: string; o: number; h: number; l: number; c: number; prev: number | null; v: number; turnover: number | null; deliv: number | null }
export function parseCash(t: string, day: string): CashRow[] {
  const [head, ...rows] = csv(t); const ix = (n: string) => { const i = head!.indexOf(n); if (i < 0) throw new SourceError(`NSE cash file has no ${n} column.`); return i; };
  const S = ix("SYMBOL"), R = ix("SERIES"), D = ix("DATE1"), O = ix("OPEN_PRICE"), H = ix("HIGH_PRICE"), L = ix("LOW_PRICE"), C = ix("CLOSE_PRICE"), P = ix("PREV_CLOSE"), V = ix("TTL_TRD_QNTY"), T = ix("TURNOVER_LACS"), Q = ix("DELIV_PER");
  // BE is the same share while NSE has it in trade-for-trade; used only on days it has no EQ row.
  const out: CashRow[] = [], eq = new Set(rows.filter((r) => r[R] === "EQ").map((r) => r[S])), seen = new Set<string>();
  for (const r of rows) {
    if (r[R] !== "EQ" && !(r[R] === "BE" && !eq.has(r[S]))) continue; if (seen.has(r[S]!)) throw new SourceError(`NSE cash file lists ${r[S]} twice.`); seen.add(r[S]!); if (isoDate(r[D]!) !== day) throw new SourceError(`NSE cash file is for another date (${r[D]}).`, true);
    const [o, h, l, c, v] = [num(r[O]), num(r[H]), num(r[L]), num(r[C]), num(r[V])]; if (!o || !h || !l || !c || v === null || h < Math.max(o, c) - 1e-6 || l > Math.min(o, c) + 1e-6) continue;
    const tl = num(r[T]); out.push({ symbol: r[S]!, o, h, l, c, prev: num(r[P]), v, turnover: tl === null ? null : tl * 1e5, deliv: num(r[Q]) });
  }
  if (out.length < 500) throw new SourceError("NSE cash file is incomplete."); return out;
}
export function parseIndex(t: string, day: string) {
  const [, ...rows] = csv(t); const out: { name: string; o: number; h: number; l: number; c: number }[] = [];
  for (const r of rows) { if (isoDate(r[1]!) !== day) throw new SourceError(`NSE index file is for another date (${r[1]}).`, true); const c = num(r[5]); if (!c) continue; out.push({ name: r[0]!, o: num(r[2]) ?? c, h: num(r[3]) ?? c, l: num(r[4]) ?? c, c }); }
  return out;
}
export interface DerivRow { symbol: string; fut_close: number | null; fut_oi: number | null; fut_oi_chg: number | null; fut_expiry: string | null; lot: number | null; opt_expiry: string | null; pcr: number | null; max_pain: number | null; call_wall: number | null; put_wall: number | null; atm_iv: number | null }

const ncdf = (x: number) => { const t = 1 / (1 + 0.2316419 * Math.abs(x)); const d = 0.3989423 * Math.exp((-x * x) / 2) * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return x > 0 ? 1 - d : d; };
/** Black–Scholes price (r = 6.5 %, no dividend). */
export function bs(call: boolean, s: number, k: number, y: number, iv: number, r = 0.065): number { const q = iv * Math.sqrt(y), d1 = (Math.log(s / k) + (r + (iv * iv) / 2) * y) / q, d2 = d1 - q, e = k * Math.exp(-r * y); return call ? s * ncdf(d1) - e * ncdf(d2) : e * ncdf(-d2) - s * ncdf(-d1); }
export function impliedVol(call: boolean, s: number, k: number, y: number, p: number): number | null { let a = 0.01, b = 4; if (!(y > 0) || p < bs(call, s, k, y, a) || p > bs(call, s, k, y, b)) return null; for (let i = 0; i < 60; i++) { const m = (a + b) / 2; if (bs(call, s, k, y, m) < p) a = m; else b = m; } return (a + b) / 2; }

/** Stock/index futures (near month OI summed over expiries) and near-expiry option context per underlying. */
export function parseDerivs(t: string, day: string): DerivRow[] {
  const lines = t.split(/\r?\n/), h = lines[0]!.split(","), ix = (n: string) => { const i = h.indexOf(n); if (i < 0) throw new SourceError(`NSE F&O file has no ${n} column.`); return i; };
  const [D, T, S, X, K, O, C, U, OI, CH, V, LOT] = ["TradDt", "FinInstrmTp", "TckrSymb", "XpryDt", "StrkPric", "OptnTp", "ClsPric", "UndrlygPric", "OpnIntrst", "ChngInOpnIntrst", "TtlTradgVol", "NewBrdLotQty"].map(ix) as [number, number, number, number, number, number, number, number, number, number, number, number];
  type G = { fut: { x: string; c: number; oi: number; ch: number; lot: number }[]; opt: Map<string, { k: number; call: boolean; oi: number; c: number; v: number }[]>; u: number };
  const g = new Map<string, G>();
  for (let i = 1; i < lines.length; i++) {
    const r = lines[i]!.split(","); if (r.length < 25) continue; if (r[D] !== day) throw new SourceError(`NSE F&O file is for another date (${r[D]}).`);
    let e = g.get(r[S]!); if (!e) g.set(r[S]!, (e = { fut: [], opt: new Map(), u: 0 })); const ty = r[T]!; if (num(r[U])) e.u = num(r[U])!;
    if (ty === "STF" || ty === "IDF") e.fut.push({ x: r[X]!, c: num(r[C]) ?? 0, oi: num(r[OI]) ?? 0, ch: num(r[CH]) ?? 0, lot: num(r[LOT]) ?? 0 });
    else if (ty === "STO" || ty === "IDO") { const a = e.opt.get(r[X]!) ?? []; a.push({ k: num(r[K]) ?? 0, call: r[O] === "CE", oi: num(r[OI]) ?? 0, c: num(r[C]) ?? 0, v: num(r[V]) ?? 0 }); e.opt.set(r[X]!, a); }
  }
  const out: DerivRow[] = [];
  for (const [symbol, e] of g) {
    e.fut.sort((a, b) => a.x.localeCompare(b.x)); const f = e.fut[0]; const nx = [...e.opt.keys()].sort().find((x) => x > day) ?? null; const o = nx ? e.opt.get(nx)! : [];
    const co = o.filter((z) => z.call), po = o.filter((z) => !z.call), sum = (a: typeof o) => a.reduce((s, z) => s + z.oi, 0), top = (a: typeof o) => { const m = a.reduce<(typeof o)[number] | null>((q, z) => (z.oi > (q?.oi ?? 0) ? z : q), null); return m?.k ?? null; };
    let mp: number | null = null, best = Infinity; for (const k of new Set(o.map((z) => z.k))) { let p = 0; for (const z of o) p += z.oi * Math.max(0, z.call ? k - z.k : z.k - k); if (p < best) { best = p; mp = k; } }
    let iv: number | null = null; if (nx && e.u > 0) { const y = (Date.parse(nx) - Date.parse(day)) / 31_536_000_000; const vs = [true, false].map((call) => { const z = o.filter((q) => q.call === call && q.v > 0 && q.c > 0).sort((a, b) => Math.abs(a.k - e!.u) - Math.abs(b.k - e!.u))[0]; return z ? impliedVol(call, e!.u, z.k, y, z.c) : null; }).filter((q): q is number => q !== null); if (vs.length) iv = Math.round((1000 * vs.reduce((a, b) => a + b, 0)) / vs.length) / 10; }
    out.push({ symbol, fut_close: f?.c || null, fut_oi: f ? e.fut.reduce((s, z) => s + z.oi, 0) : null, fut_oi_chg: f ? e.fut.reduce((s, z) => s + z.ch, 0) : null, fut_expiry: f?.x ?? null, lot: f?.lot || null, opt_expiry: nx, pcr: sum(co) > 0 ? Math.round((100 * sum(po)) / sum(co)) / 100 : null, max_pain: o.length ? mp : null, call_wall: top(co), put_wall: top(po), atm_iv: iv });
  }
  return out;
}
/** NSE's daily corporate-action list (bc*.csv in the PR archive). EQ series only. */
export function parseActions(t: string): { symbol: string; ex_date: string; purpose: string }[] {
  const [h, ...rows] = csv(t), S = h!.indexOf("SYMBOL"), R = h!.indexOf("SERIES"), X = h!.indexOf("EX_DT"), P = h!.indexOf("PURPOSE"); if (Math.min(S, R, X, P) < 0) throw new SourceError("NSE corporate-action file has unexpected columns.");
  const out = new Map<string, { symbol: string; ex_date: string; purpose: string }>();
  for (const r of rows) { if (r[R] !== "EQ") continue; const s = r[X] ?? "", d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : /^\d{2}\/\d{2}\/\d{4}$/.test(s) ? `${s.slice(6)}-${s.slice(3, 5)}-${s.slice(0, 2)}` : null; if (!d) continue; const purpose = r.slice(P).join(",").replace(/\s+/g, " ").trim(); out.set(`${r[S]}|${d}|${purpose}`, { symbol: r[S]!, ex_date: d, purpose }); }
  return [...out.values()];
}
export const fetchActions = async (d: string, f: Fetch) => parseActions(unzipFirst(await get(`/archives/equities/bhavcopy/pr/PR${d.slice(8)}${d.slice(5, 7)}${d.slice(2, 4)}.zip`, f), /^bc.*\.csv$/i));
export const fetchCash = async (d: string, f: Fetch) => parseCash((await get(`/products/content/sec_bhavdata_full_${dmy(d)}.csv`, f)).toString("utf8"), d);
export const fetchIndex = async (d: string, f: Fetch) => parseIndex((await get(`/content/indices/ind_close_all_${dmy(d)}.csv`, f)).toString("utf8"), d);
export const fetchDerivs = async (d: string, f: Fetch) => parseDerivs(unzipFirst(await get(`/content/fo/BhavCopy_NSE_FO_0_0_0_${d.replaceAll("-", "")}_F_0000.csv.zip`, f)), d);

/** Share code (ISIN) for each NSE symbol, from NSE's list of listed companies. */
export async function fetchIsins(f: Fetch): Promise<{ symbol: string; isin: string }[]> {
  const rows = (await get("/content/equities/EQUITY_L.csv", f)).toString("utf8").split(/\r?\n/).map((l) => l.split(",").map((x) => x.trim())), h = rows[0] ?? [], S = h.indexOf("SYMBOL"), I = h.indexOf("ISIN NUMBER"); if (S < 0 || I < 0) throw new Error("NSE's company list has changed its layout.");
  return rows.slice(1).filter((r) => /^IN[A-Z0-9]{10}$/.test(r[I] ?? "")).map((r) => ({ symbol: r[S]!, isin: r[I]! }));
}

/** NSE's list of symbol changes since 1996: old name, new name, first day of the new one. */
export interface Rename { date: string; from: string; to: string }
export function parseRenames(t: string): Rename[] {
  const out = csv(t).filter((r) => r.length >= 4).map((r) => ({ date: isoDate(r.at(-1)!), from: r.at(-3)!, to: r.at(-2)! })).filter((r): r is Rename => r.date !== null && r.from !== "" && r.to !== "" && r.from !== r.to);
  if (out.length < 100) throw new SourceError("NSE symbol-change list is incomplete."); return out.sort((a, b) => a.date.localeCompare(b.date));
}
export const fetchRenames = async (f: Fetch) => parseRenames((await get("/content/equities/symbolchange.csv", f)).toString("latin1"));

export interface InstrumentRow { symbol: string; name: string; sector: string | null; lot: number | null }
const INDEX_SYMS = new Set(["NIFTY", "BANKNIFTY", "FINNIFTY", "MIDCPNIFTY", "NIFTYNXT50", "NIFTYFPI"]);
export async function fetchInstruments(f: Fetch): Promise<InstrumentRow[]> {
  const lots = csv((await get("/content/fo/fo_mktlots.csv", f)).toString("utf8")), sect = new Map(csv((await get("/content/indices/ind_nifty500list.csv", f)).toString("utf8")).slice(1).map((r) => [r[2]!, r[1]!]));
  const out = lots.filter((r) => r[1] && !/^symbol$/i.test(r[1]) && !INDEX_SYMS.has(r[1]) && num(r[2]) !== null).map((r) => ({ symbol: r[1]!, name: r[0]!, sector: sect.get(r[1]!) ?? null, lot: num(r[2]) }));
  if (out.length < 100) throw new SourceError("NSE lot-size file is incomplete."); return out;
}
export async function fetchBan(f: Fetch): Promise<{ day: string; symbols: string[] }> {
  const t = (await get("/content/fo/fo_secban.csv", f)).toString("utf8"), m = /Trade Date\s+(\d{2}-[A-Z]{3}-\d{4})/i.exec(t), day = m ? isoDate(m[1]!) : null; if (!day) throw new SourceError("NSE ban list has no date.");
  return { day, symbols: t.split(/\r?\n/).slice(1).map((l) => l.split(",")[1]?.trim() ?? "").filter(Boolean) };
}
export interface EventRow { id: string; kind: "announcement" | "board_meeting" | "corporate_action"; company: string; title: string; detail: string; url: string; event_date: string | null; published_at: string | null }
const FEEDS = { announcement: "Online_announcements", board_meeting: "Board_Meetings", corporate_action: "Corporate_action" } as const;
const text = (s: string) => s.replace(/<!\[CDATA\[|\]\]>/g, "").replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&(lt|gt|quot|#39|apos);/g, " ").replace(/\s+/g, " ").trim();
export function parseFeed(kind: keyof typeof FEEDS, xml: string): EventRow[] {
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, 200).map((m) => {
    const tag = (t: string) => text(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`).exec(m[1]!)?.[1] ?? "").slice(0, 600); const title = tag("title"), detail = tag("description"), link = tag("link"), pub = tag("pubDate");
    const p = /^(\d{2}-[A-Za-z]{3}-\d{4}) (\d{2}:\d{2}:\d{2})/.exec(pub), pd = p ? isoDate(p[1]!) : null, ev = /(\d{2}-[A-Za-z]{3}-\d{4})/.exec(kind === "announcement" ? "" : `${title} ${detail}`);
    return { id: `${kind}:${title}:${pub}:${detail.slice(0, 80)}`.slice(0, 300), kind, company: title.replace(/ - Ex-Date:.*$/i, ""), title, detail, url: /^https:\/\/(www|nsearchives)\.nseindia\.(com|in)\//.test(link) ? link : "", event_date: ev ? isoDate(ev[1]!) : null, published_at: pd ? `${pd}T${p![2]}+05:30` : null };
  });
}
export const fetchFeed = async (kind: keyof typeof FEEDS, f: Fetch) => parseFeed(kind, (await get(`/content/RSS/${FEEDS[kind]}.xml`, f, 3_000_000)).toString("utf8"));
export const FEED_KINDS = Object.keys(FEEDS) as (keyof typeof FEEDS)[];
