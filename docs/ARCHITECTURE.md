# Architecture

Futra answers one question: *what will this protocol's production program do in this situation?*

To answer it, Futra does three things:

1. Copies the program and the state it touches from mainnet.
2. Executes the program, unmodified, in an in-process SVM.
3. Stands in for the off-chain actors that a plain fork is missing.

The evidence behind each decision is in [RESEARCH.md](RESEARCH.md).

## Layers

```
cli/            futra command: thin, testable (injected IO), JSON on demand
scenario/       JSON scenarios: zod schema (types + published JSON Schema) and runner
backtest/       strategy replay over a price path; data sources
simulation/     markets with people in them: rule-following crowds and price paths, over an adapter
protocols/      one adapter per protocol: discovery, actors, quirks
  jupiter-perps/  request + keeper fill, Doves oracle, IDL-driven instructions
  world/          operator resolution and pushed payouts, the market maker, reverse-engineered layouts
core/           Fork (LiteSVM + mainnet), snapshots, provenance, errors, amounts, RPC
```

Dependencies point down only: `cli → scenario → simulation/backtest → protocols → core`.

## Core decisions

### The engine

| Decision | Choice | Why |
|---|---|---|
| Engine | LiteSVM in-process | Forks in under a second, executes in about 1 ms, needs no daemon, and is deterministic. Surfpool remains the right tool when a wallet or UI needs an RPC endpoint. |
| Network boundary | Only `fetch`, `fetchProgram`, adapter `load` and `fetch*` methods do I/O, all through `Fork.query` | Everything else is synchronous and deterministic. Loading skips accounts already present, so the same code runs online and offline. |
| Fork consistency | `getMultipleAccounts` in batches of 100 | Accounts in a batch share a slot, and each account records the slot it came from. |

### State and snapshots

| Decision | Choice | Why |
|---|---|---|
| What-ifs | An undo log (`sandbox`, `atomic`) | LiteSVM has no checkpoints. Each frame records an account's first prior value, plus the clock and log lengths, so rollback costs only what changed. |
| Snapshots | Our own gzipped JSON with programs, accounts, provenance, logs and labels | LiteSVM's `toBytes` fails for programs over 4 MiB. Our format is portable, inspectable and deterministic. |

### Honesty about inputs

| Decision | Choice | Why |
|---|---|---|
| Provenance | Each account is marked `mainnet`, `executed` or `synthetic`. Direct writes go to an append-only log by `kind`, and impersonations are counted. | A report can always separate real state from made-up inputs. |
| Synthetic balances | Changing a token balance also moves the mint's supply | Cheats keep the token internally consistent, so programs that read supply behave correctly. |

### Conventions

| Decision | Choice | Why |
|---|---|---|
| Units | `Fork` uses `bigint` base units; adapters use `number` human units with exact decimal conversion | No floating-point drift reaches on-chain balances. |
| Errors | `FutraError` subclasses. Program errors are decoded per program from logs and IDLs. | Callers can branch on `error.name`. Codes are not global: programs reuse numbers. |
| Instructions | Built from the IDL by name, with account order and flags taken from the IDL | A missing or misspelled account fails before execution, not as an opaque on-chain error. |

## Adapters

An adapter owns everything protocol-specific:

- discovering accounts;
- the actors it impersonates;
- the order of operations its program requires;
- translating between human units and the program's.

Two rules apply to every adapter:

1. **Act through the program's own instructions.** A direct write is acceptable only when no
   instruction can produce the state, such as a signed oracle price. It must be logged with a
   `kind`.
2. **Impersonate, never bypass.** The program still runs every check it has. Futra only supplies
   a signature it cannot produce.

### Jupiter Perps

- **Opening and closing.** Two steps, as on mainnet: the trader's request, then the keeper's fill
  and `closePositionRequest3` one second later. Both run inside `atomic`.
- **Prices.** Written to the Doves `AgPriceFeed`. Every other feed is re-stamped, because the
  program rejects stale prices.
- **Liquidation price.** Found by bisecting over simulated `liquidateFullPosition4` calls inside
  `sandbox`. The program decides, so fees, interest and rounding are its own.

- **Pool value.** Read from the program's own `getAssetsUnderManagement2` view instruction, simulated
  with every custody and price feed as remaining accounts, and its return data decoded. Nothing is
  recomputed in TypeScript.

### World

- **Group membership.** Asked of the program: a standalone resolve of a group member fails with
  `MarketIsGroupMember`. The group is found among the fork's accounts first, and only then on
  mainnet.
- **Payouts.** Pushed by the operator, as on mainnet. User settings are created only when the
  program demands them.
- **Holders.** Read from fork state. `fetchHolders` copies them in once.
- **The market maker.** `WorldMaker` runs JanusFI's `JanusXpm…` program, which is how users buy on
  World. Its state account per market is found with `getProgramAccounts` once and kept as a fork
  label, so snapshots reload offline. Its oracle is treated like Doves: the fair price is written,
  and the timestamps are re-stamped before every trade, because a stale oracle makes the maker quote
  1.00. DFlow's router authority, a second signer on every trade, is impersonated.

## Simulation

A scenario answers "what does the program do if *I* do this?". A simulation answers "what does it do
if *people* do this?". It is the same machinery with more actors:

| Decision | Choice | Why |
|---|---|---|
| Behaviour | A crowd is N traders sharing one rule: side, size (and leverage on perps), fixed or a range, an entry time or price condition, and take-profit, stop-loss or holding-time exits | Rules are small enough to read in a scenario and to state as the assumption. Anything richer belongs in a backtest strategy. |
| Execution | Every entry, exit and liquidation goes through the adapter, so through the programs (Jupiter Perps; World's market maker and World) | The program, not the simulation, decides fills, refusals, fees and thresholds. A refused entry is a result, counted by its error name. |
| Time | A path moves one oracle price in a straight line over ticks. Each tick: the keeper liquidates, traders exit, traders enter | Liquidation comes first because a keeper acts on the adverse price before a trader can react. Shapes are composed from several paths. |
| Clock | Ticks follow an absolute schedule | Each two-step trade takes a second of fork time; a crowd entering together must not stretch the path. |
| Randomness | Seeded by the crowd's name (`core/random.ts`, shared with synthetic price paths) | Scenarios stay reproducible: the same file gives the same state hash. |
| Real positions | `positions` copies mainnet positions in, by address or from recent pool transactions; the keeper watches them like crowd positions | A stress test on today's open interest, without `getProgramAccounts`. |
| Rewinding | A simulation's own record (who entered, holds, closed or was liquidated) is saved by `checkpoint()` with each scenario `snapshot` and put back on `restore` | The fork and the people in it must rewind together, or a what-if branch starts from traders who no longer exist. `fork.sandbox` rewinds the fork only, so it suits quotes, not simulated paths. |

`PerpsSimulation` and `WorldSimulation` are protocol-specific; the rules in `simulation/crowd.ts`
(`CrowdRules`, entries, exits, paths) are pure functions both share. On World there is no keeper:
each tick crowds sell, then buy, and resolution stays a separate `settle` step. A price path moves
the maker's fair price of YES, and the report adds what the maker makes under each outcome.

## Adding a protocol

1. Map the program on mainnet: instructions, accounts, actors, failure modes. Record the evidence
   in `docs/RESEARCH.md`.
2. Write `protocols/<name>/` with a static `load(fork, ...)` that only fetches what is missing.
   Make state-changing methods synchronous and atomic where the protocol is multi-step.
3. Register the program's errors with `fork.errors.register(programId, errors)`.
4. Add integration tests that run the original program from a cached snapshot. Include at least
   one test where the program *refuses*.
5. Add a scenario driver and schema branch if scenarios should drive it, and a simulation in
   `simulation/` if crowds should trade it, reusing the rules in `simulation/crowd.ts`.

## Roadmap

Ordered by value per effort:

1. **Pool-wide stress test.** Done for recent positions: `positions` plus a `path` reports which
   positions the program liquidates, in what order, and the pool's value at each tick. Loading
   *every* open position needs `getProgramAccounts`.
2. **Event decoding.** Parse Anchor self-CPI events (fills, fees, liquidation penalties) into
   reports, instead of inferring them from balance changes.
3. **Limit orders and TP/SL.** Wrap `instantCreateLimitOrder` and `instantCreateTpsl`, with a
   keeper emulator that triggers them.
4. **Surfpool bridge.** Export a snapshot as Surfpool account overrides, so a UI can point at the
   same state.
5. **MCP server.** Done: `futra mcp`.
6. **World buy side.** Done for event markets through the maker (`JanusXpm…`). Left: the
   crypto "Up" markets' maker (`2DNbzPoc…`), DFlow's own routing, and names for the maker's errors.
7. **Historical replay.** Only with a real data source, such as Doves `UpdateAgPrice2` history from
   an indexer.

## Upstream contributions

- **LiteSVM:** the `toBytes()` preallocation limit (4 MiB) blocks snapshots of large programs.
- **Community Jupiter IDL:** add `closePositionRequest3`, and mark `closePositionRequest2` as
  removed.
