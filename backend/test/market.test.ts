// Breakout's own market module: data in, engines, decision, worker, privacy
// and — first of all — proof that nothing here can place an order. The market
// files are synthetic and exist only in this test.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { crc32, deflateRawSync } from "node:zlib";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { createGateway } from "../src/gateway.ts";
import { createApp } from "../src/app.ts";
import { hashPassword } from "../src/auth.ts";
import { sessionClock } from "../src/instruments.ts";
import type { MarketData } from "../src/marketdata.ts";
import { MarketService } from "../src/market/service.ts";
import { MarketStore } from "../src/market/store.ts";
import { bs, impliedVol, parseActions, parseCash, parseDerivs, parseFeed, parseRenames, unzipFirst } from "../src/market/sources.ts";
import { addDays, isSession, isTradingDay, lastCompleteDay, marketOpen, nextSession, nextTradingDay, prevTradingDay } from "../src/market/calendar.ts";
import { parsePurpose } from "../src/market/actions.ts";
import { monthlyExpiry, planCost, rollsBetween, roundTrip, slipTier, tradeCost } from "../src/market/costs.ts";
import { detect, mirror, prepare } from "../src/market/engines.ts";
import { MODE_RULES, levelsFor } from "../src/market/modes.ts";
import { demergerNear, edges, loadUniverse, reality, replay, simulate, stat, type Edge, type Reality, type Opportunity, type Trade } from "../src/market/analysis.ts";
import { DEFAULT_RISK, decide, type DecisionInput } from "../src/market/decide.ts";
import { BrokerReader, seal, unseal } from "../src/market/broker.ts";
import { SKILL_IDS, marketEvidence } from "../src/market/skills.ts";
import type { Bar } from "../src/market/types.ts";
import { createAdapter, ACCOUNT_PATHS, OUTBOUND_PATHS } from "../../adapter/src/adapter.ts";

const T = (d: string) => Date.parse(`${d}T00:00:00Z`) / 1000;
const ist = (d: string, hm: string) => Date.parse(`${d}T${hm}:00+05:30`);
const DAY = "2026-12-24", NEXT = "2026-12-28";
const days: string[] = []; for (let d = DAY; days.length < 120; d = addDays(d, -1)) if (isSession(d)) days.unshift(d);
const STOCKS = 210, sym = (k: number) => `STK${String(k).padStart(3, "0")}`;
/** Gentle rising waves; STK000 breaks out on the last day with heavy volume. */
function bar(k: number, i: number) { const px = (j: number) => 500 + k + j * 0.6 + 6 * Math.sin((j + k) / 5); const I = days.indexOf(DAY); let c = px(i), o = px(i - 1), v = 1_000_000 + 1000 * k, prev = o; const jump = () => { let h = 0; for (let j = I - 20; j < I; j++) h = Math.max(h, Math.max(px(j), px(j - 1)) + 6); return h + 3; }; if (k === 0 && i === I) { c = jump(); v = 3_000_000; } if (k === 0 && i === I + 1) prev = o = jump(); const r = (n: number) => Math.round(n * 100) / 100; return { o: r(o), h: r(Math.max(o, c) + 6), l: r(Math.min(o, c) - 6), c: r(c), prev: r(prev), v }; }
const M = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"], nd = (d: string) => `${d.slice(8)}-${M[Number(d.slice(5, 7)) - 1]}-${d.slice(0, 4)}`;
function cashCsv(d: string) { const i = days.indexOf(d), rows = ["SYMBOL, SERIES, DATE1, PREV_CLOSE, OPEN_PRICE, HIGH_PRICE, LOW_PRICE, LAST_PRICE, CLOSE_PRICE, AVG_PRICE, TTL_TRD_QNTY, TURNOVER_LACS, NO_OF_TRADES, DELIV_QTY, DELIV_PER"]; for (let k = 0; k < 520; k++) { const b = bar(k, i); rows.push(`${sym(k)}, EQ, ${nd(d)}, ${b.prev}, ${b.o}, ${b.h}, ${b.l}, ${b.c}, ${b.c}, ${b.c}, ${b.v}, ${(b.v * b.c) / 1e5}, 9, 9, 55.5`); } return rows.join("\n"); }
function zip(text: string, name = "a.csv") { const raw = Buffer.from(text), z = deflateRawSync(raw), n = Buffer.from(name), l = Buffer.alloc(30), c = Buffer.alloc(46), e = Buffer.alloc(22); l.writeUInt32LE(0x04034b50); l.writeUInt16LE(8, 8); l.writeUInt16LE(n.length, 26); c.writeUInt32LE(0x02014b50); c.writeUInt16LE(8, 10); c.writeUInt32LE(crc32(raw), 16); c.writeUInt32LE(z.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(n.length, 28); e.writeUInt32LE(0x06054b50); e.writeUInt32LE(30 + n.length + z.length, 16); return Buffer.concat([l, n, z, c, n, e]); }
const FH = "TradDt,BizDt,Sgmt,Src,FinInstrmTp,FinInstrmId,ISIN,TckrSymb,SctySrs,XpryDt,FininstrmActlXpryDt,StrkPric,OptnTp,FinInstrmNm,OpnPric,HghPric,LwPric,ClsPric,LastPric,PrvsClsgPric,UndrlygPric,SttlmPric,OpnIntrst,ChngInOpnIntrst,TtlTradgVol,TtlTrfVal,TtlNbOfTxsExctd,SsnId,NewBrdLotQty";
const fr = (d: string, t: string, s: string, k: string, o: string, c: number, oi: number, ch: number) => `${d},${d},FO,NSE,${t},1,,${s},,2027-01-28,2027-01-28,${k},${o},x,1,1,1,${c},1,1,625,1,${oi},${ch},50,1,1,F1,100`;
const foCsv = (d: string) => [FH, fr(d, "STF", "STK000", "", "", 626, 1100, 100), fr(d, "STO", "STK000", "620", "CE", 20, 500, 0), fr(d, "STO", "STK000", "620", "PE", 12, 1000, 0)].join("\n");
const feed = (t: string, x: string, dt: string) => `<rss><channel><title>x</title><item><title>${t}</title><link>javascript:alert(1)</link><description>${x}</description><pubDate>${dt}</pubDate></item></channel></rss>`;
const CAH = "SERIES,SYMBOL,SECURITY,RECORD_DT,BC_STRT_DT,BC_END_DT,EX_DT,ND_STRT_DT,ND_END_DT,PURPOSE";
const RENAMES = [...Array.from({ length: 120 }, (_, k) => `Old ${k},OLDX${k},NEWX${k},07-AUG-2003`), ",OLDNAME,A,23-DEC-2026", "Two Steps,FIRST,OLDNAME,22-DEC-2026"].join("\n");
let nseCalls: string[] = [], latest = DAY;
const nse: typeof fetch = async (u, init) => {
  const p = String(u); nseCalls.push(`${init?.method ?? "GET"} ${p}`); assert.ok(p.startsWith("https://nsearchives.nseindia.com/"), p); let m; const ok = (b: string | Buffer) => new Response(b as BodyInit), no = () => new Response("", { status: 404 }), has = (d: string) => days.includes(d) && d <= latest;
  if ((m = /full_(\d\d)(\d\d)(\d{4})/.exec(p))) { const d = `${m[3]}-${m[2]}-${m[1]}`; return has(d) ? ok(cashCsv(d)) : no(); }
  if ((m = /close_all_(\d\d)(\d\d)(\d{4})/.exec(p))) { const d = `${m[3]}-${m[2]}-${m[1]}`, i = days.indexOf(d); return has(d) ? ok(`Index Name,Index Date,O,H,L,C\nNifty 50,${m[1]}-${m[2]}-${m[3]},${20000 + i * 20},${20030 + i * 20},${19990 + i * 20},${20020 + i * 20}\nIndia VIX,${m[1]}-${m[2]}-${m[3]},13,14,12,13`) : no(); }
  if ((m = /0_0_0_(\d{4})(\d\d)(\d\d)/.exec(p))) { const d = `${m[1]}-${m[2]}-${m[3]}`; return has(d) ? ok(zip(foCsv(d))) : no(); }
  if ((m = /PR(\d\d)(\d\d)(\d\d)\.zip/.exec(p))) { const d = `20${m[3]}-${m[2]}-${m[1]}`; return has(d) ? ok(zip(`${CAH}\nEQ,NOTFNO,X,${d},,,${d},,,BONUS 1:1`, `bc${m[1]}${m[2]}20${m[3]}.csv`)) : no(); }
  if (p.includes("mktlots")) return ok(["U,SYMBOL,DEC", ...Array.from({ length: STOCKS }, (_, k) => `Stock ${k} Limited,${sym(k)},100`)].join("\n"));
  if (p.includes("nifty500")) return ok(["Company,Industry,Symbol", ...Array.from({ length: STOCKS }, (_, k) => `Stock ${k},Sector${k % 7},${sym(k)}`)].join("\n"));
  if (p.includes("symbolchange")) return ok(RENAMES);
  if (p.includes("secban")) return ok("Securities in Ban For Trade Date 28-DEC-2026:\n1,STK009");
  if (p.includes("Board_Meetings")) return ok(feed("Stock 1 Limited", "RESULTS meeting 29-Dec-2026", "24-Dec-2026 10:00:00")); return ok(feed("Stock 0 Ltd", "<b>Order</b> win", "24-Dec-2026 09:00:00"));
};
let candles: (sym: string) => Bar[] = () => [];
let dir: string, store: Store, clock = ist("2026-12-27", "20:00"), quote: Record<string, number> = {}, volume = 5000;
const fakeMd: MarketData = { configured: true, async quote(_u, q) { const p = quote[q.symbol] ?? 500; return { state: "ok", source: "openalgo", data: { source: "openalgo", as_of: new Date(clock).toISOString(), exchange: q.exchange, symbol: q.symbol, ltp: p, open: p - 3, high: p + 1, low: p - 4, prev_close: p, volume, bid: null, ask: null, traded_at: new Date(clock).toISOString() } }; },
  async history(_u, q) { const b = candles(q.symbol); if (b.length) return { state: "ok", source: "openalgo", data: { source: "openalgo", as_of: new Date(clock).toISOString(), exchange: q.exchange, symbol: q.symbol, interval: q.interval, candles: b.map((x) => ({ time: x.time, open: x.open, high: x.high, low: x.low, close: x.close, volume: x.volume })) } }; return { state: "unavailable", source: "openalgo", reason: `none for ${q.symbol}` }; }, async symbol() { throw new Error("unused"); }, async expiries() { throw new Error("unused"); }, async ping() { return { state: "ok", source: "openalgo", data: { broker: "x", as_of: "" } }; }, status: () => ({ configured: true, last_success_at: null, last_error: null, last_ping: null }) };
const env = (x: Record<string, string> = {}) => loadConfig({ BREAKOUT_ENV: "test", BREAKOUT_PUBLIC_ORIGIN: "http://b.test", BREAKOUT_COOKIE_SECURE: "false", BREAKOUT_DB_PATH: join(dir, "m.db"), BREAKOUT_LOGIN_RATE_PER_MIN: "1000", BREAKOUT_MARKET_ENABLED: "true", BREAKOUT_MARKET_AUDIENCE: "all", BREAKOUT_PLANS_AUDIENCE: "all", BREAKOUT_FEED_SCOPE: "licensed_shared", BREAKOUT_MARKET_HISTORY_DAYS: "115", BREAKOUT_SECRET_KEY: "s".repeat(40), ...x });
let svc: MarketService, app: ReturnType<typeof createApp>; const cookies: Record<string, string> = {}, ids: Record<string, string> = {};
const call = async (who: string, path: string, method = "GET", body?: unknown, a = app) => { const r = await a.request(`http://b.test/api${path}`, { method, headers: { origin: "http://b.test", cookie: cookies[who]!, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => null) as any }; };
before(async () => {
  dir = mkdtempSync(join(tmpdir(), "bo-market-")); store = new Store(join(dir, "m.db")); const cfg = env();
  svc = new MarketService({ cfg, store, marketdata: fakeMd, fetch: nse, now: () => clock }); app = createApp({ cfg, store, gateway: createGateway(cfg), marketdata: fakeMd, market: svc });
  for (const u of ["alice", "bob", "root"]) { ids[u] = randomUUID(); store.createUser(ids[u]!, u, await hashPassword("a-long-password-1")); if (u === "root") store.setRole(u, "admin"); const r = await app.request("http://b.test/api/auth/login", { method: "POST", headers: { origin: "http://b.test", "content-type": "application/json" }, body: JSON.stringify({ username: u, password: "a-long-password-1" }) }); cookies[u] = r.headers.get("set-cookie")!.split(";")[0]!; }
  await svc.daily();
});
after(() => { svc.stop(); store.close(); rmSync(dir, { recursive: true, force: true }); });

// --- no execution -------------------------------------------------------------------
test("X1 no source file names an order-placing endpoint or function", () => {
  const roots = ["../src", "../src/market", "../src/bridge", "../../adapter/src", "../../frontend/src", "../../frontend/src/views"], bad = /place_?order|modify_?order|cancel_?(all)?_?order|close_?position\b|basket_?order|split_?order|smart_?order|\/order\/(place|modify|cancel)/i;
  for (const r of roots) for (const f of readdirSync(new URL(r, import.meta.url)).filter((x) => /\.tsx?$/.test(x))) { const code = readFileSync(new URL(`${r}/${f}`, import.meta.url), "utf8").replace(/^\s*(\/\/|\*|\/\*).*$/gm, ""); assert.doesNotMatch(code, bad, `${r}/${f}`); }
});
test("X2 the adapter can reach read endpoints only, and account reads are off by default", async () => {
  const allowed = [...OUTBOUND_PATHS, ...ACCOUNT_PATHS] as string[]; assert.deepEqual(allowed.filter((p) => !/\/(quotes|history|symbol|expiry|ping|positionbook|holdings|orderbook)$/.test(p)), []);
  const seen: string[] = [], up: typeof fetch = async (u) => { const p = new URL(String(u)).pathname; seen.push(p); const d = p.endsWith("positionbook") ? [{ symbol: "SBIN", exchange: "NSE", product: "MIS", quantity: "-5", average_price: "800.5", ltp: "790", pnl: "52.5", account: "SECRET" }] : p.endsWith("holdings") ? { holdings: [] } : p.endsWith("orderbook") ? { orders: [{ symbol: "SBIN", action: "SELL", quantity: 5, price: 0, order_status: "complete", timestamp: "t", orderid: "9" }] } : {}; return new Response(JSON.stringify({ status: "success", data: d })); };
  for (const on of [false, true]) {
    const ad = createAdapter({ openalgoBaseUrl: "http://o", openalgoApiKey: "k", hmacKey: "h".repeat(32), fetchImpl: up, audit: () => {}, accountRead: on }), srv = createServer((q, r) => void ad.handle(q, r)); await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r)); const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    try {
      const b = new BrokerReader(store, "s".repeat(40)); b.connect(ids.alice!, "test", url, "h".repeat(32)); await b.refresh(ids.alice!); const v = b.view(ids.alice!);
      if (!on) { assert.equal(v.state, "error"); assert.equal(seen.length, 0); } else { assert.equal(v.state, "ok"); assert.equal(v.account!.positions[0]!.qty, -5); assert.doesNotMatch(JSON.stringify(v), /SECRET|orderid/); assert.equal(b.view(ids.alice!, Date.now() + 200_000).state, "stale"); assert.equal(b.view(ids.bob!).state, "not_connected"); }
      for (const p of ["/v1/placeorder", "/v1/order", "/v1/cancelorder"]) assert.equal((await fetch(url + p, { method: "POST", body: "{}" })).status, 404);
      b.disconnect(ids.alice!);
    } finally { srv.close(); }
  }
  assert.deepEqual([...new Set(seen)].sort(), [...ACCOUNT_PATHS].sort());
});
test("X3 the API has no order route, and the AI is given no tools", async () => {
  for (const p of ["/orders", "/order", "/broker/order", "/broker/orders", "/market/execute", "/book/x/execute"]) for (const m of ["POST", "PUT", "DELETE"]) assert.equal((await call("root", p, m, {})).status, 404, `${m} ${p}`);
  const { enabledToolSet } = await import("../src/tools.ts"); assert.deepEqual(enabledToolSet(), {});
});
test("X4 the worker only ever sends GET requests to NSE", () => { assert.ok(nseCalls.length > 100); assert.deepEqual(nseCalls.filter((c) => !c.startsWith("GET ")), []); });

// --- data -----------------------------------------------------------------------------
test("D1 calendar: weekends, listed holidays and unknown years do not trade", () => {
  assert.equal(isTradingDay("2026-12-25"), false); assert.equal(isTradingDay("2026-12-27"), false); assert.equal(isTradingDay(NEXT), true); assert.equal(isTradingDay("2029-01-02"), false); assert.equal(nextTradingDay(DAY), NEXT); assert.equal(lastCompleteDay(ist(NEXT, "16:00")), DAY); assert.equal(lastCompleteDay(ist(NEXT, "19:30")), NEXT); assert.equal(marketOpen(ist(NEXT, "09:14")), false); assert.equal(marketOpen(ist(NEXT, "15:29")), true); assert.match(sessionClock(new Date(ist("2026-12-25", "11:00"))).label, /holiday/);
});
test("D2 files for another date, short files and damaged archives are refused", () => { assert.throws(() => parseCash(cashCsv(DAY), "2026-12-23"), /another date/); assert.throws(() => parseCash(cashCsv(DAY).split("\n").slice(0, 100).join("\n"), DAY), /incomplete/); assert.throws(() => parseDerivs(foCsv(DAY), "2026-12-23"), /another date/); assert.throws(() => unzipFirst(Buffer.from("not a zip file at all, really not")), /damaged/); });
test("D3 derivative context is computed from open interest", () => { const r = parseDerivs(unzipFirst(zip(foCsv(DAY))), DAY)[0]!; assert.equal(r.pcr, 2); assert.equal(r.call_wall, 620); assert.equal(r.fut_oi_chg, 100); assert.equal(r.lot, 100); assert.ok(r.atm_iv! > 10 && r.atm_iv! < 60); const v = impliedVol(true, 100, 100, 0.25, bs(true, 100, 100, 0.25, 0.3))!; assert.ok(Math.abs(v - 0.3) < 1e-4); });
test("D4 feed text is stripped of markup and unknown links", () => { const e = parseFeed("announcement", feed("A &amp; B", "<b>x</b><script>y</script>", "24-Dec-2026 09:00:00"))[0]!; assert.equal(e.title, "A & B"); assert.doesNotMatch(e.detail, /[<>]/); assert.equal(e.url, ""); assert.equal(e.published_at, "2026-12-24T09:00:00+05:30"); });
test("D6 ingestion stored every session, is repeatable, and reports health", async () => { assert.equal(svc.ms.latestDay("cash"), DAY); assert.equal(svc.ms.countDays("cash"), 115); const n = nseCalls.length; await svc.daily(); assert.ok(nseCalls.length - n <= 4, "stored days are not fetched again"); assert.equal(svc.ms.healthAll().find((h) => h.source === "nse_cash_eod")!.state, "ok"); });

// --- corporate actions ------------------------------------------------------------------
const near = (a: number, b: number, e = 1e-9) => assert.ok(Math.abs(a - b) <= e * Math.max(1, Math.abs(b)), `${a} vs ${b}`);
/** A store with one stock "A": raw rows as NSE prints them (previous close NOT restated) plus the action files. */
function caStore(rows: [string, number, number, number, number, number][], acts: [string, string, string][] = [], sym = "A") {
  const s = new Store(":memory:"), m = new MarketStore(s), keep = new Set([sym]); let prev = rows[0]![4];
  for (const [d, o, h, l, c, v] of rows) { m.saveCash(d, [{ symbol: sym, o, h, l, c, prev, v, turnover: c * v, deliv: 50 }], keep); prev = c; }
  for (const [file, ex, purpose] of acts) m.saveActions(file, [{ symbol: sym, ex_date: ex, purpose }], keep); return { s, m };
}
const E1 = "2026-12-21", E2 = "2026-12-22", E3 = "2026-12-23", E4 = "2026-12-24";
test("A1 every purpose format NSE used in two years is understood", () => {
  const k = (p: string, s = "X", d = E3) => parsePurpose({ symbol: s, ex_date: d, purpose: p });
  for (const [p, a, b] of [["FVSPLT FRM RS 10 TO RS 2", 10, 2], ["FV SPLT FRM RS 10 TO RE 1", 10, 1], ["FV SPLT FRM RS 2 TO RE 1", 2, 1]] as const) assert.deepEqual(k(p), { kind: "split", a, b });
  assert.deepEqual(k("BONUS 3:1"), { kind: "bonus", a: 3, b: 1 }); assert.equal(k("DEMERGER").kind, "demerger");
  for (const [p, amt] of [["DIV - RE 0.70 PER SH", 0.7], ["INTDIV- RS10 SPLDV RS 66", 76], ["DIV/SP DIV - RS 5.50 & 1", 6.5], ["DIVSPDV - RS 3 & RS 2", 5], ["INTDIV-RS11/SPLDIV-RS46", 57], ["AGM/DIV - RS 512 PER SH", 512]] as const) near(k(p).amount!, amt);
  assert.equal(k("BUY BACK").kind, "none"); assert.equal(k("ANNUAL GENERAL MEETING").kind, "none"); assert.equal(k("ANNUAL GENERAL MEETING/BONUS 1:1 SCHEME").kind, "review"); assert.equal(k("RIGHTS 3:25@PRM RS 1799", "ADANIENT", "2025-11-17").kind, "rights");
  for (const p of ["RIGHTS 1:5@PRM RS 90", "SCHEME OF ARRANGEMENT", "CAPITAL REDUCTION", "SCH AGMT-BONUS NCRPS 4:1", "SOMETHING NEW", "FVSPLT FRM RS 2 TO RS 10"]) assert.equal(k(p).kind, "review", p);
});
test("A2 split, bonus, both on one day: price and volume both adjust; raw stays as published", () => {
  for (const [acts, f] of [[["FVSPLT FRM RS 10 TO RS 2"], 5], [["BONUS 1:1"], 2], [["BONUS 1:4"], 1.25], [["FVSPLT FRM RS 10 TO RS 2", "BONUS 3:1"], 20]] as const) {
    const { s, m } = caStore([[E2, 990, 1010, 980, 1000, 10], [E3, 1000 / f, 1030 / f, 990 / f, 1020 / f, 10 * f]], acts.map((p) => [E3, E3, p] as [string, string, string])); const b = m.series().get("A")!.bars;
    near(b[0]!.close, 1000 / f); near(b[0]!.high, 1010 / f); near(b[0]!.volume, 10 * f); near(b[1]!.close / b[0]!.close, 1.02); near(b[1]!.volume, 10 * f); assert.equal(m.blocked().size, 0);
    assert.deepEqual({ ...s.db.prepare("SELECT o,h,l,c,v FROM md_bars WHERE date = ?").get(E2) }, { o: 990, h: 1010, l: 980, c: 1000, v: 10 }); s.close();
  }
});
test("A3 demerger and rights change price only; no cash dividend of any size changes the price series", () => {
  const go = (p: string, open: number, sym = "A", ex = E3) => { const days = ex === E3 ? [E2, E3] : ["2025-11-14", ex]; const { s, m } = caStore([[days[0]!, 1000, 1000, 1000, 1000, 10], [days[1]!, open, open, open, open, 12]], [[ex, ex, p]], sym); const b = m.series().get(sym)!.bars; s.close(); return b; };
  let b = go("DEMERGER", 600); near(b[0]!.close, 600); assert.equal(b[0]!.volume, 10); for (const rs of [1, 19, 40, 150]) { b = go(`DIV - RS ${rs} PER SH`, 1000 - rs); assert.equal(b[0]!.close, 1000); assert.equal(b[0]!.volume, 10); }
  b = go("RIGHTS 3:25@PRM RS 799", 975, "ADANIENT", "2025-11-17"); near(b[0]!.close, (25 * 1000 + 3 * 800) / 28); assert.equal(b[0]!.volume, 10);
});
test("A3b an amount written before the currency is read", () => { assert.deepEqual(parsePurpose({ symbol: "A", ex_date: E1, purpose: "AGM/DIV - 5 RS PER SH" }), { kind: "dividend", amount: 5 }); assert.equal(parsePurpose({ symbol: "M&MFIN", ex_date: "2025-05-14", purpose: "RIGHTS 1:8 @PRM RS 192/-" }).premium, 192); });
test("A4 an unexplained jump, unknown terms or a doubled entry leaves the stock out; nothing is guessed", () => {
  const rows: Parameters<typeof caStore>[0] = [[E2, 1000, 1000, 1000, 1000, 10], [E3, 200, 200, 200, 200, 50]];
  for (const acts of [[], [[E3, E3, "SCHEME OF ARRANGEMENT"]], [[E3, E3, "FVSPLT FRM RS 10 TO RS 2"], [E3, E3, "FV SPLT FRM RS 10 TO RS 2"]]] as [string, string, string][][]) { const { s, m } = caStore(rows, acts); assert.equal(m.series().has("A"), false); assert.equal(m.blocked().size, 1); assert.equal((s.db.prepare("SELECT c FROM md_bars_adj WHERE date = ?").get(E2) as { c: number }).c, 1000 * (acts.length === 2 ? 0.2 : 1)); s.close(); }
});
test("A5 a postponed action is not applied, and a future one waits for its ex-date", () => {
  let x = caStore([[E1, 100, 100, 100, 100, 1], [E2, 100, 100, 100, 100, 1], [E3, 101, 101, 101, 101, 1]], [[E1, E2, "BONUS 1:1"]]); x.m.saveActions(E2, [], new Set(["A"])); assert.equal(x.m.series().get("A")!.bars[0]!.close, 100); assert.equal(x.m.actions()[0]!.status, "not_confirmed"); x.s.close();
  x = caStore([[E2, 100, 100, 100, 100, 1], [E3, 101, 101, 101, 101, 1]], [[E3, E4, "BONUS 1:1"]]); assert.equal(x.m.series().get("A")!.bars[0]!.close, 100); assert.equal(x.m.actions()[0]!.status, "future"); assert.equal(x.m.actionBetween("A", E3, E4), true); assert.equal(x.m.actionBetween("A", E2, E3), false);
  x.m.saveCash(E4, [{ symbol: "A", o: 50, h: 51, l: 50, c: 51, prev: 101, v: 2, turnover: null, deliv: null }], new Set(["A"])); near(x.m.series().get("A")!.bars[0]!.close, 50); x.s.close();
});
/** 110 sessions of a gentle uptrend; optionally NSE prints everything from the split day at a fifth of the price. */
const wave = (split: number | null) => days.slice(-110).map((d, i): [string, number, number, number, number, number] => { const px = (j: number) => 1000 + j * 1.2 + 12 * Math.sin(j / 4), f = split !== null && i >= split ? 5 : 1, o = px(i - 1), c = px(i); return [d, o / f, (Math.max(o, c) + 8) / f, (Math.min(o, c) - 8) / f, c / f, (1000 + 400 * Math.sin(i)) * f]; });
const signals = (b: Bar[]) => (["LONG", "SHORT"] as const).map((side) => { const p = prepare(side === "LONG" ? b : mirror(b)); return b.map((_, i) => detect(p, i).map((g) => `${g.setup}:${g.volRatio}`)); });
test("A6 a split creates no false crash, breakdown or SHORT; signals equal those of the unsplit stock", () => {
  const ex = days.slice(-110)[90]!, a = caStore(wave(null)), b = caStore(wave(90), [[ex, ex, "FVSPLT FRM RS 10 TO RS 2"]]), A = a.m.series().get("A")!.bars, Bx = b.m.series().get("A")!.bars; assert.deepEqual(signals(Bx), signals(A)); a.s.close(); b.s.close();
  const raw = wave(90).map(([d, open, high, low, close, volume]) => ({ time: T(d), open, high, low, close, volume })); assert.notDeepEqual(signals(raw), signals(A), "the test would notice an unadjusted split");
});
test("A7 no look-ahead: signals up to a day are the same with or without knowing what came later", () => {
  const ex = days.slice(-110)[90]!, rows = wave(90), act: [string, string, string][] = [[ex, ex, "FVSPLT FRM RS 10 TO RS 2"]], full = caStore(rows, act), F = signals(full.m.series().get("A")!.bars);
  for (const n of [70, 89, 90, 91, 100]) { const cut = caStore(rows.slice(0, n), n > 90 ? act : [[rows[n - 1]![0], ex, "FVSPLT FRM RS 10 TO RS 2"]]), C = signals(cut.m.series().get("A")!.bars); assert.deepEqual(C, F.map((x) => x.slice(0, n)), `cut at ${n}`); cut.s.close(); } full.s.close();
});
test("A8 levels can never be negative or out of order", () => {
  const g = { setup: "breakout" as const, level: 0, entry: "market" as const, trigger: 0, volRatio: 1, why: "" }, wild = Array.from({ length: 61 }, (_, i): Bar => ({ time: i, open: 100, high: 160, low: 40, close: 100, volume: 1 }));
  for (const side of ["LONG", "SHORT"] as const) { const b = side === "LONG" ? wild : mirror(wild), p = prepare(b), t = b[60]!.close; for (const m of Object.values(MODE_RULES)) { const l = levelsFor(m, p, 60, { ...g, level: t, trigger: t }); if (l) { assert.ok([l.stop, l.target, l.zone_low, l.zone_high].every((x) => Math.sign(x) === Math.sign(t))); assert.ok(l.stop < l.zone_low && l.zone_low <= l.zone_high && l.zone_high < l.target); } } }
  assert.equal(levelsFor(MODE_RULES.delivery, prepare(mirror(wild)), 60, { ...g, level: -100, trigger: -100 }), null);
});
test("A9 calendar: special weekend sessions count; weekends and holidays never do, even when NSE serves an old file", async () => {
  for (const d of ["2025-02-01", "2026-02-01", "2026-11-08"]) assert.equal(isSession(d), true); for (const d of ["2025-02-02", "2025-08-15", "2025-10-22", "2026-01-26", "2026-12-25", "2026-12-27"]) assert.equal(isSession(d), false); assert.equal(isSession("2025-10-21"), true); assert.equal(isTradingDay("2026-11-08"), false);
  assert.ok(!nseCalls.some((c) => c.includes("25122026"))); assert.ok(nseCalls.some((c) => c.includes("full_08112026")));
  assert.throws(() => parseCash(cashCsv(DAY), "2026-12-25"), /another date/);
});
test("A10 duplicates are refused, order does not matter, and BE is used only without EQ", () => {
  const csv = cashCsv(DAY); assert.throws(() => parseCash(`${csv}\n${csv.split("\n")[1]}`, DAY), /twice/); const be = csv.replace("STK001, EQ", "STK001, BE"); assert.equal(parseCash(be, DAY).filter((r) => r.symbol === "STK001").length, 1); assert.equal(parseCash(`${csv}\n${be.split("\n")[2]}`, DAY).filter((r) => r.symbol === "STK001").length, 1);
  const rows = wave(90), ex = days.slice(-110)[90]!, act: [string, string, string][] = [[ex, ex, "FVSPLT FRM RS 10 TO RS 2"]], a = caStore(rows, act), b = caStore([...rows].reverse(), act); b.m.saveCash(rows[0]![0], [{ symbol: "A", o: rows[0]![1], h: rows[0]![2], l: rows[0]![3], c: rows[0]![4], prev: 1, v: rows[0]![5], turnover: null, deliv: 50 }], new Set(["A"])); assert.deepEqual(b.m.series().get("A")!.bars, a.m.series().get("A")!.bars); a.s.close(); b.s.close();
  assert.deepEqual(parseActions(`${CAH}\nEQ,A,X,26/08/2025, , ,26/08/2025, , ,BONUS 1:1   \nEQ,A,X,26/08/2025, , ,26/08/2025, , ,BONUS 1:1\nBE,A,X,26/08/2025, , ,26/08/2025, , ,BONUS 1:1`), [{ symbol: "A", ex_date: "2025-08-26", purpose: "BONUS 1:1" }]);
});
test("A11 invalidated results are kept unchanged, are not used, and no code path edits or deletes them", () => {
  const s = new Store(":memory:"), m = new MarketStore(s); s.db.prepare("INSERT INTO opportunities (id,as_of,symbol,mode,side,setup,score,body,status,created_at,updated_at) VALUES ('x','2026-12-24','A','swing','SHORT','breakout',1,'{}','waiting','t','t')").run(); s.db.prepare("INSERT INTO edge_stats VALUES ('k','{}','t')").run(); const was = JSON.stringify(s.db.prepare("SELECT * FROM opportunities").get());
  assert.deepEqual(m.invalidate("b1", "test"), { opportunities: 1, edge_stats: 1 }); assert.equal((s.db.prepare("SELECT COUNT(*) n FROM opportunities").get() as { n: number }).n, 0); const r = s.db.prepare("SELECT label, original FROM invalidated_records WHERE kind = 'opportunities'").get() as { label: string; original: string }; assert.equal(r.label, "INVALIDATED"); assert.equal(r.original, was);
  assert.throws(() => m.invalidate("b1", "again") && m.invalidate("b1", "again") && s.db.exec("INSERT INTO invalidated_records SELECT * FROM invalidated_records")); s.close();
  const root = new URL("../src/", import.meta.url), src = readdirSync(root, { recursive: true }).map(String).filter((f) => f.endsWith(".ts")).map((f) => readFileSync(new URL(f, root), "utf8")).join("\n"); assert.ok(src.includes("INSERT INTO invalidated_records")); assert.ok(!/(DELETE FROM|UPDATE|REPLACE INTO|DROP TABLE|ALTER TABLE)\s+invalidated_records/i.test(src), "no code path edits or deletes the archive");
});

test("A12 the next session is today until the market opens, in Indian time, from the exchange calendar", () => {
  for (const [d, hm, want] of [["2026-12-27", "23:00", "2026-12-28"], ["2026-12-28", "00:05", "2026-12-28"], ["2026-12-28", "09:14", "2026-12-28"], ["2026-12-28", "09:15", "2026-12-29"], ["2026-12-28", "16:00", "2026-12-29"], ["2026-12-24", "18:00", "2026-12-28"], ["2026-12-25", "08:00", "2026-12-28"], ["2026-01-26", "08:00", "2026-01-27"]] as const) assert.equal(nextSession(ist(d, hm)), want, `${d} ${hm}`);
});
test("A13 a renamed share keeps its history, actions, contracts and open positions; other shares are untouched", () => {
  const list = parseRenames(RENAMES); assert.equal(list.at(-1)!.to, "A"); assert.throws(() => parseRenames("a,b,c,01-JAN-2020"), /incomplete/);
  const s = new Store(":memory:"), m = new MarketStore(s), row = (symbol: string, c: number) => ({ symbol, o: c, h: c, l: c, c, prev: c, v: 5, turnover: null, deliv: null });
  m.saveInstruments([{ symbol: "FIRST", name: "x", sector: null, lot: 1 }]); m.saveCash(E1, [row("FIRST", 100), row("B", 7)], new Set(["FIRST", "B"])); m.saveActions(E1, [{ symbol: "FIRST", ex_date: E1, purpose: "DIV - RS 1 PER SH" }], new Set(["FIRST"]));
  m.saveInstruments([{ symbol: "A", name: "x", sector: null, lot: 1 }]); m.saveInstruments([{ symbol: "OLDNAME", name: "x", sector: null, lot: 1 }]); assert.equal(m.useRenames(list), 2); assert.equal(m.useRenames(list), 0, "running it again changes nothing");
  m.saveCash(E2, [row("OLDNAME", 101)], new Set(["A", "B"])); m.saveCash(E3, [row("A", 102), row("OLDNAME", 555)], new Set(["A", "B"])); // the old name is free for another share from the change date
  assert.deepEqual((s.db.prepare("SELECT date, c FROM md_bars WHERE symbol = 'A' ORDER BY date").all() as { date: string; c: number }[]).map((r) => [r.date, r.c]), [[E1, 100], [E2, 101], [E3, 102]]); assert.equal(m.actions().filter((x) => x.symbol === "A").length, 1);
  assert.equal((s.db.prepare("SELECT COUNT(*) n FROM md_bars WHERE symbol = 'B'").get() as { n: number }).n, 1); s.close();
});
test("A14 nothing rests on a demerger: no idea or result within 200 sessions after it, or held across it", () => {
  const near = (d: number[], i: number, x?: number) => demergerNear({ demergers: d }, i, x); assert.equal(near([100], 100), true); assert.equal(near([100], 300), true); assert.equal(near([100], 301), false); assert.equal(near([100], 99), false); assert.equal(near([100], 95, 99), false); assert.equal(near([100], 95, 100), true); assert.equal(near([], 5), false);
  const ex = days.slice(-110)[90]!, x = caStore(wave(null), [[ex, ex, "DEMERGER"]]); assert.deepEqual(x.m.series().get("A")!.demergers, [90]); x.s.close();
});
test("A15 end-of-day prices are never called live, and nothing that needs a live feed is offered without one", () => {
  const s = new Store(":memory:"), cfg = env(), v = new MarketService({ cfg, store: s, marketdata: { configured: false } as never, now: () => ist(NEXT, "10:00") }); let d = v.dataState(); assert.deepEqual([d.live, d.intraday_btst, d.stop_checks, d.latest_close, d.stale], ["not_connected", false, "evening", null, true]);
  v.ms.saveCash(DAY, [], new Set()); v.ms.health("live_prices", "ok", "left over"); d = v.dataState(); assert.equal(d.live, "not_connected", "an old health record is not a connection"); assert.equal(d.latest_close, DAY); assert.equal(d.stale, false); s.close();
});

// --- engines and costs ------------------------------------------------------------------
test("E1 delivery charges match a hand calculation", () => { const c = roundTrip("EQ_D", "LONG", 100, 1000, 1100); assert.equal(c.stt, 210); assert.equal(c.stamp, 15); assert.equal(c.brokerage, 60); assert.equal(c.exchange, 6.45); assert.equal(c.gst, 12); assert.equal(c.dp, 23.6); assert.equal(c.charges, 327.26); assert.equal(roundTrip("EQ_I", "LONG", 10, 100, 100).brokerage, 1.2); });
test("E2 setups never look at later bars", () => { const b: Bar[] = Array.from({ length: 120 }, (_, i) => { const x = bar(0, i); return { time: i, open: x.o, high: x.h, low: x.l, close: x.c, volume: x.v }; }); for (const i of [80, 100, 118, 119]) assert.deepEqual(detect(prepare(b), i), detect(prepare(b.slice(0, i + 1)), i)); });
test("E3 the breakout is found, and its mirror image is a breakdown", () => { const b = svc.universe()!.stocks.get("STK000")!.prep.b, i = b.length - 1; assert.ok(detect(prepare(b), i).some((s) => s.setup === "breakout")); const down = b.map((x) => ({ ...x, open: 2000 - x.open, high: 2000 - x.low, low: 2000 - x.high, close: 2000 - x.close })); assert.ok(detect(prepare(mirror(down)), i).some((s) => s.setup === "breakout")); });
test("E4 replay is conservative: stop first, gaps fill at the open, costs always deducted", () => {
  const k = (o: number, h: number, l: number, c: number, t: number): Bar => ({ time: t, open: o, high: h, low: l, close: c, volume: 1 }), L = { trigger: 100, zone_low: 98, zone_high: 102, stop: 95, target: 110, risk: 5 }, m = MODE_RULES.swing, s = { entry: "market" as const };
  const both = simulate([k(100, 100, 100, 100, 1), k(100, 112, 94, 100, 2)], 0, m, s, L, "LONG"); assert.equal(both.state, "stop"); assert.equal(both.grossR, -1); assert.ok(both.netR! < -1);
  const gap = simulate([k(100, 100, 100, 100, 1), k(100, 101, 99, 100, 2), k(90, 91, 89, 90, 3)], 0, m, s, L, "LONG"); assert.equal(gap.exit, 90); assert.equal(gap.grossR, -2);
  assert.equal(simulate([k(100, 100, 100, 100, 1), k(104, 105, 103, 104, 2)], 0, m, s, L, "LONG").state, "expired"); assert.equal(simulate([k(100, 100, 100, 100, 1)], 0, m, s, L, "LONG").state, "waiting");
});
const mk = (n: number, r: (i: number) => number): Trade[] => Array.from({ length: n }, (_, i) => ({ key: "swing:LONG:breakout", symbol: "A", time: T("2025-01-01") + i * 86400, regime: "trend_up", netR: r(i), grossR: r(i), costR: 0, hold: 10 }));
test("E5 evidence rule: a steady edge passes; luck, few trades, clusters and a losing past do not", () => {
  assert.equal(edges(mk(700, (i) => (i % 2 ? 1.2 : -0.6)))[0]!.proven, true); assert.equal(edges(mk(200, (i) => (i % 2 ? 1.2 : -0.6)))[0]!.proven, false); assert.equal(edges(mk(700, (i) => (i % 97 === 0 ? 8 : -0.05)))[0]!.proven, false); assert.equal(edges(mk(700, (i) => (i < 350 ? -0.4 : i % 2 ? 1.2 : -0.6)))[0]!.proven, false);
  const same = mk(300, () => 1).map((t, i) => ({ ...t, time: T("2025-01-01") + 0 * i, netR: i % 2 ? 1 : 0.5 })); assert.ok(stat(same, 5).low === null, "one block gives no confidence bound");
});

// --- replay methodology -----------------------------------------------------------------
const day0 = T("2026-04-20"), kb = (i: number, o: number, h: number, l: number, c: number): Bar => ({ time: day0 + i * 86400, open: o, high: h, low: l, close: c, volume: 1 }), LV = { trigger: 100, zone_low: 98, zone_high: 102, stop: 95, target: 110, risk: 5 }, MKT = { entry: "market" as const }, real = (x: Partial<Reality> = {}): Reality => ({ turnover: 600e7, dividends: [], ended: false, listed: () => true, banned: () => false, expiry: () => false, ...x });
const flat = [kb(0, 100, 101, 99, 100), ...Array.from({ length: 12 }, (_, i) => kb(i + 1, 100, 101, 99, 100))], neg = (b: Bar[]) => mirror(b), SV = { trigger: -100, zone_low: -102, zone_high: -98, stop: -105, target: -90, risk: 5 };
test("M1 a dividend is received by a LONG and owed by a SHORT, once, only when held over the ex-date", () => {
  const run = (side: "LONG" | "SHORT", i: number | null) => simulate(side === "LONG" ? flat : neg(flat), 0, MODE_RULES.swing, MKT, side === "LONG" ? LV : SV, side, Infinity, 3, real({ dividends: i === null ? [] : [{ i, amount: 2 }] })).grossR;
  assert.equal(run("LONG", null), 0); assert.equal(run("LONG", 5), 0.4); assert.equal(run("SHORT", 5), -0.4); assert.equal(run("LONG", 1), 0, "bought on the ex-date: not entitled"); assert.equal(run("LONG", 10), 0.4, "sold at the close of the ex-date: entitled"); assert.equal(run("LONG", 11), 0);
});
test("M2 charges are those of the trade's own day, and slippage follows liquidity and order type", () => {
  const f = (day: string, exec: "open" | "target" | "trigger" | "btst_close" = "open") => ({ day, price: 100, exec }), c = (d1: string, d2: string, turnover = 600e7) => tradeCost("FUT", "SHORT", f(d1), f(d2), turnover, 200_000);
  assert.ok(Math.abs(c("2026-04-01", "2026-04-02") - c("2026-03-30", "2026-03-31") - 0.03) < 1e-9, "futures tax rose from 0.02% to 0.05% on 1 April 2026"); assert.ok(Math.abs(c("2024-10-01", "2024-10-03") - c("2024-09-27", "2024-09-30") - (0.0075 - 2 * 1.18 * 0.00015)) < 1e-9);
  assert.deepEqual([500e7, 499e7, 99e7, 24e7].map(slipTier), [0.05, 0.1, 0.15, 0.25]); const s = (a: "open" | "btst_close" | "trigger", b: "target" | "trigger") => tradeCost("EQ_D", "LONG", f("2026-05-04", a), f("2026-05-05", b), 200e7, 200_000); assert.ok(Math.abs(s("open", "trigger") - s("open", "target") - 0.1) < 1e-9); assert.ok(Math.abs(s("btst_close", "target") - s("open", "target") - 0.1) < 1e-9);
  assert.ok(Math.abs(tradeCost("EQ_D", "LONG", f("2026-05-04"), f("2026-05-05"), 200e7, 200_000) - (200 + 30 + 2 * 1.18 * (30 + 6.14 + 0.2) + 200 + 23.6 + 2 * 200) / 2000) < 1e-9, "hand calculation");
});
test("M3 a short needs a contract: banned or unlisted means no entry, a delisted contract ends the trade, each expiry costs a roll", () => {
  const go = (x: Partial<Reality>) => simulate(neg(flat), 0, MODE_RULES.swing, MKT, SV, "SHORT", Infinity, 3, real(x)), d = (i: number) => new Date((day0 + i * 86400) * 1000).toISOString().slice(0, 10);
  assert.equal(go({ banned: (x) => x === d(1) }).state, "expired"); assert.equal(go({ listed: () => false }).state, "expired"); assert.equal(go({ listed: (x) => x < d(6) }).exitTime, day0 + 5 * 86400); assert.ok(go({ expiry: (x) => x === d(4) }).costR! > go({}).costR! + 0.02); assert.equal(simulate(flat, 0, MODE_RULES.swing, MKT, LV, "LONG", Infinity, 3, real({ banned: () => true, listed: () => false })).state, "time", "a bought share needs no contract");
});
test("M4 a one-price day gives no fill; a share that stops trading is closed at its last price, not dropped", () => {
  const lock = [flat[0]!, kb(1, 101, 101, 101, 101), ...flat.slice(2)]; assert.equal(simulate(lock, 0, MODE_RULES.swing, MKT, LV, "LONG", Infinity, 3, real()).state, "expired");
  const cut = [...flat.slice(0, 5), kb(5, 98, 98, 96, 97)]; assert.equal(simulate(cut, 0, MODE_RULES.swing, MKT, LV, "LONG", Infinity, 3, real()).state, "open"); const e = simulate(cut, 0, MODE_RULES.swing, MKT, LV, "LONG", Infinity, 3, real({ ended: true })); assert.equal(e.exit, 97); assert.equal(e.grossR, -0.6);
});
test("M5 the replay uses the F&O list of each past day, keeps shares that left, and ignores days whose list is unknown", async () => {
  const u = loadUniverse(svc.ms)!, all = [...u.stocks.values()], D = all[0]!.prep.b.map((b) => new Date(b.time * 1000).toISOString().slice(0, 10)), every = (f: (d: string, s: string) => boolean) => new Map(D.map((d) => [d, new Map(all.filter((s) => f(d, s.symbol)).map((s) => [s.symbol, { expiry: null }]))]));
  const full = await replay({ ...u, members: every(() => true), bans: new Set() }); assert.ok(full.length > 50); const half = D[Math.floor(D.length / 2) + 20]!, x = full[0]!.symbol;
  const part = await replay({ ...u, members: every((d, s) => s !== x || d < half), bans: new Set() }); assert.ok(part.filter((t) => t.symbol === x).every((t) => t.time < T(half))); assert.equal(part.filter((t) => t.symbol !== x).length, full.filter((t) => t.symbol !== x).length);
  const moved = await replay({ ...u, stocks: new Map(all.filter((s) => s.symbol !== x).map((s) => [s.symbol, s])), past: new Map([[x, all.find((s) => s.symbol === x)!]]), members: every(() => true), bans: new Set() }); assert.equal(moved.length, full.length, "leaving today's list removes nothing from the past"); assert.equal((await replay({ ...u, members: new Map() })).length, 0);
  assert.equal(reality(u, all[0]!, 70).listed("1999-01-01"), true, "an unknown day is not a delisting");
});
test("M6 a split without a second official record is not trusted; a matching change of futures contract size confirms it", () => {
  const ex = days.slice(-110)[90]!, before = days.slice(-110)[89]!, x = caStore(wave(90), [[ex, ex, "FVSPLT FRM RS 10 TO RS 2"]]), q = (lot: number) => ({ symbol: "A", fut_close: 1, fut_oi: 1, fut_oi_chg: 0, fut_expiry: "2026-12-29", lot, opt_expiry: null, pcr: null, max_pain: null, call_wall: null, put_wall: null, atm_iv: null });
  assert.deepEqual(x.m.series().get("A")!.demergers, [90]); x.m.saveDerivs(before, [q(100)]); x.m.saveDerivs(ex, [q(400)]); assert.deepEqual(x.m.series().get("A")!.demergers, [90], "a different ratio confirms nothing"); x.m.saveDerivs(ex, [q(500)]); assert.deepEqual(x.m.series().get("A")!.demergers, []); assert.match(x.m.actions()[0]!.second_record!, /100 to 500/); assert.equal(x.m.members().get(ex)!.get("A")!.expiry, "2026-12-29"); x.s.close();
});
test("M7 dividends reach the replay on the adjusted scale, and never the bars", () => {
  const w = wave(90), ex = days.slice(-110)[90]!, dv = days.slice(-110)[40]!, x = caStore(w, [[ex, ex, "FVSPLT FRM RS 10 TO RS 2"], [dv, dv, "INTDIV - RS 25 PER SH"]]), s = x.m.series().get("A")!; assert.deepEqual(s.dividends, [{ i: 40, amount: 5 }]); near(s.bars[39]!.close, w[39]![4] / 5); assert.equal(s.ended, false); x.m.saveCash("2026-12-31", [], new Set()); assert.equal(x.m.series().get("A")!.ended, true); x.s.close();
});

// --- decision ---------------------------------------------------------------------------
const opp = (x: Partial<Opportunity> = {}): Opportunity => ({ id: "x", as_of: DAY, symbol: "STK000", name: "n", sector: "S", mode: "swing", side: "LONG", setup: "breakout", entry: "market", score: 80, levels: { trigger: 1000, zone_low: 990, zone_high: 1010, stop: 960, target: 1100, risk: 40 }, level: 990, close: 1000, atr: 20, why: "w", evidence: [], regime: "trend_up", opposed: false, turnover: 5e8, avg_volume: 1e6, lot: 100, banned_for: null, bar_time: 1, ...x });
const now = ist(NEXT, "11:00"), good = (x: Partial<DecisionInput> = {}): DecisionInput => ({ risk: { ...DEFAULT_RISK, capital: 1_000_000 }, positions: [], realizedToday: 0, live: { ltp: 1000, at: now }, liveReason: "none", dailyFresh: true, dailyNote: "ok", events: [], edge: null, now, trading: { turnover: 600e7, gap95: 2 }, ...x });
const proven = { proven: true, why: "ok" } as Edge;
const near2 = (a: number, b: number, e = 0.011) => assert.ok(Math.abs(a - b) < e, `${a} is not ${b}`);
test("C1 a plan's cost is today's charges plus the replay's slippage model, and equals the replay's own cost", () => {
  for (const [seg, side] of [["EQ_D", "LONG"], ["FUT", "SHORT"]] as const) for (const tn of [600e7, 200e7, 50e7, 10e7]) for (const rolls of seg === "FUT" ? [0, 1] : [0]) { const q = 200, c = planCost(seg, side, q, { price: 1000, exec: "trigger" }, { price: 1100, exec: "target" }, tn, rolls), want = tradeCost(seg, side, { day: DAY, price: 1000, exec: "trigger" }, { day: DAY, price: 1100, exec: "target" }, tn, 200_000, rolls) * q; near2(c.total, want, 0.06); near2(c.total, c.charges + c.roll_charges + c.execution); assert.equal(c.slip_pct, slipTier(tn)); }
  const c = planCost("EQ_D", "LONG", 100, { price: 1000, exec: "open" }, { price: 1100, exec: "target" }, 200e7); assert.equal(c.charges, 327.26); assert.equal(c.execution, 155, "0.1% of 100,000 and half that of 110,000"); assert.equal(c.execution_low, 77.5); assert.equal(c.execution_high, 310); assert.match(c.confidence, /assumption/); assert.deepEqual(c.missing, []);
  const u = planCost("EQ_D", "LONG", 100, { price: 1000, exec: "open" }, { price: 1100, exec: "target" }, null); assert.equal(u.slip_pct, 0.25); assert.equal(u.missing.length, 1);
});
test("C2 futures rolls: last Tuesday, earlier when it is a holiday, counted only when carried across", () => { assert.equal(monthlyExpiry("2026-12-05"), "2026-12-29"); assert.equal(monthlyExpiry("2026-11-02"), isTradingDay("2026-11-24") ? "2026-11-24" : prevTradingDay("2026-11-24")); assert.equal(rollsBetween("2026-12-28", "2026-12-29"), 0, "closed on expiry day"); assert.equal(rollsBetween("2026-12-28", "2026-12-30"), 1); assert.equal(rollsBetween("2026-12-30", "2027-01-15"), 0); assert.equal(rollsBetween("2026-10-01", "2026-12-31"), 3); });
test("C3 every number a plan shows comes from that one model, for every mode and side", () => {
  for (const mode of ["btst", "swing", "short_term", "delivery"] as const) for (const side of ["LONG", "SHORT"] as const) { if (mode === "delivery" && side === "SHORT") continue; for (const entry of ["market", "stop"] as const) for (const capital of [1_000_000, null]) { const f = side === "LONG" ? 1 : -1, o = opp({ mode, side, entry, lot: 100, levels: { trigger: 1000, zone_low: 990, zone_high: 1010, stop: 1000 - 40 * f, target: 1000 + 100 * f, risk: 40 } }), p = decide(o, good({ risk: { ...DEFAULT_RISK, capital, risk_per_trade_pct: 5 }, live: null, trading: { turnover: 60e7, gap95: 2 } })).plan;
    const inX = mode === "btst" ? "btst_close" : entry === "stop" ? "trigger" : "open", q = p.cost_qty, w = planCost(p.segment, side, q, { price: 1000, exec: inX }, { price: o.levels.target, exec: "target" }, 60e7, p.cost_basis.rolls), l = planCost(p.segment, side, q, { price: 1000, exec: inX }, { price: o.levels.stop, exec: "trigger" }, 60e7, p.cost_basis.rolls);
    assert.deepEqual(p.cost_basis, w); near2(p.net_rr, (100 - w.total / q) / (40 + l.total / q)); near2(p.net_rr_low, (100 - (w.total + w.execution) / q) / (40 + (l.total + l.execution) / q)); assert.ok(p.net_rr_low < p.net_rr && p.net_rr < p.net_rr_high && p.net_rr_high < p.gross_rr); if (p.qty) { assert.equal(q, p.qty); near2(p.net_profit_at_target!, q * 100 - w.total); near2(p.net_loss_at_stop!, -(q * 40 + l.total)); near2(p.risk_amount!, q * 40 + l.total); assert.ok(q * 40 + l.total <= 50_000 + 0.01, "the loss with costs fits the budget"); } else assert.equal(p.costs, null);
    assert.equal(p.label, "RESEARCH ONLY — NOT A TRADE RECOMMENDATION"); assert.equal(p.price_basis, "eod"); assert.equal(p.data_as_of, o.as_of); } }
});
test("C4 thin shares cost more; unknown turnover is stated; a live price is labelled live", () => { const at = (turnover: number | null) => decide(opp(), good({ trading: { turnover, gap95: null } })).plan; assert.ok(at(600e7).net_rr > at(200e7).net_rr && at(200e7).net_rr > at(50e7).net_rr); assert.match(at(null).incomplete.join(), /Turnover/); assert.match(decide(opp(), good({ trading: undefined })).plan.incomplete.join(), /Turnover.*gap/); assert.equal(at(600e7).price_basis, "live"); });
test("C5 a paper trade closes with the same model; a recorded real trade with charges only", () => { const add = (kind: "paper" | "manual", symbol = "STK007") => { const p = svc.book.add({ user_id: ids.bob!, kind, symbol, segment: "EQ_D", side: "LONG", mode: "swing", qty: 100, entry: 1000, stop: 960, target: 1100, opportunity_id: null, plan: null, note: null }); svc.book.close(p, 1100, "target"); const r = svc.book.get(ids.bob!, p.id)!; svc.book.remove(ids.bob!, p.id); return r.costs!; }, tn = svc.book.turnover("STK007")!; assert.ok(tn > 0); near2(add("paper"), planCost("EQ_D", "LONG", 100, { price: 1000, exec: "open" }, { price: 1100, exec: "target" }, tn).total); assert.equal(add("manual"), 327.26); assert.equal(svc.book.turnover("NOSUCH"), null); });
test("V1 all checks pass without proof → SHADOW; only proof makes a TAKE", () => { const d = decide(opp(), good()); assert.equal(d.verdict, "SHADOW"); assert.equal(decide(opp(), good({ edge: { ...proven, proven: false } })).verdict, "SHADOW"); assert.equal(decide(opp(), good({ edge: proven })).verdict, "TAKE"); const p = d.plan; assert.ok(p.qty! > 0 && p.net_rr < p.gross_rr); assert.ok(-p.net_loss_at_stop! <= 5000, "loss with costs stays inside the 0.5% budget"); assert.ok(p.notional! <= 1_000_000); });
test("V1b the operator lock caps every verdict at SHADOW, even for a proven rule, and is on by default", () => { const d = decide(opp(), good({ edge: proven, takeLocked: true })); assert.equal(d.verdict, "SHADOW"); assert.match(d.headline, /locked/); assert.equal(env().BREAKOUT_TAKE_LOCKED, true); });
test("V2 even a proven rule never becomes TAKE when any check does not pass", () => {
  const P = { positions: [{ symbol: "STK000", side: "LONG" as const, qty: 1, entry: 1, sector: "Z", mode: "x" }] }, risk = { ...DEFAULT_RISK, capital: 1_000_000 };
  const c: [string, Opportunity, Partial<DecisionInput>, string][] = [["no live price", opp(), { live: null }, "WAIT"], ["old price", opp(), { live: { ltp: 1000, at: now - 130_000 } }, "WAIT"], ["market closed", opp(), { now: ist(NEXT, "08:00"), live: { ltp: 1000, at: ist(NEXT, "08:00") } }, "WAIT"], ["stale analysis", opp(), { dailyFresh: false }, "SKIP"], ["chasing", opp(), { live: { ltp: 1020, at: now } }, "SKIP"], ["beyond stop", opp(), { live: { ltp: 950, at: now } }, "SKIP"], ["not there yet", opp(), { live: { ltp: 980, at: now } }, "WAIT"], ["no capital", opp(), { risk: DEFAULT_RISK }, "WAIT"], ["duplicate", opp(), P, "SKIP"], ["daily loss", opp(), { realizedToday: -20_000 }, "SKIP"], ["too many", opp(), { risk: { ...risk, max_open_positions: 1 }, positions: [{ ...P.positions[0]!, symbol: "B" }] }, "SKIP"], ["illiquid", opp({ turnover: 1e7 }), {}, "SKIP"], ["against trend", opp({ opposed: true }), {}, "WAIT"], ["event", opp(), { events: [{ kind: "board_meeting", title: "r", event_date: NEXT }] }, "WAIT"], ["mode off", opp(), { risk: { ...risk, modes: [] } }, "SKIP"], ["poor reward", opp({ levels: { ...opp().levels, target: 1030 } }), {}, "SKIP"], ["no room", opp(), { positions: [{ ...P.positions[0]!, symbol: "B", qty: 1000, entry: 1000 }] }, "SKIP"], ["expired", opp(), { now: ist("2026-12-30", "11:00"), live: { ltp: 1000, at: ist("2026-12-30", "11:00") } }, "SKIP"]];
  for (const [n, o, x, v] of c) assert.equal(decide(o, good({ edge: proven, ...x })).verdict, v, n);
});
test("V3 shorts: overnight uses futures in whole lots, and bans are respected", () => { const L = { trigger: 1000, zone_low: 990, zone_high: 1010, stop: 1040, target: 900, risk: 40 }, big = { ...DEFAULT_RISK, capital: 5_000_000 }; const d = decide(opp({ side: "SHORT", levels: L }), good({ risk: big })); assert.equal(d.plan.segment, "FUT"); assert.equal(d.plan.qty! % 100, 0); assert.equal(d.verdict, "SHADOW"); assert.equal(decide(opp({ side: "SHORT", levels: L }), good()).verdict, "SHADOW"); assert.equal(decide(opp({ side: "SHORT", levels: L }), good({ risk: { ...DEFAULT_RISK, capital: 200_000 } })).verdict, "SKIP"); assert.equal(decide(opp({ side: "SHORT", levels: L, banned_for: NEXT }), good({ risk: big })).verdict, "SKIP"); assert.equal(MODE_RULES.delivery.short, null); });
test("V4 too late for intraday is not too late for swing", () => { const t = ist(NEXT, "15:00"), i = opp({ mode: "intraday", as_of: `${NEXT}T10:00` }), x = good({ now: t, live: { ltp: 1000, at: t } }); assert.equal(decide(i, x).verdict, "SKIP"); assert.equal(decide(opp(), x).verdict, "SHADOW"); });

// --- worker, alerts, isolation ------------------------------------------------------------
test("W1 live flow: price arrives, verdict turns SHADOW, each trader is told once, delivery is only claimed when fetched", async () => {
  const idea = svc.list(ids.alice!).find((x) => x.opportunity.symbol === "STK000" && x.opportunity.mode === "swing")!; assert.ok(idea, "breakout stored as an idea"); assert.equal(idea.decision.verdict, "WAIT", idea.decision.headline);
  assert.equal((await call("alice", "/risk", "PUT", { ...DEFAULT_RISK, capital: 10_000_000 })).status, 200); clock = ist(NEXT, "11:00"); for (const x of svc.watch()) quote[x] = 400; quote.STK000 = idea.opportunity.levels.trigger;
  await svc.pollQuotes(); await svc.monitor(); await svc.monitor(); assert.equal(svc.get(ids.alice!, idea.opportunity.id)!.decision.verdict, "SHADOW");
  const n = () => (store.db.prepare("SELECT COUNT(*) n FROM alerts WHERE user_id = ? AND id LIKE '%STK000%'").get(ids.alice!) as { n: number }).n; assert.ok(n() >= 1); const was = n(); await svc.monitor(); assert.equal(n(), was, "not repeated"); assert.equal((store.db.prepare("SELECT COUNT(*) n FROM alerts WHERE user_id = ?").get(ids.bob!) as { n: number }).n, 0, "bob set no capital, so is not told");
  assert.equal(svc.book.delivery(ids.alice!).shown, 0); const a = await call("alice", "/alerts"); assert.match(JSON.stringify(a.body), /has not placed or changed any order/); assert.ok(svc.book.delivery(ids.alice!).shown >= 1);
});
test("W2 a manual stop only alerts; a paper stop closes the simulation with costs", async () => {
  const man = { source: "manual", kind: "manual", symbol: "STK005", side: "LONG", mode: "swing", qty: 10, entry: 520, stop: 510, target: 560 }; const r = await call("alice", "/book", "POST", man); assert.equal(r.status, 201); assert.equal((await call("alice", "/book", "POST", { ...man, stop: 530 })).status, 400);
  const paper = svc.book.add({ user_id: ids.alice!, kind: "paper", symbol: "STK006", segment: "EQ_D", side: "LONG", mode: "swing", qty: 10, entry: 520, stop: 510, target: 560, opportunity_id: null, plan: null, note: null });
  quote.STK005 = quote.STK006 = 505; await svc.pollQuotes(); await svc.monitor(); const m = svc.book.get(ids.alice!, r.body.position.id)!, p = svc.book.get(ids.alice!, paper.id)!; assert.equal(m.closed_at, null); assert.equal(m.last_price, 505); assert.equal(p.exit_reason, "stop"); assert.equal(p.exit_price, 505); assert.ok(p.net_pnl! < -150); assert.ok(store.db.prepare("SELECT 1 FROM alerts WHERE id LIKE ?").get(`bo:${ids.alice}:${m.id}:stop%`));
});
test("W3 a feed that stops moving is not live, and nor is one without trading", async () => { clock += 6 * 60_000; await svc.pollQuotes(); assert.equal(svc.livePrice(ids.alice!, "STK000"), null); assert.match(svc.ms.healthAll().find((h) => h.source === "live_prices")!.detail!, /not moved/); quote.STK000! += 0.05; clock += 60_000; await svc.pollQuotes(); assert.ok(svc.livePrice(ids.alice!, "STK000")); volume = 0; clock += 60_000; await svc.pollQuotes(); assert.equal(svc.ms.healthAll().find((h) => h.source === "live_prices")!.state, "error"); volume = 5000; });
test("W4 the next day's file scores the recorded ideas with the replay's own rules", async () => { days.push(NEXT); latest = NEXT; clock = ist(NEXT, "20:00"); await svc.daily(); const r = store.db.prepare("SELECT status FROM opportunities WHERE as_of = ? AND mode = 'swing' AND symbol = 'STK000'").get(DAY) as { status: string }; assert.notEqual(r.status, "waiting"); assert.equal(svc.universe()!.asOf, NEXT); });
const D2 = "2026-12-29";
test("W5 intraday: 15-minute scan finds a break, ignores the forming candle, and records the result the same evening", async () => {
  const slots: number[] = []; for (const d of ["2026-12-23", DAY, NEXT, D2]) for (let m = 555; m < 930; m += 15) slots.push(ist(d, "00:00") / 1000 + m * 60);
  const cut = ist(D2, "11:15") / 1000, at = slots.indexOf(cut), px = (i: number) => 500 + i * 0.4 + 3 * Math.sin(i / 3); let hi = 0; for (let j = at - 20; j < at; j++) hi = Math.max(hi, Math.max(px(j), px(j - 1)) + 3);
  const all: Bar[] = slots.map((t, i) => { const o = i > at ? hi + 2 + (i - at - 1) * 8 : px(i - 1), c = i === at ? hi + 2 : i > at ? hi + 2 + (i - at) * 8 : px(i); return { time: t, open: o, high: Math.max(o, c) + 3, low: Math.min(o, c) - 3, close: c, volume: i === at ? 30_000 : 10_000 }; });
  candles = (s) => (s === "STK010" ? all : all.map((x) => ({ ...x, open: 100, high: 101, low: 99, close: 100, volume: 1000 }))).filter((x) => x.time * 1000 < clock);
  const q = () => store.db.prepare("SELECT status, net_r, body FROM opportunities WHERE mode = 'intraday' AND symbol = 'STK010' AND setup = 'breakout' AND side = 'LONG'").get() as { status: string; net_r: number; body: string } | undefined;
  clock = ist(D2, "11:29"); await svc.intraday(); assert.equal(q(), undefined, "the 11:15 candle is still forming"); clock = ist(D2, "11:31"); assert.match(await svc.intraday(), /210 stocks read/); assert.equal(q()!.status, "waiting"); assert.equal((JSON.parse(q()!.body) as Opportunity).as_of, `${D2}T11:15`);
  const l = svc.list(ids.alice!).find((x) => x.opportunity.symbol === "STK010" && x.opportunity.mode === "intraday")!; assert.equal(l.decision.plan.segment, "EQ_I"); assert.equal(l.decision.plan.valid_until, `${D2}T12:00:00+05:30`);
  clock = ist(D2, "14:01"); await svc.intraday(); assert.equal(q()!.status, "target"); assert.ok(q()!.net_r > 1 && q()!.net_r < 2.5, "net of costs"); assert.equal(svc.forwardIntraday().length >= 1, true);
});
test("W6 stale candles are refused and the failure is visible", async () => { clock = ist(D2, "14:59"); candles = () => [{ time: ist(D2, "11:15") / 1000, open: 1, high: 1, low: 1, close: 1, volume: 1 }]; await assert.rejects(svc.intraday(), /Only 0 of/); candles = () => []; });
test("W7 BTST is scanned before the close from today's live bar, and expires at the close", async () => {
  clock = ist(D2, "14:55"); for (let k = 0; k < STOCKS; k++) quote[sym(k)] = svc.universe()!.stocks.get(sym(k))!.prep.b.at(-1)!.close; const b = svc.universe()!.stocks.get("STK020")!.prep.b; quote.STK020 = Math.max(...b.slice(-20).map((x) => x.high)) + 3; volume = 4_000_000;
  assert.match(await svc.btst(D2), /stocks read/); const o = svc.list(ids.alice!).find((x) => x.opportunity.symbol === "STK020" && x.opportunity.mode === "btst")!; assert.ok(o); assert.equal(o.opportunity.side, "LONG"); assert.equal(o.decision.plan.valid_until, `${D2}T15:25:00+05:30`); clock = ist(D2, "15:26"); assert.equal(svc.get(ids.alice!, o.opportunity.id)!.decision.verdict, "SKIP"); volume = 5000;
});
test("I1 one customer cannot see or touch another's risk, book, broker, alerts or plans", async () => {
  const mine = await call("alice", "/book"), id = mine.body.open[0].id; assert.ok(id); const b = await call("bob", "/book"); assert.equal(b.body.open.length + b.body.closed.length, 0); assert.equal(b.body.exposure.capital, null); assert.equal((await call("bob", "/risk")).body.risk.capital, null);
  for (const [m, p, x] of [["PATCH", `/book/${id}`, { stop: 1, target: 2 }], ["POST", `/book/${id}/close`, { exit: 5 }], ["DELETE", `/book/${id}`, undefined]] as const) assert.equal((await call("bob", p, m, x)).status, 404);
  assert.equal((await call("root", "/book")).body.open.length, 0, "an administrator has no window into a customer's book"); assert.equal((await call("bob", "/alerts")).body.alerts.length, 0); assert.equal((await call("bob", "/market/performance")).body.mine.manual.trades, 0); assert.ok(svc.book.get(ids.alice!, id));
});
test("I2 AI evidence contains only the asking user's positions, for every specialist", () => { for (const k of [undefined, ...SKILL_IDS]) { const t = JSON.stringify(marketEvidence(svc, { id: ids.bob!, role: "trader" }, { exchange: "NSE", symbol: "STK005" }, k)); assert.doesNotMatch(t, /\[manual\]|\[paper\]/); } const a = JSON.stringify(marketEvidence(svc, { id: ids.alice!, role: "trader" }, null, "position")); assert.match(a, /\[manual\] STK005/); assert.match(JSON.stringify(marketEvidence(svc, { id: ids.alice!, role: "trader" }, { exchange: "NSE", symbol: "STK000" }, "plan")), /FINAL VERDICT|No current setup/); });
test("I3 by default market data stays with the operator, on every route and in AI evidence", async () => { const cfg = env({ BREAKOUT_MARKET_AUDIENCE: "admin" }), s = new MarketService({ cfg, store, marketdata: fakeMd, fetch: nse, now: () => clock }), a = createApp({ cfg, store, gateway: createGateway(cfg), marketdata: fakeMd, market: s }); s.load(); for (const p of ["/market/overview", "/market/opportunities", "/market/instrument?symbol=STK000", "/market/status", "/market/performance"]) { assert.equal((await call("bob", p, "GET", undefined, a)).status, 403, p); assert.equal((await call("root", p, "GET", undefined, a)).status, 200, p); } assert.equal(marketEvidence(s, { id: ids.bob!, role: "trader" }, null).length, 1); assert.equal(loadConfig({ BREAKOUT_ENV: "test", BREAKOUT_PUBLIC_ORIGIN: "http://b.test", BREAKOUT_DB_PATH: ":memory:" } as NodeJS.ProcessEnv).BREAKOUT_MARKET_ENABLED, false); });
test("I4 trade ideas are a separate permission: a tester with market data never receives one, on any route, in the War Room, in AI evidence or as an alert", async () => {
  const cfg = env({ BREAKOUT_PLANS_AUDIENCE: "admin" }), s = new MarketService({ cfg, store, marketdata: fakeMd, fetch: nse, now: () => clock }), a = createApp({ cfg, store, gateway: createGateway(cfg), marketdata: fakeMd, market: s }); s.load();
  const ideas = s.list(ids.root!); assert.ok(ideas.length > 0, "the fixture has ideas, so an empty answer below means something"); const o = ideas[0]!.opportunity, get = (w: string, p: string, m = "GET", b?: unknown) => call(w, p, m, b, a);
  for (const p of ["/market/opportunities", `/market/opportunity?id=${encodeURIComponent(o.id)}`]) { const r = await get("bob", p); assert.equal(r.status, 403, p); assert.equal(r.body.error.code, "plans_off"); assert.equal((await get("root", p)).status, 200, p); }
  assert.equal((await get("bob", "/market/overview")).status, 200, "market data itself is allowed");
  const d = (await get("bob", `/market/instrument?symbol=${o.symbol}`)).body; assert.deepEqual(d.ideas, []); assert.ok((await get("root", `/market/instrument?symbol=${o.symbol}`)).body.ideas.length > 0);
  const f = (await get("bob", "/market/performance")).body; assert.deepEqual([f.edges, f.forward, f.recent], [[], [], []]); assert.ok(f.mine);
  const br = (await get("bob", "/intel/brief")).body; assert.deepEqual(br.ideas, []); assert.deepEqual(Object.values(br.counts), [0, 0, 0, 0]); assert.match(br.conclusion.headline, /no trade ideas on this account/);
  for (const text of [`Should I buy ${o.symbol} now?`, `short ${o.symbol} today?`, "give me one good trade", "enter or exit?", `I bought ${o.symbol} at 100, stop 90`, "it keeps falling, should I exit?", "should I average down?", "I want to double my quantity to win it back", `short ${o.symbol} futures?`]) { const r = (await get("bob", "/intel/ask", "POST", { text })).body, all = JSON.stringify(r); assert.ok(["WAIT", "SKIP"].includes(r.conclusion.verdict), text); assert.doesNotMatch(all, /No (LONG |SHORT )?setup in|None of the five|SHADOW/, "it must not read as if Breakout had looked"); const read = [r.conclusion.label, r.conclusion.headline, ...r.conclusion.why, r.conclusion.do_now, ...r.say].join(" "); assert.ok(r.conclusion.label); assert.doesNotMatch(read, /\b(EXIT|REDUCE|HOLD)\b|\b([Yy]ou should|[Dd]o not (add|enter|buy|sell|open|short)|([Cc]lose|[Ss]ell|[Bb]uy|[Ee]xit|[Cc]ut|[Rr]educe) (it|now|the (position|quantity))|says exit|stay out)\b/, `${text}: ${read}`); }
  assert.equal((await get("bob", "/intel/explain", "POST", { task: "opportunity", id: o.id })).status, 404); assert.equal((await get("bob", "/book", "POST", { source: "opportunity", kind: "paper", opportunity_id: o.id, qty: 1 })).status, 404);
  const ev = JSON.stringify(marketEvidence(s, { id: ids.bob!, role: "trader" }, { exchange: "NSE", symbol: o.symbol } as never, "plan")); assert.match(ev, /switched off/); assert.doesNotMatch(ev, /FINAL VERDICT|Entry about/);
  assert.ok(!(await get("bob", "/market/skills")).body.skills.some((k: { id: string }) => k.id === "plan" || k.id === "opportunity"));
  store.db.prepare("DELETE FROM alerts").run(); s.book.setRisk(ids.bob!, { ...s.book.risk(ids.bob!), capital: 1_000_000, opportunity_alerts: true }); await s.monitor(); s.intel.cycle(); assert.equal((store.db.prepare("SELECT COUNT(*) n FROM alerts WHERE user_id = ? AND id LIKE '%:idea:%'").get(ids.bob!) as { n: number }).n, 0);
  assert.equal((store.db.prepare("SELECT COUNT(*) n FROM decision_log WHERE user_id = ?").get(ids.bob!) as { n: number }).n, 0);
  assert.equal(loadConfig({ BREAKOUT_ENV: "test", BREAKOUT_PUBLIC_ORIGIN: "http://b.test", BREAKOUT_DB_PATH: ":memory:" } as NodeJS.ProcessEnv).BREAKOUT_PLANS_AUDIENCE, "admin", "off for everyone else unless switched on");
});
test("B1 broker keys are encrypted, bound to one user, and only private addresses are accepted", () => { const k = "secret".repeat(8), s = seal(k, "u1", "adapter-key"); assert.doesNotMatch(s, /adapter-key/); assert.equal(unseal(k, "u1", s), "adapter-key"); assert.throws(() => unseal(k, "u2", s)); const b = new BrokerReader(store, k); assert.throws(() => b.connect(ids.bob!, "x", "https://evil.example.com", "h".repeat(32)), /private/); });
