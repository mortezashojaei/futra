# Changelog

All notable changes are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.3.3] - 2026-12-08

### Changed

- A new 60-second demo video, drawn from real runs and cut to an original soundtrack; the README
  shows it as a GIF and links the full video with sound.

## [0.3.2] - 2026-12-08

### Changed

- A rewritten README: what Futra answers, the five ways to use it (terminal, CI and monitoring,
  backtests, the library, AI agents), and why the real program beats a model, devnet or a plain fork.

## [0.3.1] - 2026-12-08

### Fixed

- `restore` in a scenario now rewinds the crowds along with the fork. Before, crowds kept their
  record from after the snapshot: traders the fork no longer held were counted as entered or
  liquidated, and the keeper skipped positions it believed already liquidated.
- A World trader whose tokens were paid out at resolution no longer stops a later path with an
  error, and a buy that fills nothing counts as refused.

### Added

- `PerpsSimulation.checkpoint()` and `WorldSimulation.checkpoint()` return a function that puts
  the simulation's record back as it was, for use with fork snapshots.

### Changed

- The README is now a short introduction; the walkthroughs with full output moved to
  [docs/GUIDE.md](docs/GUIDE.md).

## [0.3.0] - 2026-12-08

### Added

- Market simulation in scenarios. `crowd` adds traders who follow one rule: side, size and leverage
  (fixed or `{ min, max }`), an entry time spread (`enter.over`) or price condition (`enter.when:
  "-8%"`), and `exit.takeProfit`, `exit.stopLoss` or `exit.after`. `path` moves an oracle price in a
  straight line over ticks; at each tick the keeper liquidates every watched position the program
  accepts, then traders exit, then enter. `expectCrowd` asserts on a crowd's entries, open
  positions, closes, liquidations, refusals or PnL. Every trade is the program's; refused entries
  are counted by error name. Crowds are seeded by name, so runs repeat exactly.
- Scenario `positions`: copy real mainnet positions in, by address or `{ "recent": N }` pool
  transactions, for the keeper to liquidate during paths.
- `futra run` prints each path's timeline (price, pool value, utilisation, open positions, entries,
  exits, liquidations), the real positions liquidated in order, and a table of crowds with PnL.
  `--json` and the MCP `run_scenario` tool carry the full path reports.
- Library: `PerpsSimulation` (`addCrowd`, `watch`, `act`, `path`, `crowds`, `pool`), `planCrowd`,
  `parsePercent`; `JupiterPerps.poolValueUsd()` (the program's `getAssetsUnderManagement2`) and
  `utilisation(symbol)`; `SuccessfulTransaction.returnData`.
- Examples: `crowd-crash.json` and `real-positions-crash.json`.
- World market simulation. `WorldMaker` runs World's market maker (JanusFI's `JanusXpm…` program)
  from its mainnet binary: `buy` and `sell` mint and burn complete sets through World's `split` and
  `merge`, `quote` prices a trade in a sandbox, `setFairPrice` writes the maker's oracle, and
  `inventory` reads its holdings. World scenarios gain `crowd` (YES or NO buyers with a CASH
  `stake`, entry and exit rules), `path` (the maker's fair price of YES over time), `expectCrowd` and
  `expectMaker` (its PnL if YES or NO wins). Refused trades are counted by the maker's error code.
  `futra run` prints the timeline (fair price, the maker's ask and bid, supply, vault, its NO), the
  crowds and the maker's exposure. Example: `world-crowd.json`.
- `futra run`'s simulation output moved to `cli/simulation-output.ts`; `CrowdRules` is the part of a
  crowd every market shares.

## [0.2.0] - 2026-12-08

### Added

- `futra world settle --create-cash-accounts --fix-transactions <payer>`: the unsigned mainnet
  transactions that create the CASH accounts the fix needed (ten per transaction, paid by
  `<payer>`), each simulated on mainnet first; exits 1 if a simulation fails. `--json` carries them
  as `fix`. `SettlementReport.cashAccounts` lists the accounts created;
  `createCashAccountInstruction()` is exported.
- MCP `world_settle` takes `fixTransactions` (the payer wallet): the same unsigned, simulated
  transactions in the tool result; it implies `createCashAccounts`. A failed simulation makes the
  call a tool error whose text is the JSON report.
- `--alert` on `futra world settle` and `world markets --settle`: exit code 3 when the program would
  leave a wallet winner unpaid (resolve refused, vault short, or a payout refused; for `markets`,
  also a market that could not be settled). The outcomes or markets are named on stderr and in
  `--json` as `alert: { outcomes }` / `alert: { markets }`.
- `--alert-within <percent>` on `futra perps position`, `positions` and `recent`: exit code 3 when an
  open position is within that oracle move of its liquidation price, either side, or is liquidatable
  now; the positions are named on stderr and in `--json` as `alert: { within, positions }`. For cron
  jobs and bots.
- `futra world markets --search <words>` (`-s`): only markets whose title contains every word, any
  case; works with `--settle`. Titles are read 100 markets at a time, largest first, until `-n`
  match. Library: `World.listMarkets(fork, { search })`, `titleMatches()`; MCP `world_markets` takes
  `search`.
- `futra world markets`, `world market` and `world settle` show each market's title: the YES
  token's name from its Token-2022 metadata (`title` in `--json`, `MarketState.title`,
  `MarketListing.title`), so a market can be recognised without opening its address.
- `--price TOKEN=PRICE` or `TOKEN=±N%` (repeatable) on `futra perps position`, `positions` and
  `recent`: oracle, distance, fee time and the close payout are computed at that price; liquidation
  prices stay at mainnet prices. `prices` in `--json` lists each set price next to mainnet's, and
  the MCP perps tools take a `prices` array.
- `futra perps position` prints what closing the whole position now would pay its owner, from the
  program: the close runs in a sandbox with the owner's signature impersonated (`closeNow` in
  `--json`; the program's error name if it refuses). Library: `JupiterPerps.fetchCloseQuote()`.
- `futra perps recent` and `futra perps positions` show that payout less the collateral as a
  `PNL IF CLOSED` column (`closeNow` per row in `--json`). Owner accounts are copied in batched
  calls. Library: `JupiterPerps.fetchOwnerAccounts()` and `JupiterPerps.closeQuote()`.
- `futra backtest` compares the strategy with holding the starting balances, and
  `BacktestResult.holdValueUsd` gives that baseline. The wallet change alone mostly showed the price
  move of the idle half of the capital.
- `futra backtest` reports max drawdown against holding the starting balances, in USD
  (`BacktestResult.maxDrawdownVsHoldUsd`). The percentage drawdown of the whole wallet
  (`maxDrawdownEstimate`, still in the result) was mostly the price move of the idle capital:
  -8.29% versus -$141.57 for the README example.
- `futra world markets --settle`: settles each listed market YES and NO on the fork and reports,
  per outcome, the wallets and CASH the program refuses to pay. On the 10 largest live markets at
  slot 478880559 it refuses winners in 9 if YES wins (158 wallets, 8,247.40 CASH). The MCP
  `world_markets` tool takes `settle`.
- `futra world markets --settle --create-cash-accounts`: the same, paying each refused winner again
  after creating its missing CASH account, with the accounts and rent that takes. At slot 478896402
  the program then pays every winner in the 10 largest markets (158 accounts, 0.24319992 SOL if YES
  wins). The MCP `world_markets` tool takes `createCashAccounts`.
- `futra perps recent` and `JupiterPerps.fetchRecentPositions()`: open positions found in the JLP
  pool's latest transactions, with the program's liquidation prices. Needs no `getProgramAccounts`,
  so it runs on the public endpoint.
- `futra world settle --refused` and `SettlementReport.refusals`: each wallet the program refuses
  to pay, with its amount and the program's error. `--json` output includes the list.
- `futra world settle --create-cash-accounts` and `settle(outcome, { createCashAccounts })`: when the
  program refuses a payout and the receiver has no CASH account, create it and send the payout again,
  so the reported accounts and rent are what the fix costs. On market `HcibqECN…` the program then
  pays all 302 winning wallets instead of 226, after creating 76 accounts (0.11698224 SOL).
- `futra perps position --after <duration>` and `JupiterPerps.secondsToLiquidation()`: how long borrow
  fees alone take to make a position liquidatable at today's prices, and the program's liquidation
  price after up to 30 days of fees.
- `--sort size|distance|fees` on `futra perps recent` and `futra perps positions`: list the positions
  closest to liquidation, either side, or soonest to be liquidated by borrow fees, first.
- `futra perps recent` and `perps positions` show a `FEES LIQUIDATE IN` column, and their `--json`
  rows carry `liquidatableByFeesIn` (seconds, or null beyond 30 days).
- `futra mcp`: a Model Context Protocol server on stdio. Its tools run the perps, world, `run` and
  `schema` commands with `--json`, so agents can call them. `run_scenario` takes the scenario
  object itself, so an agent can run a scenario it wrote without a file.
- `futra run --inline <json>`: the scenario as a JSON string instead of a file.

### Fixed

- Piping output into a reader that stops early (`futra perps recent | head`) ends with exit code 0
  instead of an unhandled EPIPE stack trace.

- `futra perps position` with a wallet address printed "Invalid account discriminator". It now says
  the address is a wallet and gives the `futra perps positions` command for it; any other account
  that is not a JLP position, or one missing on mainnet, gets its own message
  (`JupiterPerps.position()` checks the account before decoding). Address arguments of `perps` and
  `world` commands that are not base58 addresses are usage errors (exit 2).
- The README and research notes said refused World payouts came from wallets that could not pay
  token-account rent. Wallet SOL balances do not support that: some paid wallets hold no SOL and
  one refused wallet holds 0.62 SOL. The README and research notes now give the verified cause: the
  program funds a missing CASH account from the closed outcome account's rent, and refuses when that
  account holds too little, cannot be closed, or would leave the wallet below rent exemption.
- `JupiterPerps.liquidationPrice()` threw a Node `RangeError` (u64 out of range in the oracle write)
  when every probe failed, as for a USDC-collateral short after more than about 33 days of
  unaccrued borrow interest. It now throws the program's `MathOverflow` as a `FutraError`, like
  `secondsToLiquidation()`, and its upward search stops at the highest price the oracle can hold.

## [0.1.0] - 2026-12-07

First release.

### Added

- **`Fork`: mainnet state in an in-process LiteSVM.**
  - Consistent-slot fetching, and production program loading (upgradeable and BPF loader 2).
  - Impersonated signers, time control, and synthetic writes that keep token supply consistent.
  - `sandbox` and `atomic` undo scopes.
  - Per-account provenance, an append-only synthetic-write log, and impersonation counts.
  - Deterministic snapshots, and a state hash.
- **`JupiterPerps`: the JLP pool through its original program.**
  - Discovery, oracle prices, and synthetic traders.
  - Open and close through request and keeper fill.
  - Liquidation, and program-derived liquidation prices.
  - Live position lookup, by address or by owner.
- **`World`: prediction markets through the original `prediCt` program.**
  - Discovery, group detection, and holder discovery.
  - Synthetic holders, operator resolution, pushed payouts, and settlement reports.
- **JSON scenarios for both protocols**, with a zod schema, a published JSON Schema and readable
  validation errors.
- **Backtests** over CSV, Binance-proxy or seeded synthetic price paths.
- **The `futra` CLI:**
  - Commands: `perps`, `world`, `snapshot`, `run`, `backtest`, `schema`.
  - `--json` output, `--snapshot` for offline runs, and meaningful exit codes.
