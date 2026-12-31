# Breakout architecture and plan

Product definition set by the owner on 30 December 2026. It replaces every earlier description of Breakout as a paid service or as a front end for TradeOS.

## What Breakout is

A free, open-source trading intelligence application that each person installs on their own server.

> Breakout is the intelligence application. Adorbis AI is its preferred intelligence gateway. The user owns their models, credentials, broker connections and market-data access.

## The four parts

| Part | Job | State today |
|---|---|---|
| A. Technical market intelligence | Structure, trend, volume, volatility, strength, regime, positioning | Works on closing data. Session readings are built and tested on simulated prices only |
| B. Trader psychological intelligence | Messages, recorded trades, losses, size, limits | Works by fixed rules. Word matching misses most unfamiliar wording |
| C. Continuous orchestration | Looks every minute, records changes, alerts | Works while the server runs. Starts by hand after a reboot |
| D. Deterministic risk and validation | Final word on every verdict | Works. TAKE is locked |

AI may explain D's result. It cannot change a verdict, supply a price or loosen a limit.

## AI providers (planned, not built)

Today the code can talk to one OpenAI-compatible address, used for Adorbis. No key is set and AI is off.

1. A provider list with three adapters: OpenAI-compatible (Adorbis, OpenAI, others), Anthropic Claude, Google Gemini. A new provider is a new adapter.
2. Each user adds their own keys. They are encrypted on the server, never shown again and never logged.
3. A model can be chosen for each task: explain, research, read a trader's message, chat.
4. Every answer goes through the existing check: no new number, no changed verdict, no promise, no push to trade.
5. If a provider fails, the rule-based answer stands.
6. Before AI chat is switched on, a message showing serious distress must return the fixed care reply directly, without a model. The War Room already does this; chat only instructs the model to.

Reading messages is where AI would help most. It should only be able to add caution.

## Market data

| Stage | Source | Who sees it | State |
|---|---|---|---|
| 1. Owner beta | TradeOS's finished minute bars, read privately | The named owner only | On in the owner's trial since 30 December 2026. Prices are 60 to 130 seconds old |
| 2. Own installation | The user's own broker or data account, own encrypted keys, read-only where offered, own health and limits | That user only | Planned |
| 3. Optional shared data | A provider whose licence allows display to others | Everyone entitled | Planned; needs a contract |

Rules at every stage: age is measured from the trade, not from our request; delayed is never called live; missing stays missing; nothing is filled in; each read is logged with its source and freshness.

### Settings for stage 1

`BREAKOUT_TRADEOS_FEED_URL` (private address only) and `BREAKOUT_FEED_OWNER` (one username). Without both, there are no session prices. `BREAKOUT_FEED_SCOPE=licensed_shared` is for stage 3 and is refused together with the TradeOS feed.

### OpenAlgo

Breakout's adapter can read quotes, candles, symbols and expiries, and optionally positions, holdings and the order book. None is in use: that OpenAlgo has no administrator or broker set up. Not coded: streaming prices, many quotes in one call, depth, option chain, Greeks, funds. If a user connects OpenAlgo in stage 2, use those instead of rebuilding them. Its key can also place orders, so it must stay inside the adapter, which has no order route.

## Privacy

Each installation, and each user within it, keeps its own keys, positions, history, messages, remembered conversation and limits. Deleting a user deletes them. Session prices are stored under the feed owner.

## Order of work

1. Done in the trial: honest price ages, separate feeds, conversation memory, wider message detection, distress reply, own limits.
2. TradeOS feed is on for the owner: watch five full sessions. TradeOS is the primary source for this installation; Breakout never connects to Upstox itself. OpenAlgo stays optional, for other installations.
3. Judge it: missed minutes, age, load on TradeOS, false alerts.
4. AI adapters and own keys, off by default.
5. Own broker or data connection for each installation.
6. Open-source release: licence, install guide, start after reboot, security review, removal of private paths.

Open decisions: the licence, starting after a reboot, and the feed itself.
