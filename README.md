# Futra

<p align="center">
  <a href="https://github.com/mortezashojaei/futra/raw/main/media/futra-demo.mp4">
    <img src="https://raw.githubusercontent.com/mortezashojaei/futra/main/media/futra-demo.gif" alt="Futra in 30 seconds: the exact liquidation price of a live Jupiter Perps position, settling a live World prediction market, and a reproducible scenario" width="100%">
  </a>
  <br>
  <sub>30-second demo with real Futra output. <a href="https://github.com/mortezashojaei/futra/raw/main/media/futra-demo.mp4">Watch the full-quality video (MP4, 1080p)</a>.</sub>
</p>

**Know what a live Solana market will do to your money before it happens.**

Futra copies a protocol's production program and live state from mainnet into an in-process SVM
on your machine. It then plays the off-chain actors a plain fork is missing: keepers, oracle feeds
and market operators.

With that you can move prices, advance time, trade, liquidate, resolve, pay out and rewind. Each
action takes milliseconds, and after the first fork everything runs offline.

Every number Futra reports comes from executing the unmodified mainnet program. Every input that
did not come from mainnet is logged.

- **Perps traders, bot builders and risk teams (Jupiter Perpetuals):**
  - Find any live position's exact liquidation price, as the program computes it.
  - Fill trades through Jupiter's real request-and-keeper flow.
  - Backtest strategies against the program instead of a model of it.
- **Prediction-market teams and market makers (World, world.xyz):**
  - Resolve any live market as its operator and push every payout.
  - Before the event ends, see whether the vault covers every winner.
  - See which wallets the program would refuse to pay.

```
$ futra perps recent -t 10
2 positions · last 10 pool transactions: 10 succeeded · slot 478808873

  MARKET           SIZE   COLLATERAL       ENTRY      ORACLE   LIQUIDATES AT   DISTANCE   ADDRESS
  SHORT BTC   $9,642.18       $68.08   46,914.76   46,784.44       47,121.39     +0.72%   GTBnNZ6wcPsaTgX6aohQjgwdy9hxUCZGKDnBTPYCkh6V
  SHORT SOL   $1,977.60       $29.26     59.2264     59.1303         59.9424     +1.37%   D15mqrxsYzK4kc4H9WtR3qdHXnCdxAcScTDk5ByYR3Ko

$ futra perps position GTBnNZ6wcPsaTgX6aohQjgwdy9hxUCZGKDnBTPYCkh6V
SHORT BTC  $9,642.18 notional · $68.08 collateral · 141.6x
entry 46,914.76 · oracle 46,789.64
the program liquidates at 47,120.91 (+0.71% from the oracle)
```

`perps recent` finds open positions in the pool's latest transactions, so it always has live ones to
show. The addresses above will close eventually; run it to get current ones.

Borrow fees keep moving that price while the position stays open. `perps position` also asks the
program how long fees alone take to liquidate it at today's prices, and `--after` prices
liquidation at a future time:

```
$ futra perps position DbXzNP465h8KPt3VzxHCBCzr8UKD68xnWwpUCC5X2u1L --after 7d
LONG BTC  $1,313.98 notional · $13.21 collateral · 99.5x
entry 46,914.47 · oracle 46,824.60
the program liquidates at 46,567.39 (-0.55% from the oracle)
at today’s prices, borrow fees make it liquidatable in 16.6 days
after 7 days of borrow fees, the program liquidates at 46,675.99 (-0.32% from today’s oracle)
```

```
$ futra world settle HcibqECNR5kGAJefwtQjdv2fPdPTq68HSxLqxiXyB4vz
if YES wins
  collateral  vault 16,930.64 CASH for 16,930.04 winning tokens → solvent
  payouts     226 wallets paid 13,064.48 of 16,930.04 CASH owed
  refused     59 wallets, 2,349.40 CASH: InsufficientLamportsForSettlementAta
  refused     7 wallets, 946.53 CASH: CouldNotInitPayoutReceiverSettlementAta
  refused     10 wallets, 569.63 CASH: InsufficientFundsForRent
```

Every refusal above is the production program's own error, and all 76 have one cause. The payout
goes to a CASH token account; when the receiver has none, the program closes the user's outcome
token account and must fund the new CASH account (175 bytes, 0.00153924 SOL rent) from the rent it
recovers. It refuses when it cannot:

| Program error | Wallets | Why |
| --- | --- | --- |
| `InsufficientLamportsForSettlementAta` | 59 | the outcome account holds 0.00151384 SOL, the rent minimum for its own 170 bytes: 0.0000254 SOL short |
| `CouldNotInitPayoutReceiverSettlementAta` | 7 | the outcome account's close authority is not the market, so the program cannot close it |
| `InsufficientFundsForRent` | 10 | the wallet holds 0 SOL and the rent left over is below what a wallet account must hold |

The rule predicts the program's verdict for all 302 winning wallets (an integration test checks
it). `--refused` names the wallets. `--create-cash-accounts` creates every missing CASH account
before the payouts, and then the program pays everyone:

```
$ futra world settle HcibqECNR5kGAJefwtQjdv2fPdPTq68HSxLqxiXyB4vz --outcome YES --create-cash-accounts
if YES wins
  collateral  vault 16,930.64 CASH for 16,930.04 winning tokens → solvent
  payouts     302 wallets paid 16,930.04 of 16,930.04 CASH owed
  accounts    created 144 missing CASH accounts first, 0.22165056 SOL rent
```

Only the 76 refused wallets need it: 0.11698224 SOL of rent to pay out 3,865.56 CASH.

```
$ futra world settle HcibqECNR5kGAJefwtQjdv2fPdPTq68HSxLqxiXyB4vz --outcome YES --refused
...
  WALLET                                         YES TOKENS   PROGRAM ERROR
  77UzJV9fJN6gTpB8mjKDSJh9zDQbM5TkCggKRB2hK6Rx   337.634938   InsufficientFundsForRent
  2K23fH8NL9g5EPZ15QtEYkRLJxs8tRPRcsaABkfoHukv   294.441042   InsufficientLamportsForSettlementAta
  319EqSgt7eVNg9c43orqUdn19XYt39Stz9BKsF5YFNa5   290.268657   InsufficientLamportsForSettlementAta
  ...
```

## Install

```bash
npm install futra          # library + CLI (Node 22 or later)
npx futra --help
```

Futra forks from `https://api.mainnet-beta.solana.com` by default.

- **Which RPC to use.** Some commands need an RPC that serves `getProgramAccounts`: World, and
  `perps positions`. Helius, for example, does. Set it with `FUTRA_RPC_URL`, or pass `--rpc`.
  `perps recent` works on the public endpoint, which may rate-limit it; it reports how many
  transactions it could not read.
- **`.env` support.** The CLI reads a `.env` file in the working directory (see `.env.example`).
- **Keys stay out of output.** RPC URLs are never printed with their API keys.

## CLI

```bash
futra perps markets                          # pool tokens and oracle prices
futra perps recent                           # open positions from the latest pool transactions
futra perps position <address>               # a live position and its liquidation price
futra perps position <address> --after 7d     # ... and after 7 days of borrow fees (up to 30d)
futra perps positions <wallet>               # all of a wallet's positions, with liquidation prices

futra world markets -n 10                    # live markets by outstanding YES tokens
futra world market <address>                 # state, group, holders
futra world settle <address>                 # resolve YES and NO in turn, push every payout
futra world settle <address> --refused       # also list each wallet the program refuses to pay
futra world settle <address> --create-cash-accounts  # create missing CASH accounts first, then settle

futra snapshot perps -o jlp.fsnap            # freeze live state, program bytes included
futra snapshot world <address> -o world.fsnap
futra --snapshot jlp.fsnap run examples/scenarios/squeeze-liquidation.json
futra --snapshot jlp.fsnap backtest examples/strategies/sma-crossover.mjs --bars 336
futra schema                                 # JSON Schema for scenario files
```

Global options:

| Option | What it does |
|---|---|
| `--json` | Prints machine-readable output on stdout, for bots, CI and agents. Progress goes to stderr. |
| `--snapshot <file>` | Runs offline from a saved fork. |
| `--rpc <url>` | Sets the mainnet RPC to fork from. |
| `--verbose` | Prints stack traces and program logs on errors. |

Exit codes: `0` success, `1` failure (including a failing scenario), `2` usage error.

## Library

```ts
import { Fork, JupiterPerps } from 'futra';

const fork = new Fork();                                  // FUTRA_RPC_URL or the public endpoint
const perps = await JupiterPerps.load(fork);              // program + pool + custodies + oracles
const alice = perps.createTrader('alice', { USDC: 1_000 });

const { position } = perps.openPosition(alice, { market: 'SOL', side: 'short', sizeUsd: 1_000, collateral: 100 });
const threshold = perps.liquidationPrice(position);       // asked of the program, not a formula
if (threshold === null) throw new Error('not liquidatable by price');

perps.setPrice('SOL', threshold * 1.0001);
perps.liquidate(position);                                // { ok: true, ... }: the keeper flow ran

await fork.save('after.fsnap');                           // reopen with Fork.open('after.fsnap'), offline
```

```ts
import { Fork, World } from 'futra';

const fork = new Fork();
const market = await World.load(fork, 'HcibqECNR5kGAJefwtQjdv2fPdPTq68HSxLqxiXyB4vz');
await market.fetchHolders();                              // every real holder, with their accounts

const ifYes = fork.sandbox(() => market.settle('YES'));   // settle, report, then undo everything
const ifNo = fork.sandbox(() => market.settle('NO'));
ifYes.solvent;                                            // vault covers every winning token
ifYes.refused;                                            // [{ reason, wallets, amount }]
ifYes.refusals;                                           // [{ user, reason, amount }], one per wallet

const fixed = fork.sandbox(() => market.settle('YES', { createCashAccounts: true }));
fixed.cashAccountsCreated;                                // missing CASH accounts created before payouts
fixed.cashAccountRent;                                    // SOL spent on their rent
```

### Design

- **Network only when loading.** `fetch`, `load` and `fetchHolders` talk to mainnet. Everything
  else is synchronous, local and deterministic. Loading skips accounts the fork already holds, so
  the same code runs offline on a restored snapshot.
- **Units.** The `Fork` uses base units (`bigint`). Protocol adapters use human units (`number`)
  and convert exactly, with no floating-point drift into balances.
- **What-ifs.** `fork.sandbox(fn)` runs `fn` and undoes everything it changed: accounts, clock and
  logs. `fork.atomic(fn)` undoes only if `fn` throws. Opening and closing positions are atomic: a
  rejected fill leaves no stray request behind.
- **Provenance.** Every account knows where its bytes came from: `mainnet`, `executed` or
  `synthetic`.
- **Audit log.** `fork.syntheticWrites()` is an append-only log of direct writes, by kind.
  `fork.impersonations()` lists every signer whose signature was skipped.
- **Errors.** Failed transactions are decoded per program, for example
  `{ name: 'InvalidKeeper', code: 6034, programId, instruction }`. `fork.send` throws
  `TransactionFailedError` unless you pass `allowFailure: true`.

| Area | Calls |
|---|---|
| Create and fetch | `new Fork({ rpcUrl })` · `Fork.open(path)` · `Fork.fromSnapshot(s)` · `fetch(addresses)` · `fetchProgram(id)` |
| Execute | `send(ixs, { signers, impersonate })` · `simulate(...)` |
| Time | `now()` · `advance(seconds)` · `setClock(...)` |
| State | `getAccount` · `setAccount` · `patchAccount` · `setTokenBalance` · `airdrop` |
| What-ifs | `sandbox(fn)` · `atomic(fn)` |
| Snapshots | `snapshot()` · `restore(s)` · `save(path)` · `stateHash()` |
| Audit | `provenanceOf(a)` · `syntheticWrites()` · `impersonations()` |
| `JupiterPerps` | `load` · `markets` · `price` · `setPrice` · `advance` · `createTrader` · `openPosition` · `closePosition` · `liquidate` · `isLiquidatable` · `liquidationPrice` · `secondsToLiquidation` · `position` · `fetchPosition` · `fetchPositions` · `fetchRecentPositions` |
| `World` | `load` · `listMarkets` · `state` · `holders` · `fetchHolders` · `createSyntheticHolder` · `resolve` · `redeem` · `settle` |

## Scenarios

Scenarios are JSON: you can write them by hand, generate them with an agent, review them in a pull
request and run them in CI. Each file is validated against a published JSON Schema, so editors
autocomplete steps and typos fail with a path such as `steps.3.side`.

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

Steps available to every protocol: `advance` (`"by": "30d"`), `snapshot`, `restore`.

| Protocol | Steps |
|---|---|
| `jupiter-perps` | `open`, `close`, `price` (`set`, `change: "+5%"` or `toLiquidation`), `liquidate`, `liquidationPrice`, `expect`, `expectBalance` |
| `world` | `holder`, `resolve`, `redeem`, `settle`, `expectCash`, `expectSolvent` |

The report includes:

- every step's result, with program errors by name;
- recorded values and the final state;
- a summary of synthetic inputs by kind, and the impersonated signers;
- a **state hash**. Two runs of the same scenario from the same snapshot produce the same hash.

## Backtesting

```js
// examples/strategies/sma-crossover.mjs
export default function strategy(ctx) {
  // ctx: { bar, index, price, position, open({ side, sizeUsd, collateral }), close(), trader, perps }
}
```

For each bar, the backtest:

1. publishes the bar's price;
2. advances time, so borrow fees accrue inside the program;
3. checks liquidation at the bar's adverse extreme (its low for a long, its high for a short);
4. calls your strategy.

The program executes every open, close and liquidation. Bars come from three sources:

- a CSV file;
- Binance klines, a labelled CEX proxy for the oracle;
- a seeded random walk, the default.

The result separates realised PnL, which comes from the actual token flows, from estimated
mark-to-market equity.

This is **price-path replay on current pool state**, not historical replay. See the limitations.

## What is real and what is synthetic

| Real: mainnet state or program execution | Synthetic: always logged |
|---|---|
| Jupiter Perps program (10.5 MB production ELF), pool, custodies, vaults, mints | Oracle prices: direct writes to Doves `AgPriceFeed` price and timestamp |
| Every position, fee, borrow-interest and liquidation transition | Trader balances and SOL for rent; mint supply moves with them |
| World `prediCt` program (1 MB) with live markets, groups, vaults and holders | Keeper and operator signatures (impersonated, verification off) |
| Every World resolution, burn and payout | Synthetic World holders: balance, both supplies and vault collateral |
| SPL Token, Token-2022 and Associated Token Account behaviour | The outcome you choose to resolve |

Signature verification is off for the whole VM, but programs still enforce their `is_signer`,
owner and authority checks. For example, impersonating someone other than the token owner still
fails. The tests cover this.

## Known limitations

- **Two protocols:** Jupiter Perps (JLP pool) and World. Drift's production program no longer runs
  the protocol (see [research](docs/RESEARCH.md)).
- **World: settlement only.**
  - Buying goes through DFlow and World's market maker (JanusFI), which are not forked.
    Scenarios start from real holders or synthetic ones.
  - Split outcomes are not settled.
  - World publishes no IDL; its layout is reverse-engineered.
- **Closed-source programs.** Futra learns their behaviour from the IDL, mainnet transactions and
  the programs' own responses. `closePositionRequest3` was reconstructed from mainnet transactions.
- **Keepers can rotate.** Fills impersonate keepers seen on mainnet in December 2026. If Jupiter
  rotates them, fills fail with a clear `InvalidKeeper` message. Set `FUTRA_JUPITER_KEEPER` to a
  current keeper.
- **No historical state.** Standard RPC cannot serve accounts at past slots, and Jupiter's oracle
  history has no public API.
- **Frozen market.** Only your actions change the fork: no other traders, LPs or AUM refreshes.
  Fills land one second after the request, at the oracle price.
- **Borrow fees over 30 days.** Nobody else trades on the fork, so the program accrues borrow
  interest over a clock jump in one step. For USDC-collateral shorts its arithmetic overflows
  (`MathOverflow`) beyond about 33 days, so fee projections stop at 30 days.
- **On-demand liquidation.** Liquidation is checked when you ask, or once per bar in backtests,
  not continuously.
- **Market orders only.** Limit orders, TP/SL and the `instant*` instructions are not wrapped.

## Development

```bash
npm install
npm run check     # lint (Biome), typecheck, all tests
npm run build
npm run futra -- --help
```

How the tests run:

- **Unit tests** are offline.
- **Integration tests** run against the original mainnet programs. Their first run forks mainnet
  into `.futra/`, which is gitignored because it holds program binaries this repository does not
  redistribute. Later runs are offline.
- **World tests** need `FUTRA_RPC_URL` with `getProgramAccounts` for that first run.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the design and [docs/RESEARCH.md](docs/RESEARCH.md)
for the evidence behind it.

## License

Apache-2.0. The Jupiter Perps IDL comes from the community repository
`julianfssen/jupiter-perps-anchor-idl-parsing`, which has no license file. This project added
one instruction to it. See [NOTICE](NOTICE).

Futra is not affiliated with Jupiter or World.
