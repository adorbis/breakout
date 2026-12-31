# Breakout market module

Native, independent market intelligence (`backend/src/market/`). It needs neither TradeOS nor market-admin. It cannot place, change or cancel an order: there is no such route, adapter path, worker or AI tool (tests X1–X4).

## Flow
NSE files and notices → `sources` → `store` → `engines` + `analysis` (market reading, setups, ranking) → `modes` (levels) → `decide` (gates, size, verdict) → `service` (continuous worker) → `routes`, alerts, AI evidence (`skills`).

## Files
| File | Job |
|---|---|
| `calendar` | NSE sessions and holidays for 2026–2027. An unlisted year never trades; add each new circular. |
| `sources`, `ingest`, `store` | Fixed NSE hosts, GET only; date and completeness checks; split adjustment; source health |
| `engines`, `levels` | EMA, ATR, RSI, ADX, regime, five setups, support/resistance. SHORT uses mirrored prices. |
| `analysis` | Relative strength, sectors, breadth, ranking, replay, edge evidence |
| `modes` | Intraday, BTST/STBT, swing, short-term, delivery: horizon, stop, target, instrument |
| `costs` | Charges and slippage, with the date each rate was checked |
| `decide` | Deterministic verdict. No AI input. |
| `book`, `broker` | Recorded and paper trades; separate read-only broker view |

## Verdicts
SKIP: a gate rejects. WAIT: something is missing (live price, capital, open market). SHADOW: every live gate passes but the rule has no proven edge. TAKE: every live gate passes and the evidence rule (`EVIDENCE_RULE` in `analysis.ts`) is met.

## Known limits
- Replay uses today's F&O list, so stocks since removed are missing (survivorship bias).
- Replay fills daily bars; order within a day is unknown, so a stop is assumed to come before a target.
- Futures levels use cash prices. Basis, roll cost and margin are not modelled.
- NSE's feeds list recent notices only; an older announced event can be missed.
- Broker quotes through the adapter carry no trade time. Such a price counts as current only from the moment it is seen to move. A feed with no price change for five minutes is treated as stuck.
- The TradeOS reader gets finished one-minute bars, released 60 seconds after the minute ends, so a price is about 60 to 130 seconds old. It is never labelled live, an intraday entry (15-second limit) can never be confirmed from it, and a swing entry is refused once the trade is over two minutes old. It follows 213 of the 218 stocks (30 December 2026). Breakout's reads cause no broker requests: TradeOS answers from memory. Never call TradeOS's quote, candle, option or futures addresses from Breakout, because each of those does call Upstox. TradeOS's Upstox login must be renewed before 09:15 or the day has no opening minutes and BTST cannot run.

Every reading stores each instrument's trade time and receipt time (`feed_ages`). `node backend/src/market/feedreport.ts <database>` turns five complete sessions into a reliability report; its pass marks are fixed in that file.
- Implied volatility uses closing prices and a fixed 6.5% rate.

## Data sources and rights
| Source | Use | Rights |
|---|---|---|
| nsearchives.nseindia.com daily files, RSS | End-of-day data, notices | Published by NSE. Showing it to customers needs NSE's permission, so `BREAKOUT_MARKET_AUDIENCE=admin` is the default. |
| Breakout's own OpenAlgo (Upstox) | Live quotes, 15-minute candles | The operator's own account; not for display to others. |

## Settings
`BREAKOUT_MARKET_ENABLED`, `BREAKOUT_MARKET_AUDIENCE`, `BREAKOUT_MARKET_HISTORY_DAYS`, `BREAKOUT_SECRET_KEY`; adapter: `ADAPTER_ACCOUNT_READ`. Broker link per customer: `cli.ts connect-broker <user> <adapter-url>`, one OpenAlgo per customer.
