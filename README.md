# Futra

**Know what a live Solana market will do before it happens.**

Futra forks a live market (its production program and all of its state, down to every open
position) into a fast local Solana VM. Then it supplies what a real market runs on: price oracles,
keepers, operators, market makers and traders. Crash the price, fast-forward a month, send in a
thousand traders, resolve the outcome. Every result is executed by the program itself, not
estimated by a model.

One engine, five ways in:

| Use it from | To get |
|---|---|
| **Terminal** | Liquidation prices, payout checks and market simulations, one command each |
| **CI and monitoring** | Scenarios with pass/fail checks; alerts exit `3` before a position or a payout goes wrong |
| **Backtests** | Your strategy against the real program, with its fees, limits and liquidations |
| **Your code** | A TypeScript library for bots, risk engines and dashboards |
| **AI agents** | An MCP server: agents query markets, then write and run their own scenarios |

<p align="center">
  <a href="https://github.com/mortezashojaei/futra/raw/main/media/futra-demo.mp4">
    <img src="https://raw.githubusercontent.com/mortezashojaei/futra/main/media/futra-demo.gif" alt="Futra in 60 seconds: a simulated SOL crash liquidates 153 positions through Jupiter's program; World's program would refuse 76 of 302 winners until their accounts exist; World's market maker hits its limit and stands to lose $79,535; five ways to use Futra" width="100%">
  </a>
  <br>
  <sub>60 seconds, drawn from real Futra runs · <a href="https://github.com/mortezashojaei/futra/raw/main/media/futra-demo.mp4">full video with sound</a></sub>
</p>

Futra supports **[Jupiter Perpetuals](https://jup.ag/perps)** (the JLP pool) and
**[World](https://world.xyz)** prediction markets. Try it with no setup:

```bash
npx futra perps recent      # live positions, each with the price the program liquidates it at
```

## What you can find out

### Where does a position break?

Futra asks Jupiter's program itself at what price it would liquidate any live position. It also
reports how long borrow fees take to get there, and what closing the position would pay now.

```
$ futra perps position BjFJGrgGtGrqX1DRb9edSNE6dYgtQskgJYynbPhEcszS
LONG SOL  $45,000.00 notional · $511.78 collateral · 87.9x
entry 59.2284 · oracle 59.9973
the program liquidates at 58.7119 (-2.14% from the oracle)
at today’s prices, borrow fees do not make it liquidatable within 30 days
closing it now pays 17.7410 SOL ($1,064.41, +$552.64 against the collateral) after the program’s fees
```

### Will this market pay its winners?

Futra resolves a live prediction market on a fork and makes every payout through World's program.

```
$ futra world settle HcibqECNR5kGAJefwtQjdv2fPdPTq68HSxLqxiXyB4vz
if YES wins
  collateral  vault 16,930.64 CASH for 16,930.04 winning tokens → solvent
  payouts     226 wallets paid 13,064.48 of 16,930.04 CASH owed
  refused     59 wallets, 2,349.40 CASH: InsufficientLamportsForSettlementAta
  refused     7 wallets, 946.53 CASH: CouldNotInitPayoutReceiverSettlementAta
  refused     10 wallets, 569.63 CASH: InsufficientFundsForRent
```

On World's largest market, the money is there, but the program would refuse to pay 76 of its 302
winners. Futra traces all 76 to one cause: those winners have no account to receive the payout.
Add `--create-cash-accounts` and Futra proves the fix works: every winner gets paid, for 0.117 SOL
of rent. `--fix-transactions` prints the mainnet transactions that apply it.

### What happens if people do this?

Describe a crowd of traders and how the price moves. Futra sends each trader through the real
program, tick by tick, with a keeper liquidating whatever the program allows. From
[crowd-crash.json](examples/scenarios/crowd-crash.json):

```json
{ "do": "crowd", "name": "momentum longs", "traders": 150, "market": "SOL", "side": "long",
  "sizeUsd": { "min": 2000, "max": 40000 }, "leverage": { "min": 20, "max": 100 } },
{ "do": "path", "market": "SOL", "change": "-18%", "over": "6h" }
```

```
$ futra --snapshot jlp.fsnap run examples/scenarios/crowd-crash.json
...
  CROWD            SIDE        TRADERS   ENTERED   OPEN   TOOK PROFIT   STOPPED OUT   TIMED OUT   LIQUIDATED   REFUSED           PNL
  momentum longs   LONG SOL        150       150      0                                                  150             -$62,300.45
  shorts           SHORT SOL        40        40      0            40                                                    +$47,160.38
  dip buyers       LONG SOL         50        50      0                          47                        3             -$22,419.24
```

The crowd's rules are your assumptions. Every fill, refusal, fee and liquidation comes from the
program. You can also run today's real positions through the same crash and see which ones are
liquidated, in what order, and what happens to the pool.

Prediction markets work the same way: crowds buy and sell through World's real market maker as
belief moves. In one run on the Albon market, the maker sold YES until it hit its limit and then
refused every later buyer. It ended up facing a $79,535 loss if YES wins.

### Does my strategy survive the real program?

A strategy is a small JavaScript function. The backtest replays a price path through Jupiter's
program, so every open, close, borrow fee and liquidation is the program's own:

```
$ futra --snapshot jlp.fsnap backtest examples/strategies/sma-crossover.mjs --bars 336
SOL · 336 bars · 46 trades · 0 liquidations
...
wallet $20,000.00 → $20,992.10; holding the starting balances: $21,069.13
strategy vs holding -$77.02
```

The wallet grew, but by $77 less than simply holding would have. The result counts every fee the
program charged.

## Why not just use…

- **A risk model or spreadsheet?** A model re-implements the protocol's math and drifts from it.
  Futra asks the program itself.
- **Devnet?** Devnet has none of the real positions, liquidity or markets. Futra uses mainnet's.
- **A plain mainnet fork?** On a plain fork the program sits idle: no oracle updates, no keepers to
  fill orders, no operator to resolve markets, no traders. Futra plays every one of these roles,
  and logs each input it makes up.

## Who it is for

- **Traders and bot builders:** know your liquidation price and test strategies against the real
  program.
- **Risk teams and liquidity providers:** stress-test the pool with today's open positions.
- **Prediction-market operators and market makers:** check a market will pay out before it
  resolves, and see your exposure if belief swings.
- **Agent builders:** give an AI agent a way to try a market before it acts in it.

## How it works

```
 mainnet ──── copy program + accounts ────▶  in-process Solana VM (LiteSVM)
                                                  ▲
                         Futra plays the missing actors: oracle, keeper,
                         operator, market maker, crowds of traders
                                                  │
                                                  ▼
                 results from the unmodified program + a log of every made-up input
```

- **Real where it counts.** The production program and mainnet state decide every outcome.
- **Honest about the rest.** Prices you set, balances you give traders, and signatures Futra
  stands in for are listed in every report.
- **Fast and repeatable.** Each action takes milliseconds. Save a snapshot and everything runs
  offline, and the same scenario always gives the same result.

## Scenarios

A scenario is a JSON file of steps: trade, move the price, advance time, add a crowd, resolve, and
check the result. Write one by hand, have an agent write it, or run it in CI, where a failed check
exits `1`.

```json
{
  "name": "A SOL squeeze liquidates a 10x short at the program's own threshold",
  "protocol": "jupiter-perps",
  "traders": { "alice": { "USDC": 1000 } },
  "steps": [
    { "do": "open", "trader": "alice", "market": "SOL", "side": "short", "sizeUsd": 1000, "collateral": 100, "as": "short" },
    { "do": "price", "market": "SOL", "toLiquidation": "short", "beyond": "-0.05%" },
    { "do": "liquidate", "position": "short", "expect": "refused" },
    { "do": "price", "market": "SOL", "toLiquidation": "short", "beyond": "+0.05%" },
    { "do": "liquidate", "position": "short", "expect": "success" }
  ]
}
```

More are in [examples/scenarios](examples/scenarios). Editors autocomplete steps from the published
[JSON Schema](schema/scenario.schema.json).

## Get started

```bash
npm install futra          # CLI and TypeScript library, Node 22+
npx futra --help
```

Jupiter Perps works on the public RPC. World needs an RPC that serves `getProgramAccounts`, such as
Helius. Set it in `FUTRA_RPC_URL` or a `.env` file.

```ts
import { Fork, JupiterPerps } from 'futra';

const perps = await JupiterPerps.load(new Fork());
const trader = perps.createTrader('alice', { USDC: 1_000 });
const { position } = perps.openPosition(trader, { market: 'SOL', side: 'short', sizeUsd: 1_000, collateral: 100 });
perps.liquidationPrice(position);   // the program's answer, not a formula
```

For AI agents (Claude Code shown; other MCP clients run the same command):

```bash
claude mcp add futra -- npx futra mcp
```

The [guide](docs/GUIDE.md) covers every command, the simulation, backtesting and the library, with
real output. [Architecture](docs/ARCHITECTURE.md) explains the design and
[research](docs/RESEARCH.md) the evidence behind it.

## Limits

- Two markets so far: Jupiter Perps and World.
- No past states. Futra starts from today's mainnet; backtests replay price paths on today's pool.
- The market moves only as you script it. Crowds follow fixed rules, and liquidations don't push
  the price.
- Futra stands in for Jupiter's keepers and World's market-maker quoter, using their mainnet
  accounts as of December 2026. If those accounts change, trades fail with the program's own error.
- The [guide](docs/GUIDE.md#simulating-a-market) and [architecture](docs/ARCHITECTURE.md) list the
  finer points.

## Development

```bash
npm install && npm run check    # lint, typecheck, tests against the original programs
```

Apache-2.0. Futra is not affiliated with Jupiter, World or DFlow. The Jupiter Perps IDL is from
`julianfssen/jupiter-perps-anchor-idl-parsing`; see [NOTICE](NOTICE).
