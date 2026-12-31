export type Side = "LONG" | "SHORT";
export const MODES = ["intraday", "btst", "swing", "short_term", "delivery"] as const;
export type Mode = (typeof MODES)[number];
export type Segment = "EQ_I" | "EQ_D" | "FUT";
/** `time` is epoch seconds (intraday) or the trade date's midnight UTC (daily). */
export interface Bar { time: number; open: number; high: number; low: number; close: number; volume: number; deliv?: number | null }
export const SETUPS = ["breakout", "breakout_watch", "retest", "pullback", "failed_break"] as const;
export type SetupId = (typeof SETUPS)[number];
export type Verdict = "TAKE" | "SHADOW" | "WAIT" | "SKIP";
export interface Gate { id: string; label: string; state: "pass" | "wait" | "fail" | "unknown"; detail: string }
/** A price as text without false precision: to about 0.1%. Watching and scoring keep the exact number. */
export const approx = (n: number) => { const a = Math.abs(n), s = a >= 5000 ? 5 : a >= 1000 ? 1 : a >= 200 ? 0.5 : a >= 50 ? 0.1 : 0.05; return (Math.round(n / s) * s).toLocaleString("en-IN", { maximumFractionDigits: 2 }); };
export const round2 = (n: number) => Math.round(n * 100) / 100;
export const dayOf = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);
/** Said wherever a trade idea would otherwise be. It must not read as "Breakout looked and found nothing". */
export const PLANS_OFF = "Trade ideas and plans are switched off for this account.";
