// End-of-day ingestion: which files are missing, fetch them, store them, and
// record the health of every source. Safe to re-run; stored days are skipped.
import { calendarKnown, isSession, lastCompleteDay, addDays } from "./calendar.ts";
import { FEED_KINDS, SourceError, fetchActions, fetchBan, fetchCash, fetchDerivs, fetchFeed, fetchIndex, fetchInstruments, fetchRenames, type Fetch } from "./sources.ts";
import type { MarketStore } from "./store.ts";

export interface IngestResult { loaded: number; missing: string[]; error: string | null }
/** Weekdays without a listed calendar (before 2025) are tried; a 404 there is a holiday. */
const candidate = (d: string) => { const w = new Date(`${d}T00:00:00Z`).getUTCDay(); return calendarKnown(d) ? isSession(d) : w !== 0 && w !== 6 && d < "2025-01-01"; };

export async function ingest(ms: MarketStore, f: Fetch, opts: { days: number; derivDays: number; now?: number; pauseMs?: number }): Promise<IngestResult> {
  const last = lastCompleteDay(opts.now); let loaded = 0; const missing: string[] = [];
  try {
    const ins = await fetchInstruments(f); ms.saveInstruments(ins); ms.health("nse_instruments", "ok", `${ins.length} F&O stocks with lot sizes.`);
  } catch (e) { ms.health("nse_instruments", "error", msg(e)); if (!ms.instruments().length) return { loaded, missing, error: msg(e) }; }
  try { const b = await fetchBan(f); ms.saveBan(b.day, b.symbols); ms.health("nse_fo_ban", "ok", `Ban list for ${b.day}: ${b.symbols.length} stocks.`); } catch (e) { ms.health("nse_fo_ban", "error", msg(e)); }
  try { const r = await fetchRenames(f), n = ms.useRenames(r); ms.health("nse_symbol_changes", "ok", `${r.length} symbol changes known.${n ? ` History carried over for ${n} renamed stock${n > 1 ? "s" : ""}.` : ""}`); } catch (e) { ms.health("nse_symbol_changes", "error", `${msg(e)} A stock renamed today may show no history until this works.`); }
  let keep = ms.tracked(); let error: string | null = null;
  const jobs = [
    { kind: "cash", src: "nse_cash_eod", n: opts.days, run: async (d: string) => ms.saveCash(d, await fetchCash(d, f), keep) },
    { kind: "ca", src: "nse_corporate_actions", n: opts.days, run: async (d: string) => ms.saveActions(d, await fetchActions(d, f), keep) },
    { kind: "index", src: "nse_index_eod", n: opts.days, run: async (d: string) => ms.saveIndex(d, await fetchIndex(d, f)) },
    { kind: "fo", src: "nse_fo_eod", n: opts.derivDays, run: async (d: string) => { ms.saveDerivs(d, await fetchDerivs(d, f)); keep = ms.tracked(); } },
  ];
  for (const j of jobs) {
    let d = last, fails = 0; const seen: string[] = [];
    for (let n = 0; n < j.n; d = addDays(d, -1)) {
      if (!candidate(d)) continue; n++;
      if (ms.hasFile(`${j.kind}:${d}`) || ms.hasFile(`none:${j.kind}:${d}`)) continue;
      try { await j.run(d); loaded++; fails = 0; if (opts.pauseMs) await new Promise((r) => setTimeout(r, opts.pauseMs)); }
      catch (e) {
        if (e instanceof SourceError && e.missing) { seen.push(d); if (!calendarKnown(d)) ms.markAbsent(`none:${j.kind}:${d}`, d); continue; }
        error = msg(e); if (++fails >= 3) break;
      }
    }
    const have = ms.latestDay(j.kind), late = seen.includes(last);
    ms.health(j.src, error && have !== last ? "error" : late ? "waiting" : have === last ? "ok" : "error", late ? `NSE has not published ${last} yet; latest stored is ${have ?? "none"}.` : have === last ? `${ms.countDays(j.kind)} sessions stored, latest ${have}.` : error ?? `Latest stored is ${have ?? "none"}, expected ${last}.`);
    missing.push(...seen.map((x) => `${j.kind}:${x}`));
  }
  return { loaded, missing, error };
}
export async function ingestNews(ms: MarketStore, f: Fetch): Promise<number> {
  let n = 0; const bad: string[] = [];
  for (const k of FEED_KINDS) try { n += ms.saveEvents(await fetchFeed(k, f)); } catch (e) { bad.push(`${k}: ${msg(e)}`); }
  ms.health("nse_news", bad.length === FEED_KINDS.length ? "error" : bad.length ? "waiting" : "ok", bad.length ? bad.join(" ") : `NSE announcements, board meetings and corporate actions; ${n} new.`); return n;
}
const msg = (e: unknown) => (e instanceof SourceError ? e.message : e instanceof Error ? `${e.name}: ${e.message}`.slice(0, 200) : "Unknown error");
