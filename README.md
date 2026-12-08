# Futra

<p align="center">
  <a href="https://github.com/mortezashojaei/futra/raw/main/media/futra-demo.mp4">
    <img src="https://raw.githubusercontent.com/mortezashojaei/futra/main/media/futra-demo.gif" alt="Futra in 30 seconds: the exact liquidation price of a live Jupiter Perps position, settling a live World prediction market, and a reproducible scenario" width="100%">
  </a>
  <br>
  <sub>30 seconds of real Futra output. <a href="https://github.com/mortezashojaei/futra/raw/main/media/futra-demo.mp4">Full-quality video (MP4, 1080p)</a>.</sub>
</p>

**Know what a live Solana market will do before it happens.**

Futra copies a protocol's production program and its live state from mainnet into an SVM that runs
inside your process. A plain fork lacks the actors that keep a market moving, so Futra plays them:
keepers, oracles, operators, market makers, and crowds of traders.

From there you can move prices, advance time, trade, liquidate, resolve, pay out and rewind, each
in milliseconds and offline after the first fork. Every number Futra reports comes from running the
unmodified mainnet program. Every input that did not come from mainnet is logged.

Futra supports two markets:

- **[Jupiter Perpetuals](https://jup.ag/perps).** Get the exact liquidation price of any live
  position, fill trades through Jupiter's real request-and-keeper flow, simulate crowds and
  crashes, and backtest strategies.
- **[World](https://world.xyz) prediction markets.** Resolve any live market and push every payout,
  find the winners the program would refuse to pay, and simulate trading through World's real
  market maker before the event.

## Quick start

```bash
npx futra perps recent                 # live positions, with the price the program liquidates each at
npx futra perps position <address>     # one position: liquidation price, fee drift, what closing pays
```

```
$ futra perps position BjFJGrgGtGrqX1DRb9edSNE6dYgtQskgJYynbPhEcszS
LONG SOL  $45,000.00 notional · $511.78 collateral · 87.9x
entry 59.2284 · oracle 59.9973
the program liquidates at 58.7119 (-2.14% from the oracle)
at today’s prices, borrow fees do not make it liquidatable within 30 days
closing it now pays 17.7410 SOL ($1,064.41, +$552.64 against the collateral) after the program’s fees
```

Node 22 or later. The public RPC endpoint works for Jupiter Perps. World commands and
`perps positions` need an RPC that serves `getProgramAccounts`, such as Helius. Set it with
`FUTRA_RPC_URL` (a `.env` file works) or `--rpc`. Futra never prints API keys.

## What it answers

### Will this market pay its winners?

```
$ futra world settle HcibqECNR5kGAJefwtQjdv2fPdPTq68HSxLqxiXyB4vz
if YES wins
  collateral  vault 16,930.64 CASH for 16,930.04 winning tokens → solvent
  payouts     226 wallets paid 13,064.48 of 16,930.04 CASH owed
  refused     59 wallets, 2,349.40 CASH: InsufficientLamportsForSettlementAta
  refused     7 wallets, 946.53 CASH: CouldNotInitPayoutReceiverSettlementAta
  refused     10 wallets, 569.63 CASH: InsufficientFundsForRent
```

On World's largest market the vault is solvent, but the production program refuses 76 of 302
winners. All 76 refusals have one cause: the winner has no CASH token account, and the rent the
program recovers is too little to create one. `--create-cash-accounts` creates those accounts and
pays again; the program then pays all 302 winners, for 0.117 SOL of rent. `--fix-transactions`
prints the mainnet transactions that apply the fix. `world markets --settle` runs the same check
across markets, and `--alert` exits `3` when a winner would go unpaid, so a CI job can catch it
before resolution.

### What happens if the crowd does this?

A scenario can put people in the market. A **crowd** is many traders following one rule: the side
they take, how large, how much leverage, when they enter and when they leave. A **path** moves the
price tick by tick. At every tick the keeper liquidates what the program accepts, then traders exit,
then traders enter. The behaviour is the assumption you supply. Every trade, refusal and
liquidation is the program's own.

```json
{ "do": "crowd", "name": "momentum longs", "traders": 150, "market": "SOL", "side": "long",
  "sizeUsd": { "min": 2000, "max": 40000 }, "leverage": { "min": 20, "max": 100 }, "enter": { "over": "3h" } },
{ "do": "path", "market": "SOL", "change": "-18%", "over": "6h", "every": "15m", "as": "crash" }
```

```
$ futra --snapshot jlp.fsnap run examples/scenarios/crowd-crash.json
...
crowds
  CROWD            SIDE        TRADERS   ENTERED   OPEN   TOOK PROFIT   STOPPED OUT   TIMED OUT   LIQUIDATED   REFUSED           PNL
  momentum longs   LONG SOL        150       150      0                                                  150             -$62,300.45
  shorts           SHORT SOL        40        40      0            40                                                    +$47,160.38
  dip buyers       LONG SOL         50        50      0                          47                        3             -$22,419.24
```

The full report also has a timeline of liquidations, pool value and utilisation, all computed by the
program. Real mainnet positions can join the crowds: `"positions": { "recent": 200 }` copies in every
open position from the latest pool transactions, and the report lists which of them the keeper
liquidates, in order.

Prediction markets work the same way. On World, crowds buy YES or NO from World's market maker,
running its own mainnet program, while the maker's fair price follows the path:

```
$ futra run examples/scenarios/world-crowd.json
...
market maker in this market: CASH -$79,535.19, YES +0.00, NO +86,016.44 · makes -$79,535.19 if YES wins, +$6,481.25 if NO wins
```

On "Alexander Albon wins DC26", the maker sold YES until it held 100,000 NO and then refused every
buyer. It would not buy YES back, so take-profit orders never filled. It ends the rally losing
$79,535 if YES wins.

### Does my strategy survive the real program?

```
$ futra --snapshot jlp.fsnap backtest examples/strategies/sma-crossover.mjs --bars 336
SOL · 336 bars · 46 trades · 0 liquidations
...
wallet $20,000.00 → $20,992.10; holding the starting balances: $21,069.13
strategy vs holding -$77.02
```

The program executes every open, close and liquidation, with borrow fees accruing as bars advance
the clock. Bars come from a CSV file, from Binance, or from a seeded random walk.

The [guide](docs/GUIDE.md) walks through every command and option with real output.

## Scenarios

A scenario is a JSON file that you can write by hand, generate with an agent, review in a pull request
and run in CI. Editors autocomplete it from the published JSON Schema. Runs are deterministic: the same
scenario from the same snapshot produces the same state hash, crowds included.

```json
{
  "$schema": "https://unpkg.com/futra/schema/scenario.schema.json",
  "name": "A SOL squeeze liquidates a 10x short at the program's own threshold",
  "protocol": "jupiter-perps",
  "traders": { "alice": { "USDC": 1000 } },
  "steps": [
    { "do": "open", "trader": "alice", "market": "SOL", "side": "short", "sizeUsd": 1000, "collateral": 100, "as": "short" },
    { "do": "snapshot", "name": "opened" },
    { "do": "price", "market": "SOL", "toLiquidation": "short", "beyond": "-0.05%" },
    { "do": "liquidate", "position": "short", "expect": "refused" },
    { "do": "price", "market": "SOL", "toLiquidation": "short", "beyond": "+0.05%" },
    { "do": "liquidate", "position": "short", "expect": "success" },
    { "do": "restore", "name": "opened" },
    { "do": "expect", "position": "short", "open": true }
  ]
}
```

| Protocol | Steps |
|---|---|
| any | `advance`, `snapshot`, `restore` |
| `jupiter-perps` | `open`, `close`, `price`, `liquidate`, `liquidationPrice`, `expect`, `expectBalance`, `crowd`, `path`, `expectCrowd` |
| `world` | `holder`, `resolve`, `redeem`, `settle`, `expectCash`, `expectSolvent`, `crowd`, `path`, `expectCrowd`, `expectMaker` |

```bash
futra snapshot perps -o jlp.fsnap                        # freeze live state, program bytes included
futra --snapshot jlp.fsnap run examples/scenarios/squeeze-liquidation.json
```

A failed expectation exits `1`. The report, which `--json` prints in full, names every program error and
lists every synthetic input. See [examples/scenarios](examples/scenarios).

## Library

```ts
import { Fork, JupiterPerps, PerpsSimulation } from 'futra';

const fork = new Fork();                                  // FUTRA_RPC_URL or the public endpoint
const perps = await JupiterPerps.load(fork);              // program, pool, custodies, oracles

const alice = perps.createTrader('alice', { USDC: 1_000 });
const { position } = perps.openPosition(alice, { market: 'SOL', side: 'short', sizeUsd: 1_000, collateral: 100 });
const threshold = perps.liquidationPrice(position);       // asked of the program, not a formula

const market = new PerpsSimulation(perps);
market.addCrowd({ name: 'degens', traders: 100, market: 'SOL', side: 'long', sizeUsd: 5_000, leverage: { min: 30, max: 90 } });
const crash = market.path({ market: 'SOL', to: perps.price('SOL') * 0.9, seconds: 6 * 3_600 });
crash.liquidations;                                       // in order, with size and price
crash.poolValueUsd;                                       // { start, end, change }, from the program
```

```ts
import { Fork, World } from 'futra';

const fork = new Fork();
const market = await World.load(fork, 'HcibqECNR5kGAJefwtQjdv2fPdPTq68HSxLqxiXyB4vz');
await market.fetchHolders();
const ifYes = fork.sandbox(() => market.settle('YES'));   // settle, report, then undo everything
ifYes.solvent;                                            // the vault covers every winning token
ifYes.refusals;                                           // one entry per wallet the program refuses to pay
```

Only loading touches the network. Everything after it is synchronous, local and deterministic.
`fork.sandbox(fn)` undoes everything `fn` changed. See the [library reference](docs/GUIDE.md#library-reference).

## Agents

`futra mcp` serves the commands as Model Context Protocol tools, so an agent can query the programs and
run scenarios it writes:

```bash
claude mcp add futra -- npx futra mcp
```

## What is real and what is synthetic

| Real: mainnet state, executed by the original programs | Synthetic: always logged |
|---|---|
| Jupiter Perps program, pool, custodies, vaults; every fill, fee, borrow charge and liquidation | Oracle prices and their timestamps |
| World's program, markets, vaults and holders; every resolution and payout | Trader balances and SOL for rent |
| World's market maker (JanusFI); every buy, sell and refusal | The maker's fair price |
| SPL Token, Token-2022, Associated Token Account | Keeper, operator and router signatures (impersonated) |
| The pool's value, as the program computes it | Crowd behaviour, price paths and the outcome you resolve |

Signature verification is off, but programs still enforce their signer, owner and authority checks.
Each report ends with a summary of synthetic writes and impersonated signers.

## Limitations

- **Two protocols.** Futra supports Jupiter Perps (the JLP pool) and World. Drift's production
  program no longer runs that protocol ([research](docs/RESEARCH.md)).
- **No historical state.** RPCs do not serve accounts at past slots. Backtests replay a price path
  on today's pool, not past states.
- **The market moves only as you script it.** No other LPs or markets move. Crowds follow fixed
  rules and do not react to each other. Liquidations do not push the price.
- **Off-chain actors are played, not run.** Fills impersonate Jupiter keepers, and maker trades use
  DFlow's router accounts, both as seen in December 2026; if either rotates, the failure names the
  cause. The maker's quoter is replaced by the fair price you set. DFlow's own routing and fees are
  skipped.
- **Checks happen at ticks.** Liquidation is checked at each tick or bar, not continuously.
- **Market orders only.** Limit orders and on-chain take-profit/stop-loss orders are not wrapped.
- **Fee projections stop at 30 days.** Beyond about 33 days the program's own arithmetic overflows
  for USDC-collateral shorts.
- **World's layout is reverse-engineered,** since World publishes no IDL. Split outcomes are not
  settled.

## Development

```bash
npm install
npm run check     # lint, typecheck, all tests
```

Unit tests run offline. Integration tests run the original mainnet programs. Their first run forks
mainnet into `.futra/` (World tests need `FUTRA_RPC_URL` with `getProgramAccounts`), and later runs
are offline. [ARCHITECTURE.md](docs/ARCHITECTURE.md) explains the design and
[RESEARCH.md](docs/RESEARCH.md) the evidence behind it.

## License

Apache-2.0. The Jupiter Perps IDL comes from the community repository
`julianfssen/jupiter-perps-anchor-idl-parsing`, with one instruction added; see [NOTICE](NOTICE).
Futra is not affiliated with Jupiter, World or DFlow.
