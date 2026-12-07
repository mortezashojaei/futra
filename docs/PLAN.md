# Implementation plan

Built on the Phase 2 result: original Jupiter Perps program, in-process LiteSVM, keeper
impersonation, and synthetic oracle writes with provenance.

## Architecture decisions

| Decision | Choice | Why |
|---|---|---|
| Execution engine | LiteSVM in-process (Node) | Forks in ~0.3 s, executes in ~1 ms, restores in ~11 ms; deterministic; no daemon to install. Surfpool stays the right tool for wallets and UIs that need an RPC endpoint (see roadmap). |
| Language | TypeScript, ESM, Node ≥ 20 | Where Solana trading bots, SDKs and agent frameworks live; `npx` onboarding |
| Fork consistency | `getMultipleAccounts` batches of 100 | All accounts in a batch share one slot; JLP needs 37 |
| Snapshots | Our own account-level gzip JSON (programs included) | LiteSVM `toBytes` fails over 4 MiB; ours is 750 KB, portable, inspectable, and keeps provenance |
| Truthfulness | Per-account provenance plus an append-only synthetic-input log | Never confuse a direct write with a protocol transition |
| Protocol adapters | One class per protocol owning discovery, actors and quirks | One excellent integration first |
| Interfaces | Library, CLI with `--json`, JSON scenarios | Humans, CI, bots and agents share one surface |

## MVP scope (done)

- [x] `Fork`: load, program loading from ProgramData, cheats, clock, impersonation, send/simulate
      with decoded program errors, rollback, snapshots, state hash, synthetic-input log
- [x] `JupiterPerps`: auto-discovery; markets and prices; traders; open, close and liquidate
      through the keeper flow; `findLiquidationPrice`; `loadPosition` for live positions
- [x] Scenario runner (JSON) with assertions, snapshots and a deterministic report
- [x] Backtest engine (price-path replay through the program) with CSV, Binance-proxy and seeded
      synthetic data
- [x] CLI: `fork`, `markets`, `liq-price`, `run`, `backtest`
- [x] 21 tests: offline core tests plus integration tests against the real program
- [x] Research report and documented limitations

## Next (ordered by value per effort)

1. **Live-position discovery**: `marketforge positions --owner <wallet>` via `getProgramAccounts`
   memcmp on `Position.owner` (needs an RPC that allows gPA).
2. **Pool-wide stress test**: load all open positions, apply a price path, and report which the
   program liquidates and in what order, plus JLP AUM impact. This is the most requested risk
   question for JLP holders.
3. **Event decoding**: parse Anchor self-CPI events (fills, fees, liquidation penalties) into the
   reports instead of inferring from balance changes.
4. **Limit orders and TP/SL** (`instantCreateLimitOrder`, `instantCreateTpsl`) with a keeper
   emulator that triggers them as prices cross.
5. **Surfpool bridge**: export a MarketForge snapshot as Surfpool account overrides, so a UI or
   wallet can point at a surfnet showing the same scenario.
6. **MCP server**: wrap the CLI verbs as tools for agents (the JSON output is already
   machine-ready).
7. **World buy side**: fork JanusFI and the DFlow route so scenarios can buy positions the way
   users do, then settle them. **Done so far:** the World adapter for resolution and pushed
   payouts (`World`, `settleMarket`, `world markets|market|settle`, 8 integration tests).
   Velocity (Drift's relaunch) is still the next perps candidate to evaluate.
8. **Historical replay**: only with a real data source, such as Doves `UpdateAgPrice2` history from
   an indexer. Until then backtests stay labelled as price-path replay.

## Upstream contributions

- LiteSVM: `toBytes()` preallocation limit (4 MiB) blocks snapshots of large programs.
- Community Jupiter IDL: add `closePositionRequest3`; mark `closePositionRequest2` as removed.
