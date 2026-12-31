# Breakout

**Free, open-source, self-hosted trading intelligence. Private owner-only beta.**

Breakout watches the market, finds and checks ideas, looks at what the trader is doing, and explains one careful conclusion. You run it on your own server, with your own AI keys, broker connection and market data. It never places an order.

> Breakout is the intelligence application. Adorbis AI is its preferred intelligence gateway. The user owns their models, credentials, broker connections and market-data access.

See [the architecture and plan](docs/architecture/BREAKOUT_ARCHITECTURE.md) for what works today and what does not.

## Product boundaries

- **Breakout's own fixed rules decide.** The deterministic risk and validation engine has the final word. AI explains and may not change a verdict.
- **It works without any AI**, and no AI provider is compulsory.
- **Manual trading only.** There is no code that places, changes or cancels an order.
- **Open source does not include market data.** Each installation needs its own right to the prices it uses. A broker's data may not be shown to other people.
- **No proven edge yet.** TAKE is locked. Results so far are research.
- **Licence: MIT** ([LICENSE](LICENSE)). It covers Breakout's own code. Third-party material under `references/` keeps its own licence, and market data belongs to its providers.

## Trader application (Release 1)

`frontend/` is the public site plus the trader terminal (`/app/*`). `backend/` is the Hono/SQLite API with the TradeOS integration layer (contract v1 + read-only bridge), alerts and accounts. `adapter/` is the separate read-only OpenAlgo market-data adapter. Status, verification and outstanding items: [development report 2026-11-14](docs/audit/BREAKOUT_DEVELOPMENT_REPORT_2026-11-14.md).

```bash
PATH=/docker/breakout/runtime/tooling/node/bin:$PATH
npm ci --ignore-scripts && npm run typecheck && npm test && npm run build
# Browser e2e (headless Chromium in runtime/tooling):
BREAKOUT_E2E_CHROME=runtime/tooling/browsers/chromium_headless_shell-1194/chrome-linux/headless_shell node backend/test/e2e.terminal.ts
# Accounts: BREAKOUT_DB_PATH=... node backend/src/cli.ts create-user <name> [--admin]   (password on stdin)
```

## Trading Copilot (first module)

`frontend/` (assistant-ui, React) and `backend/` (Hono, AI SDK v7, SQLite) form the Trading Copilot. It's a chat assistant that uses the Adorbis AI Gateway today; other providers are planned. All trading-system tools are disabled in this release. Each turn carries a server-assembled, read-only **TradeOS evidence** block (intelligence coverage, scanner and next-candle readings for the selected instrument, and a live quote only from the real market-data adapter), with freshness and state; the AI Chat view shows exactly what the model receives. Unavailable readings are passed as unavailable and must not be estimated. See [the architecture](docs/architecture/TRADING_COPILOT.md), [deployment and rollback](docs/deployment/COPILOT_DEPLOYMENT.md) and [dependencies](docs/THIRD_PARTY_DEPENDENCIES.md).

```bash
PATH=/docker/breakout/runtime/tooling/node/bin:$PATH   # Node 22 for development; the host Node is unchanged
npm ci --ignore-scripts && npm run typecheck && npm test && npm run build
```

## Start here

1. [Repository import manifest](docs/REPOSITORY_IMPORT_MANIFEST.md)
2. [Workflow adaptation assessment](docs/WORKFLOW_ADAPTATION_ASSESSMENT.md)
3. [OpenAlgo integration reference](docs/OPENALGO_INTEGRATION_REFERENCE.md)
4. [Import limitations](docs/IMPORT_LIMITATIONS.md)

## Third-party reference material

- Selected MIT-licensed files from [Claude Trading Skills](https://github.com/tradermonty/claude-trading-skills) are under `references/vendor/claude-trading-skills/`.
- Selected MIT-licensed files from [Day Trader Skill](https://github.com/Jakeschincariol/day-trader-skill) are under `references/vendor/day-trader-skill/`.
- The complete AGPL-3.0 [OpenAlgo Desktop](https://github.com/marketcalls/openalgo-desktop) repository is pinned as a Git submodule at `references/upstream/openalgo-desktop`.

Fetch the OpenAlgo submodule after cloning:

```bash
git submodule update --init --recursive
```

Read each source licence and the import manifest before copying, modifying or distributing imported material.

## Important status

The imported code and tests are research references. They have not been integrated into Breakout runtime services, have not been tested against TradeOS/OpenAlgo/Collector deployments and have not been executed against a live broker. Do not use the reference scripts to place trades.
