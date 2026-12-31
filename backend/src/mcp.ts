// The Breakout connector (Model Context Protocol, one address: /mcp). Seven tools
// that read and never write: no order, position, journal, watchlist, trade idea
// or live price can be reached from here. Every tool names the source of its
// data, and one check below decides whether that source may leave the server
// for this connection. What an assistant asks for never changes that decision.
// Breakout consumes NSE data; it does not supply it. So a tool returns results
// Breakout worked out (percentages, ranks, counts, readings), never a price, an
// index level or a volume as NSE published it.
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import type { AiKeys } from "./aikeys.ts";
import type { AppEnv } from "./auth.ts";
import type { Config } from "./config.ts";
import { LIMITS, SCOPE, type Caller, type Connectors } from "./connectors.ts";
import { log } from "./log.ts";
import { oiRead } from "./market/analysis.ts";
import { istDate, lastCompleteDay, marketOpen, nextSession } from "./market/calendar.ts";
import type { Reasoner } from "./market/intel/reason.ts";
import { readStock } from "./market/intel/read.ts";
import { structureOf } from "./market/levels.ts";
import type { MarketService } from "./market/service.ts";
import { dayOf, round2 } from "./market/types.ts";
import { RateLimiter } from "./ratelimit.ts";

const MODERN = "2026-07-28", LEGACY = ["2025-11-25", "2025-06-18", "2025-03-26"], META = "io.modelcontextprotocol/";
const INFO = { name: "breakout", title: "Breakout", version: "1.0.0" };
const INSTRUCTIONS = "Breakout is a monitoring tool for Indian F&O stocks. It returns its own analysis of the last NSE close, never live: always give the date with it. It does not supply prices or index levels; say so if asked, and do not guess them. Breakout does not give trade ideas, entries, targets or advice, and cannot place orders. Do not present its facts as a recommendation.";

/** "none" is Breakout's own status. "nse_eod" is analysis worked out from NSE end-of-day data. No tool may use another source. */
type Source = "none" | "nse_eod";
type Out = { data: unknown; tokens?: number; failed?: boolean };
interface Tool { name: string; title: string; description: string; source: Source; ai?: true; input: z.ZodObject; run: (a: Record<string, unknown>, w: Caller) => Out | Promise<Out> }
export const NSE_BLOCKED = "Not sent. Breakout's market analysis is switched off for this connection. The account owner can change that in Breakout, under Connected assistants.";
const LABEL = "Breakout's analysis of the NSE close on the date shown. Not live. No prices are supplied. Not advice.";

export class Mcp {
  readonly tools: Tool[]; private readonly k: Connectors; private readonly s: MarketService; private readonly keys: AiKeys; private readonly ai: Reasoner; private readonly minute = new RateLimiter(LIMITS.per_minute);
  constructor(d: { connectors: Connectors; market: MarketService; keys: AiKeys; reasoner: Reasoner }) {
    this.k = d.connectors; this.s = d.market; this.keys = d.keys; this.ai = d.reasoner; const none = z.object({}).strict(), symbol = z.string().trim().toUpperCase().regex(/^[A-Z0-9&-]{1,30}$/).describe("NSE symbol, for example RELIANCE. Use search_stocks if you only know the name.");
    this.tools = [
      { name: "ask_breakout_ai", title: "Ask Breakout AI", source: "nse_eod", ai: true, input: z.object({ question: z.string().trim().min(3).max(1000).describe("One question about the market or a stock."), symbol: symbol.optional() }).strict(), run: (a, w) => this.ask(a, w), description: `Asks Breakout's own AI to explain its analysis of the latest NSE close in plain words. Uses the owner's Adorbis credits, at most ${LIMITS.ai_per_day} questions a day, so use it only when the person asks for Breakout's explanation. For plain facts use the other tools, which are free.` },
      { name: "data_status", title: "Data status", source: "none", input: none, run: () => ({ data: this.status() }), description: "Says how fresh Breakout's data is, whether the market is open, and what this connection may read. Sends no market data." },
      { name: "market_overview", title: "Market overview", source: "nse_eod", input: none, run: () => ({ data: this.overview() }), description: "The Indian market at the last NSE close: overall condition, percentage moves of Nifty and other indices, how many F&O stocks rose or fell, and India VIX." },
      { name: "market_structure", title: "Market structure", source: "nse_eod", input: none, run: () => ({ data: this.structure() }), description: "What NSE F&O stocks were doing at the last close: the 10 strongest and 10 weakest against the others, which broke out of or fell back into their 20-day range, and which had unusual volume or movement. Observations, not trade ideas." },
      { name: "search_stocks", title: "Find a stock", source: "nse_eod", input: z.object({ query: z.string().trim().min(2).max(40).describe("Part of a company name or symbol.") }).strict(), run: (a) => ({ data: this.search(String(a.query)) }), description: "Finds an NSE F&O stock's symbol, name and sector. At most 10 results." },
      { name: "sector_strength", title: "Sector strength", source: "nse_eod", input: none, run: () => ({ data: this.sectors() }), description: "Sectors of NSE F&O stocks ranked by their average move over 20 sessions, at the last close." },
      { name: "stock_facts", title: "Stock analysis", source: "nse_eod", input: z.object({ symbol }).strict(), run: (a) => { const x = this.stock(String(a.symbol)); return x ? { data: x } : { data: "Breakout covers NSE F&O stocks only, and this symbol is not one of them.", failed: true }; }, description: "Breakout's analysis of one NSE F&O stock at the last close: percentage change, trend, momentum, volatility, volume against usual, distance to earlier turning points, strength against other stocks, and change in futures open interest. No prices, entry, stop, target or rating." },
    ];
  }
  /** Why the AI tool cannot be used yet, or null. It runs only on the person's own Adorbis key, never on another provider or the server's key. */
  aiNote(user: string): string | null { const k = this.keys.view(user); return !k ? "Add your Adorbis key on the AI key page to use Ask Breakout AI." : k.provider !== "adorbis" ? "Ask Breakout AI needs an Adorbis key. Your saved key is from another provider." : k.problem; }

  // --- facts. Only stored end-of-day data is read: the live-price functions are never called ------
  private status(w?: Caller) { const t = Date.parse(this.s.clock()), as = this.s.universe()?.asOf ?? null, want = lastCompleteDay(t); return { market_open: marketOpen(t), today: istDate(t), next_session: nextSession(t), latest_close_held: as, latest_close_expected: want, up_to_date: as === want, stocks_covered: this.s.universe()?.stocks.size ?? 0, basis: "Breakout's analysis of the last NSE close. No prices are supplied.", ...(w ? { analysis_allowed: Boolean(w.connector.nse), breakout_ai: this.aiNote(w.user.id) ?? "ready" } : {}) }; }
  private reading() { const r = this.s.context()?.reading; if (!r) throw new NotReady(); return r; }
  private overview() { const r = this.reading(); return { as_of: r.as_of, note: LABEL, condition: r.regime.label, breadth: { stocks: r.breadth.n, rose: r.breadth.advancers, fell: r.breadth.decliners, above_50_day_average_pct: r.breadth.above50, above_200_day_average_pct: r.breadth.above200, at_20_day_high: r.breadth.highs20, at_20_day_low: r.breadth.lows20 }, indices: r.indices.slice(0, 8).map((i) => ({ name: i.name, change_1d_pct: i.d1, change_20d_pct: i.d20 })), india_vix: r.vix ? { change_1d_pct: r.vix.d1, higher_than_pct_of_past_year: r.vix.pct } : null }; }
  private sectors() { const r = this.reading(); return { as_of: r.as_of, note: LABEL, sectors: r.sectors.map((s, i) => ({ rank: i + 1, sector: s.sector, stocks: s.stocks, average_change_20d_pct: s.ret20, above_50_day_average_pct: s.above50 })) }; }
  /** Groups are listed A to Z, so their order cannot be read as a ranking of ideas. */
  private structure() {
    const r = this.reading(), u = this.s.universe()!, ctx = this.s.context()!, all = [...u.stocks.values()].filter((s) => dayOf(s.prep.b.at(-1)!.time) === r.as_of).map((s) => ({ symbol: s.symbol, f: readStock(s, ctx).findings })), at = (id: string, state: string) => { const x = all.filter((s) => s.f.some((f) => f.id === id && f.state === state)).map((s) => s.symbol).sort(); return { count: x.length, stocks: x.slice(0, 15) }; }, row = (m: (typeof r.leaders)[number]) => ({ symbol: m.symbol, sector: m.sector, stronger_than_pct: m.rs, change_1d_pct: m.d1, change_20d_pct: m.d20 });
    return { as_of: r.as_of, note: LABEL, stocks_read: all.length, strength_is: "The stock's move over 20 and 60 sessions compared with Nifty, ranked among F&O stocks. It describes the past.", strongest: r.leaders.map(row), weakest: r.laggards.map(row), last_6_sessions: { closed_above_20_day_high_and_still_above: at("structure", "breakout"), closed_below_20_day_low_and_still_below: at("structure", "breakdown"), rose_above_20_day_high_then_fell_back: at("structure", "false_breakout"), fell_below_20_day_low_then_recovered: at("structure", "false_breakdown") }, latest_session: { heavy_volume_1_5x_usual: at("volume", "heavy"), range_at_least_2x_typical: at("volatility", "expanding") }, lists: "At most 15 names in each group, A to Z." };
  }
  private search(q: string) { const u = this.s.universe(); if (!u) throw new NotReady(); const x = q.toUpperCase(), all = [...u.stocks.values()].filter((s) => s.symbol.includes(x) || s.name.toUpperCase().includes(x)).sort((a, b) => Number(b.symbol.startsWith(x)) - Number(a.symbol.startsWith(x)) || a.symbol.localeCompare(b.symbol)); return { as_of: u.asOf, found: all.length, stocks: all.slice(0, 10).map((s) => ({ symbol: s.symbol, name: s.name, sector: s.sector })) }; }
  private stock(sym: string) {
    const u = this.s.universe(), ctx = this.s.context(); if (!u || !ctx) throw new NotReady(); const s = u.stocks.get(sym); if (!s) return null;
    const b = s.prep.b, z = b.at(-1)!, x = structureOf(s.prep), pc = (n: number) => { const y = b.at(-1 - n); return y ? round2((z.close / y.close - 1) * 100) : null; }, oi = oiRead(s), far = (p: number) => round2((p / z.close - 1) * 100), lv = (l: typeof x.support) => l.map((k) => ({ distance_pct: far(k.price), times_tested: k.touches }));
    return { symbol: s.symbol, name: s.name, sector: s.sector, as_of: dayOf(z.time), note: LABEL, change_1d_pct: pc(1), change_20d_pct: pc(20), rsi_14: x.rsi, adx_14: x.adx, distance_from_20_day_average_pct: round2((z.close / x.ema20 - 1) * 100), distance_from_50_day_average_pct: round2((z.close / x.ema50 - 1) * 100), typical_daily_range_pct: round2((x.atr / z.close) * 100), swings: x.swings, earlier_turning_prices_below: lv(x.support), earlier_turning_prices_above: lv(x.resistance), stronger_than_pct_of_fno_stocks: ctx.rs.get(sym) ?? null, futures: oi?.detail ?? null, fno_ban: { list_for: this.s.ms.banDay(), banned: this.s.banned(sym) },
      // The readings' text only. Which side each one leans to is left out: together that would be a trade idea.
      readings: readStock(s, ctx).findings.filter((f) => f.id !== "positioning").map((f) => ({ about: f.label, text: noPrices(f.text) })) };
  }

  // --- the one AI tool --------------------------------------------------------------------
  private async ask(a: Record<string, unknown>, w: Caller): Promise<Out> {
    const no = this.aiNote(w.user.id); if (no) return { data: no, failed: true }; const sym = a.symbol as string | undefined, x = sym ? this.stock(sym) : null; if (sym && !x) return { data: "Breakout covers NSE F&O stocks only, and this symbol is not one of them.", failed: true };
    const m = this.overview(), flat = (o: object) => Object.entries(o).filter(([k, v]) => k !== "note" && v !== null).map(([k, v]) => `${k.replaceAll("_", " ")}: ${typeof v === "object" ? JSON.stringify(v).replace(/["{}[\]]/g, " ").replaceAll("_", " ") : v}`), facts = [...(x ? flat(x).map((f) => `${x.symbol} ${f}`) : []), ...flat(m).map((f) => `Market ${f}`), ...(x ? [] : flat(this.structure()).map((f) => `F&O stocks, ${f}`)), ...(x ? [] : this.sectors().sectors.map((s) => `Sector ${s.sector}: rank ${s.rank}, ${s.average_change_20d_pct}% over 20 sessions`))];
    const r = await this.ai.run(w.user.id, "connector", "FACTS", facts, String(a.question));
    return r.ok ? { data: { as_of: x?.as_of ?? m.as_of, answer: r.text, made_by: `Adorbis AI (${r.model}), from NSE end-of-day facts. AI can be wrong. Not advice.`, adorbis_tokens: r.tokens ?? null }, tokens: r.tokens ?? 0 } : { data: { answer: null, reason: r.note.replace(/ ?This is (Breakout's own|the) rule-based answer\.$/, ""), next: "Use stock_facts or market_overview for the facts themselves.", adorbis_tokens: r.tokens ?? null }, tokens: r.tokens ?? 0, failed: true };
  }

  list() { return this.tools.map((t) => { const { $schema, ...inputSchema } = z.toJSONSchema(t.input) as Record<string, unknown>; return { name: t.name, title: t.title, description: t.description, inputSchema, annotations: { title: t.title, readOnlyHint: true, destructiveHint: false, idempotentHint: !t.ai, openWorldHint: Boolean(t.ai) } }; }); }
  /** Every tool call passes through here, in this order: limits, data source, input, work. */
  async call(w: Caller, t: Tool, args: unknown): Promise<{ content: { type: "text"; text: string }[]; isError: boolean }> {
    const say = (data: unknown, isError = false) => ({ content: [{ type: "text" as const, text: typeof data === "string" ? data : JSON.stringify(data) }], isError });
    const wait = this.minute.take(w.user.id); if (wait) return say(`Too many requests. Try again in ${wait} seconds.`, true);
    const a = t.input.safeParse(args ?? {}), open = t.source === "none" || (t.source === "nse_eod" && Boolean(w.connector.nse) && this.s.allowed(w.user)), n = this.k.start(w, t.name, Boolean(t.ai) && open && a.success); if ("over" in n) return say(n.over, true);
    if (!open) { this.k.finish(n.id, "blocked"); return say(NSE_BLOCKED, true); } if (!a.success) { this.k.finish(n.id, "bad_input"); return say(`Check the input: ${a.error.issues.map((i) => i.path.join(".") || i.message).join(", ")}.`, true); }
    try { const r = t.name === "data_status" ? { data: this.status(w) } as Out : await t.run(a.data, w); this.k.finish(n.id, r.failed ? "failed" : "ok", r.tokens); return say(r.data, r.failed); }
    catch (e) { this.k.finish(n.id, "failed"); if (!(e instanceof NotReady)) log.error("mcp.tool", { tool: t.name, error: e }); return say(e instanceof NotReady ? "Breakout has no market data loaded yet. Try again later." : "Breakout could not answer this. Try again.", true); }
  }
}
/** The readings are written for Breakout's own screens, where they name the price of a level. */
const noPrices = (t: string) => t.replace(/ \([\d,]+(?:\.\d+)?\)/g, "").replace(/, [\d,]+(?:\.\d+)? to [\d,]+(?:\.\d+)?\./g, ".");
class NotReady extends Error {}

const decode = (h: string | undefined) => { const m = /^=\?base64\?([A-Za-z0-9+/=]*)\?=$/.exec(h ?? ""); return m ? Buffer.from(m[1]!, "base64").toString() : h; };
export function mountMcp(app: Hono<AppEnv>, m: Mcp, k: Connectors, cfg: Config): void {
  if (!k.on) return; const O = cfg.BREAKOUT_PUBLIC_ORIGIN;
  app.use("/mcp", bodyLimit({ maxSize: 32 * 1024, onError: (c) => c.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Request too large." } }, 413) }));
  app.all("/mcp", async (c: Context<AppEnv>) => {
    c.header("Cache-Control", "no-store"); let id: string | number | null = null;
    const fail = (status: 400 | 403 | 404 | 405 | 200, code: number, message: string, data?: unknown) => c.json({ jsonrpc: "2.0", id, error: { code, message, ...(data === undefined ? {} : { data }) } }, status);
    const origin = c.req.header("origin"); if (origin !== undefined && origin !== O) return fail(403, -32600, "Origin not allowed.");
    // Only a connector's own token counts here. A browser's sign-in cookie is never looked at.
    const token = /^Bearer ([\w-]{20,200})$/i.exec(c.req.header("authorization") ?? "")?.[1], w = token ? k.caller(token) : null;
    if (!w) { c.header("WWW-Authenticate", `Bearer ${token ? 'error="invalid_token", ' : ""}resource_metadata="${O}/.well-known/oauth-protected-resource/mcp", scope="${SCOPE}"`); return c.json({ jsonrpc: "2.0", id, error: { code: -32001, message: "Sign in to Breakout to use this connector." } }, 401); }
    if (c.req.method !== "POST") { c.header("Allow", "POST"); return fail(405, -32600, "Use POST."); }
    let q: unknown; try { q = await c.req.json(); } catch { return fail(400, -32700, "Not valid JSON."); }
    const b = z.object({ jsonrpc: z.literal("2.0"), id: z.union([z.string().max(200), z.number()]).optional(), method: z.string().max(100), params: z.record(z.string(), z.unknown()).optional() }).safeParse(q); if (!b.success) return fail(400, -32600, "Not a valid request.");
    if (b.data.id === undefined) return c.body(null, 202); id = b.data.id; const { method, params = {} } = b.data;
    // Two generations of the standard: newer apps state the version in every request, older ones start with "initialize".
    const head = c.req.header("mcp-protocol-version"), meta = (params._meta as Record<string, unknown> | undefined)?.[`${META}protocolVersion`], v = String(meta ?? head ?? LEGACY[2]), modern = v === MODERN, supported = [MODERN, ...LEGACY];
    if (method !== "initialize" && !supported.includes(v)) return fail(400, -32022, "Unsupported protocol version", { supported, requested: v });
    if (modern && (head !== MODERN || meta !== MODERN || c.req.header("mcp-method") !== method || (method === "tools/call" && decode(c.req.header("mcp-name")) !== params.name))) return fail(400, -32020, "Header mismatch: the request headers and body do not agree.");
    const done = (r: object, cache = false) => c.json({ jsonrpc: "2.0", id, result: modern ? { resultType: "complete", ...r, ...(cache ? { ttlMs: 300_000, cacheScope: "private" } : {}), _meta: { [`${META}serverInfo`]: INFO } } : r });
    if (method === "tools/list") return done({ tools: m.list() }, true);
    if (method === "tools/call") { const t = m.tools.find((x) => x.name === params.name); return t ? done(await m.call(w, t, params.arguments)) : fail(modern ? 400 : 200, -32602, "Unknown tool."); }
    if (method === "server/discover" && modern) return done({ supportedVersions: supported, capabilities: { tools: {} }, instructions: INSTRUCTIONS }, true);
    if (method === "initialize") { const want = String(params.protocolVersion); return c.json({ jsonrpc: "2.0", id, result: { protocolVersion: LEGACY.includes(want) ? want : LEGACY[0], capabilities: { tools: {} }, serverInfo: INFO, instructions: INSTRUCTIONS } }); }
    if (method === "ping" && !modern) return done({});
    return fail(modern ? 404 : 200, -32601, "Method not found.");
  });
}
