# MarketForge

**Know what a live Solana market will do to your money before it happens.**

If you run a trading bot, a liquidation keeper, a vault, or a prediction market, the question
that matters is *what will the protocol actually do when the market moves?* Where does this
position get liquidated? Does my bot's order fill? If this event resolves YES right now, does
every winner get paid?

Today you answer that with formulas that drift from the program, mocks that skip the hard parts,
or real money on mainnet. MarketForge answers it with the **real program**. It copies the
production program and live market state from mainnet into your machine, plays the off-chain
actors that a plain fork is missing (keepers, liquidators, oracle feeds, market operators), and
lets you move prices, advance time, liquidate, resolve, pay out and rewind, in milliseconds and
offline after the first fork. Every number comes from executing the unmodified mainnet program,
and every input that is *not* real is logged.

Who it is for:

- **Perps traders and bot builders (Jupiter Perpetuals):** fill trades through Jupiter's real
  keeper flow, find any live position's exact liquidation price, and test strategies against the
  program instead of a model.
- **Prediction-market teams and their market makers (World, world.xyz):** resolve any live market
  as its operator, push every payout, and see before the event ends whether the vault covers all
  winners and which wallets the program would refuse to pay (on the largest live market: 76
  winning wallets, 3,865 CASH).

```ts
import { Fork, JupiterPerps } from 'marketforge';

const jup = await JupiterPerps.fork(await Fork.create());          // live mainnet, ~0.4 s
const alice = jup.createTrader('alice', { USDC: 1_000 });
const { position } = await jup.openPosition(alice, { market: 'SOL', side: 'short', sizeUsd: 1_000, collateral: 100 });

await jup.findLiquidationPrice(position);   // 65.2049: asked the program, not a formula
jup.setPrice('SOL', 65.27);
(await jup.liquidate(position)).ok;         // true: liquidated by the original program
```

```ts
import { PublicKey } from '@solana/web3.js';
import { Fork, World, settleMarket } from 'marketforge';

const world = await World.fork(await Fork.create(), new PublicKey('Hcibq…'));   // live World market
const report = await settleMarket(world, 'YES');   // operator resolves, then pushes every payout
report.solvent;            // true: the vault covers every winning token
report.failuresByReason;   // { InsufficientLamportsForSettlementAta: { wallets: 59, amount: 2349.4 }, … }
```

## Why this exists

General-purpose tooling already brings Solana *state* locally: Surfpool forks mainnet lazily
and even ships market-state templates, and LiteSVM runs programs in-process. What a fork of a
real perps venue still cannot do on its own is **behave like the venue**:

- **Nothing fills your orders.** Jupiter Perps executes every trade in two steps: the trader posts
  a request, then an *allowlisted keeper* fills it. On a plain fork no keeper ever comes, and if you
  try to be one the program answers `InvalidKeeper`. The allowlist lives in the program code, so no
  account edit fixes it. Liquidations are keeper-only too.
- **Prices cannot move legitimately.** The program reads Jupiter's Doves oracle, which keepers
  refresh with Pyth Lazer-signed messages inside the same transaction as each fill. Nobody can sign
  those locally.
- **Formulas drift from programs.** "Where does this position get liquidated?" is usually
  answered with a re-implemented formula. The program is the only source of truth.

MarketForge fills exactly these gaps: it impersonates real keepers (signature checks off, every
program authority check still on), writes oracle prices as **explicitly logged synthetic inputs**,
and answers questions by **executing the program** (for example, bisecting over simulated
liquidations).

See [docs/RESEARCH.md](docs/RESEARCH.md) for the evidence: the tooling survey, the gap, a
comparison of protocols (the suggested Drift is no longer executable on mainnet), and the
feasibility experiment.

## Quick start

```bash
git clone <this repo> && cd marketforge && npm install
npx tsx examples/demo.ts                 # the 60-second tour against live mainnet
```

```
▸ Forked Jupiter Perps at mainnet slot 478737562 in 354ms
  original program loaded (10.5 MB), 32 accounts
▸ Alice opens a $1,000 SOL short with $100 USDC (10x)
  request signed by Alice, filled by impersonated keeper H3dDE6K6… (168467 CU)
▸ The program says it will liquidate at SOL = 65.2049 (+9.66%)
  SOL 63.2488   → refused (InvalidPositionState)
  SOL 65.1397   → refused (InvalidPositionState)
  SOL 65.2702   → LIQUIDATED by the original program
▸ Rewind to the checkpoint and replay
  position open again: true, SOL back at 59.46
```

Use a private RPC for heavier use: `export MARKETFORGE_RPC_URL=https://…`.

## CLI

```bash
npx tsx src/cli.ts fork -o jlp.mfsnap                    # freeze live state (program included) for offline, reproducible runs
npx tsx src/cli.ts --snapshot jlp.mfsnap markets
npx tsx src/cli.ts liq-price <live position address>     # exact liquidation price of a real user's position
npx tsx src/cli.ts --snapshot jlp.mfsnap run examples/squeeze-liquidation.json
npx tsx src/cli.ts --snapshot jlp.mfsnap backtest examples/sma-crossover.mjs --binance 1h --bars 168
```

After `npm run build` the same commands are available as `marketforge …` (bin `dist/cli.js`).
Add `--json` to any command for machine-readable output (bots, CI, agents).

```
$ marketforge liq-price 6fcYFEPgzK8X8dfS1itrXoCCmFM51jPaBnz1s1pAkiTH
LONG BTC  size $3488.36  collateral $48.29  entry 47525.452267
oracle 47434.6590  ->  program liquidates at 46994.5914 (-0.93%)
```

### World prediction markets

```bash
npx tsx src/cli.ts world markets -n 10                   # live markets ranked by outstanding YES (needs getProgramAccounts, e.g. Helius)
npx tsx src/cli.ts world market <market>                 # state, group, holders
npx tsx src/cli.ts world settle <market>                 # resolve YES and NO in turn, push every payout, report solvency and refusals
```

```
$ marketforge world settle HcibqECNR5kGAJefwtQjdv2fPdPTq68HSxLqxiXyB4vz
  if YES wins:
    collateral  vault 16930.64 CASH vs 16930.04 winning tokens -> SOLVENT
    payouts     226 wallets paid 13064.48 of 16930.04 CASH owed; vault after 3866.16
    refused     10 wallets, 569.63 CASH: InsufficientFundsForRent
    refused     59 wallets, 2349.40 CASH: InsufficientLamportsForSettlementAta
    refused     7 wallets, 946.53 CASH: CouldNotInitPayoutReceiverSettlementAta
  if NO wins:
    collateral  vault 16930.64 CASH vs 16930.64 winning tokens -> SOLVENT
    held by programs (e.g. market maker; World does not push these): 16930.64
  impersonated: operator DDucv2DeUsTsg1rfAcWAnUSUVpqfdHEzxX66ARB2JYVg (227 tx)
```

Every refusal above is the production program's own error: a push payout must create the
winner's CASH token account, and the program refuses when the wallet cannot cover that rent.
On mainnet World may pre-fund or pre-create those accounts outside this instruction; MarketForge
shows exactly which wallets depend on that.

The `.env` file is loaded automatically: `MARKETFORGE_RPC_URL=https://…` (gitignored).

## Scenarios

Declarative JSON that is easy to write by hand, generate with an agent, or commit next to a bot:

```json
{
  "name": "SOL squeeze liquidates a 10x short at the program's own threshold",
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

Steps: `open`, `close`, `price` (`set`, `change: "+5%"`, or `toLiquidation`), `advance`
(`"30d"`), `liquidate` (`expect: success | refused`), `liquidationPrice`, `expect` (position open or
closed, token balance bounds), `snapshot`, `restore`. The report lists every step's result,
program errors by name, compute units, final positions, a **state hash** (equal hashes mean
identical state), and **every synthetic input**.

## Backtesting

```js
// examples/sma-crossover.mjs
export default async function strategy(ctx) {
  // ctx: { bar, index, price, position, open({ side, sizeUsd, collateral }), close(), jup, trader }
}
```

Each bar sets the oracle and advances time (so the program accrues borrow fees), checks
liquidation at the bar's adverse extreme, then calls your strategy. Every open, close and
liquidation is executed by the program. Results separate exact realised PnL (from actual token
flows) from estimated mark-to-market equity.

**This is price-path replay on current pool state, not historical replay.** The pool's
utilisation, other markets and open interest stay as they were at the fork. See the limitations.

## API

| | |
|---|---|
| `Fork.create({ rpcUrl })`, `Fork.fromSnapshot(path)` | new fork from mainnet or a snapshot |
| `fork.load(keys)`, `fork.loadProgram(id)` | consistent-slot account fetch; production ELF from ProgramData |
| `fork.send(ixs, { signers, impersonate })`, `fork.simulate(...)` | execute; failures carry decoded program errors (`error.name`) |
| `fork.advance(seconds)`, `fork.setClock(...)` | time control |
| `fork.setTokenBalance`, `fork.airdrop`, `fork.setAccount`, `fork.patchAccount` | cheats, each one logged |
| `fork.snapshot()`, `fork.restore(s)`, `fork.save(path)`, `fork.stateHash()` | reproducibility |
| `fork.provenance`, `fork.syntheticInputs()` | what is real, what was executed, what was written |
| `JupiterPerps.fork(fork)`, `JupiterPerps.attach(fork)` | discover the JLP pool (or attach to a snapshot) |
| `jup.markets`, `jup.price(sym)`, `jup.setPrice(sym, px)`, `jup.advance(s)` | market conditions |
| `jup.createTrader(name, balances)`, `jup.balance(trader, sym)` | deterministic local traders |
| `jup.openPosition`, `jup.closePosition`, `jup.liquidate`, `jup.isLiquidatable` | real protocol flows |
| `jup.findLiquidationPrice(position)` | program-derived liquidation threshold |
| `jup.loadPosition(address)`, `jup.getPosition(address)` | bring in and inspect live positions |
| `runScenario(scenario, jup)`, `runBacktest({ jup, market, bars, strategy })` | higher-level runners |
| `World.fork(fork, market)`, `World.attach(fork, market, group)` | fork a World market; group membership is detected by asking the program |
| `world.state()`, `world.holders(side)`, `world.loadUsers(users)`, `world.position(user)` | market and holder state |
| `world.resolve('YES' \| 'NO' \| bps)`, `world.redeem(user)` | operator resolution and pushed payout (impersonated operator) |
| `world.createSyntheticHolder(name, side, amount)` | a local position with matching collateral, logged as synthetic |
| `settleMarket(world, outcome, holders?)` | resolve and pay everyone; solvency, refusals by program error |
| `fork.impersonations()` | which signers were impersonated, and how often |

## What is real and what is synthetic

| Real (mainnet state or program execution) | Synthetic (always logged) |
|---|---|
| Jupiter Perps program bytes (10.5 MB production ELF) | Oracle prices: direct writes to Doves `AgPriceFeed` price and timestamp |
| Pool, custodies, vaults, mints at the fork slot | Trader token balances and SOL airdrops |
| Every position, fee, borrow-interest and liquidation transition | Keeper signatures: impersonated, signature verification disabled |
| SPL Token and ATA program behaviour | |
| World `prediCt` program bytes (1 MB) and live markets, groups, vaults, holders | World: the operator's signature (impersonated) and the outcome you choose |
| Every World resolution, burn and payout | Synthetic World holders (`createSyntheticHolder`): balances, supply and vault, all logged |

Signature verification is off for the whole VM. Programs still enforce `is_signer`, owner and
authority checks: impersonating someone who is not the token owner still fails (covered by tests).

## Known limitations

- **Two protocols.** Jupiter Perps (JLP pool) and World. Drift's production program is no longer
  executable (see research).
- **World: settlement side only.** Buying positions goes through DFlow and JanusFI (World's market
  maker), which are not forked yet; scenarios start from real holders or synthetic ones. Split
  outcomes (between 0 and 10000 bps) are not settled yet. World publishes no IDL: layouts and
  instructions are reverse-engineered (docs/RESEARCH.md §6). Listing markets and holders needs an
  RPC that allows `getProgramAccounts`.
- **Closed-source target.** Behaviour is learned from the IDL, mainnet transactions and program
  responses. `closePositionRequest3` was reverse-engineered from mainnet transactions (account names
  inferred).
- **Keepers can rotate.** Fills use keepers observed on mainnet in December 2026. If Jupiter
  rotates them you get a clear `InvalidKeeper` message; set `MARKETFORGE_JUP_KEEPER`.
- **No historical state.** Standard RPC cannot serve accounts at past slots; backtests replay
  prices over the forked state. Historical oracle data is not publicly available today; the
  Binance source is a labelled CEX proxy.
- **Frozen world.** Only your actions change the fork: no other traders, LPs or AUM refreshes.
- **Instant execution.** Fills happen one simulated second after the request at the current
  oracle price. Mainnet keeper latency and price drift are not modelled.
- **Liquidations are checked when you ask** (or once per bar in backtests), not continuously.
- **Market orders only.** Limit orders, TP/SL and the `instant*` instructions are not wrapped yet.

## Development

```bash
npm test          # 29 tests; first run forks mainnet once into .marketforge/ (gitignored), then offline
npm run typecheck
npm run build
```

Snapshots contain Jupiter's and World's program binaries. They are gitignored and not
redistributed by this repository; create them locally with `marketforge fork`. World tests need
`MARKETFORGE_RPC_URL` pointing at an RPC that allows `getProgramAccounts` on their first run.

## License

Apache-2.0. The Jupiter Perps IDL in `src/protocols/jupiter-perps/idl.json` comes from the community
repository `julianfssen/jupiter-perps-anchor-idl-parsing` (which carries no license file), with one
instruction added by this project. See `NOTICE`.
