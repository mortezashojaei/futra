# Changelog

All notable changes are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- `futra perps recent` and `JupiterPerps.fetchRecentPositions()`: open positions found in the JLP
  pool's latest transactions, with the program's liquidation prices. Needs no `getProgramAccounts`,
  so it runs on the public endpoint.
- `futra world settle --refused` and `SettlementReport.refusals`: each wallet the program refuses
  to pay, with its amount and the program's error. `--json` output includes the list.

### Fixed

- The README and research notes said refused World payouts came from wallets that could not pay
  token-account rent. Wallet SOL balances do not support that: some paid wallets hold no SOL and
  one refused wallet holds 0.62 SOL. The notes now state only what was observed.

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
