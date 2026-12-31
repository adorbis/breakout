// NSE trading calendar. Holidays are copied from the exchange circulars
// (2026: NSE/FAOP list of 2025-12-12 as amended by NSE/FAOP/72262;
// 2025: NSE/CMTR/65587; 21 Oct 2025 is listed as a holiday but had a Diwali session;
// 2027: NSE/FAOP/78112 and NSE/CMTR/78111 of 2026-12-22). A year that is not
// listed is reported as unknown; its weekdays are never assumed to trade.
// Special weekend sessions: NSE/CMTR/65729 (1 Feb 2025), NSE/CMTR/72349
// (1 Feb 2026) and NSE/CMTR/71775 (Diwali, 8 Nov 2026).
const HOLIDAYS: Record<string, string[]> = {
  "2025": ["02-26", "03-14", "03-31", "04-10", "04-14", "04-18", "05-01", "08-15", "08-27", "10-02", "10-22", "11-05", "12-25"],
  "2026": ["01-15", "01-26", "03-03", "03-26", "03-31", "04-03", "04-14", "05-01", "05-28", "06-26", "09-14", "10-02", "10-20", "11-10", "11-24", "12-25"],
  "2027": ["01-26", "03-10", "03-22", "03-26", "04-14", "04-15", "04-19", "05-17", "06-16", "10-29"],
};
export const istDate = (ms = Date.now()) => new Date(ms + 19_800_000).toISOString().slice(0, 10);
export const istMinutes = (ms = Date.now()) => { const d = new Date(ms + 19_800_000); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
export const calendarKnown = (day: string) => day.slice(0, 4) in HOLIDAYS;
export const isHoliday = (day: string) => (HOLIDAYS[day.slice(0, 4)] ?? []).includes(day.slice(5));
export function isTradingDay(day: string): boolean {
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay();
  return dow !== 0 && dow !== 6 && calendarKnown(day) && !isHoliday(day);
}
/** Weekend sessions NSE held: two Budget days and Diwali 2026. Its files for these dates carry the same date. */
const WEEKEND_SESSIONS = new Set(["2025-02-01", "2026-02-01", "2026-11-08"]);
/** Did (or will) the exchange publish end-of-day data for this date? Never true for an ordinary weekend or holiday. */
export const isSession = (day: string) => isTradingDay(day) || WEEKEND_SESSIONS.has(day);
export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export function nextTradingDay(day: string): string { let d = addDays(day, 1); for (let i = 0; i < 15 && !isTradingDay(d); i++) d = addDays(d, 1); return d; }
/** The session a trader is waiting for: today until 09:15 IST on a trading day, otherwise the next one. */
export function nextSession(ms = Date.now()): string { const t = istDate(ms); return isTradingDay(t) && istMinutes(ms) < 555 ? t : nextTradingDay(t); }
export function prevTradingDay(day: string): string { let d = addDays(day, -1); for (let i = 0; i < 15 && !isTradingDay(d); i++) d = addDays(d, -1); return d; }
/** Regular cash session 09:15–15:30 IST. */
export function marketOpen(ms = Date.now()): boolean { const m = istMinutes(ms); return isTradingDay(istDate(ms)) && m >= 555 && m < 930; }
/** The latest session whose end-of-day files should exist (NSE publishes them in the evening). */
export function lastCompleteDay(ms = Date.now()): string { const t = istDate(ms); return isTradingDay(t) && istMinutes(ms) >= 1140 ? t : prevTradingDay(t); }
