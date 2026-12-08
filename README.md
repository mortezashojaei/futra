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
$ futra perps recent -t 100
13 positions · last 100 pool transactions: 74 succeeded · slot 478837643

  MARKET            SIZE   COLLATERAL       ENTRY      ORACLE   LIQUIDATES AT   DISTANCE   FEES LIQUIDATE IN   ADDRESS
  LONG BTC    $61,796.07    $1,265.28   46,644.44   46,777.91       45,812.88     -2.06%           > 30 days   5NgaCB2z29Ex9XhcnQGvWaBTUboDVDQ7ZyzrDG42g9XB
  LONG BTC    $28,710.24      $129.52   46,790.36   46,777.91       46,703.67     -0.16%            4.7 days   Gbv4HxDjCiEBVpEQmtmtrjjjkjsUPvVhAHMhdZyJJNK8
  SHORT SOL   $20,347.32      $285.73     59.3818     59.3740         60.0589     +1.15%           > 30 days   HXHqrYVR8bi6gUUS3h8WJD258xppHzGaKxZxpSi671nf
  SHORT BTC   $15,107.75      $780.73   46,980.08   46,777.91       49,281.83     +5.35%           > 30 days   AVsr35wxmAvmBNrPawa4wHdTMWH1ByzTZFa7RwW7z4tF
  SHORT SOL   $14,431.76      $227.03     59.3650     59.3740         60.1386     +1.29%           > 30 days   Dh9UaJwZfYNx8cZyeuwaftYiNwf29XL3bTTprnpuwxMm
  LONG SOL    $12,447.81      $316.98     59.2826     59.3740         57.9317     -2.43%           > 30 days   EZp4MbN7FDbhVuRGAmuwcGBr1SD9MKfwLDmPujnALrtR
  LONG SOL     $4,494.80       $41.86     59.3655     59.3740         58.9717     -0.68%             20 days   B85rM868U5GtQGmE2kAmVBB9XdCgxUVDQvdVAZ6uYD8a
  SHORT BTC    $2,388.95       $33.36   46,666.57   46,777.91       47,194.75     +0.89%           > 30 days   GxWzwUxP5UEu2de7ogC9NVNeg5Z862rXFmQk4B85VVP9
  LONG BTC     $1,485.76      $148.58   46,647.35   46,777.91       42,106.97     -9.99%           > 30 days   4kk34wwWqHAEc9vsWxfE7MqTBwZPmjCPRMfRGHZmFNc8
  LONG BTC       $529.41       $10.60   46,786.09   46,777.91       45,972.77     -1.72%           > 30 days   EJg17HyujmeUYRYwTfqbAxjjfzmrhG7wos6Et9csptkj
  LONG BTC       $381.66       $17.93   46,891.91   46,777.91       44,813.60     -4.20%           > 30 days   9EizKM3GPZSWmjaUCwM8n9gWs2tbZaS9ecRnDzzihXBK
  LONG SOL       $245.33        $9.82     59.3714     59.3740         57.1525     -3.74%           > 30 days   CPVE5w63ZxD81wiZ31h1t6BhHa3CC64QHuqyDHZn2dv1
  LONG SOL        $62.70       $31.28     59.1902     59.3740         29.8174    -49.78%           > 30 days   8ZdGUUCw1GsQZcuosQW4AibpM2WiJb9QEs3QfMiuhUN1

$ futra perps position Gbv4HxDjCiEBVpEQmtmtrjjjkjsUPvVhAHMhdZyJJNK8
LONG BTC  $28,710.24 notional · $129.52 collateral · 221.7x
entry 46,790.36 · oracle 46,825.31
the program liquidates at 46,705.27 (-0.26% from the oracle)
at today’s prices, borrow fees make it liquidatable in 7.8 days
```

`perps recent` finds open positions in the pool's latest transactions, so it always has live ones to
show. The addresses above will close eventually; run it to get current ones. Rows are largest
first; `--sort distance` puts the positions closest to liquidation (either side) first, and
`--sort fees` the ones borrow fees will liquidate soonest.

Borrow fees keep moving the liquidation price while a position stays open. `FEES LIQUIDATE IN` is
how long fees alone take to make the program accept liquidation if prices stay where they are. It
depends on the price: for the 221.7x BTC long it reads 4.7, 7.8 and 5.4 days in the three runs shown
here, because BTC moved between them. `--after` gives the program's liquidation price after that
much fee accrual:

```
$ futra perps position Gbv4HxDjCiEBVpEQmtmtrjjjkjsUPvVhAHMhdZyJJNK8 --after 3d
LONG BTC  $28,710.24 notional · $129.52 collateral · 221.7x
entry 46,790.36 · oracle 46,789.47
the program liquidates at 46,703.79 (-0.18% from the oracle)
at today’s prices, borrow fees make it liquidatable in 5.4 days
after 3 days of borrow fees, the program liquidates at 46,749.49 (-0.09% from today’s oracle)
```

The last line of `perps position` comes from closing the whole position inside a sandbox, with the
owner's signature impersonated and a keeper filling the request at the oracle price: what the
program would pay the owner now, after its fees. The fork is unchanged afterwards. The same
position later, after its owner added to it (`closeNow` in `--json`):

```
$ futra perps position Gbv4HxDjCiEBVpEQmtmtrjjjkjsUPvVhAHMhdZyJJNK8
LONG BTC  $101,271.22 notional · $485.25 collateral · 208.7x
entry 47,184.75 · oracle 47,816.84
the program liquidates at 47,087.22 (-1.53% from the oracle)
at today’s prices, borrow fees do not make it liquidatable within 30 days
closing it now pays 0.036946 BTC ($1,766.64, +$1,281.38 against the collateral) after the program’s fees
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
it). `--refused` names the wallets. `--create-cash-accounts` creates the missing CASH account of
each refused wallet and sends its payout again, and then the program pays everyone:

```
$ futra world settle HcibqECNR5kGAJefwtQjdv2fPdPTq68HSxLqxiXyB4vz --outcome YES --create-cash-accounts
if YES wins
  collateral  vault 16,930.64 CASH for 16,930.04 winning tokens → solvent
  payouts     302 wallets paid 16,930.04 of 16,930.04 CASH owed
  accounts    created 76 missing CASH accounts for refused winners, 0.11698224 SOL rent
```

That is 0.11698224 SOL of rent to pay out the 3,865.55 CASH the program refused.

```
$ futra world settle HcibqECNR5kGAJefwtQjdv2fPdPTq68HSxLqxiXyB4vz --outcome YES --refused
...
  WALLET                                         YES TOKENS   PROGRAM ERROR
  77UzJV9fJN6gTpB8mjKDSJh9zDQbM5TkCggKRB2hK6Rx   337.634938   InsufficientFundsForRent
  2K23fH8NL9g5EPZ15QtEYkRLJxs8tRPRcsaABkfoHukv   294.441042   InsufficientLamportsForSettlementAta
  319EqSgt7eVNg9c43orqUdn19XYt39Stz9BKsF5YFNa5   290.268657   InsufficientLamportsForSettlementAta
  ...
```

`world markets --settle` runs the same check on every listed market, YES and NO each from the
live state, about 4 seconds per market:

```
$ futra world markets -n 10 --settle
  MARKET                                         YES SUPPLY   IF YES WINS                        IF NO WINS
  HcibqECNR5kGAJefwtQjdv2fPdPTq68HSxLqxiXyB4vz    16,930.04   76 wallets refused 3,865.55 CASH   no wallet winners
  DUrcsasbw3PqDhTSf7oLjDJYiMdn1p3LyMeWKCY9fQKF    12,399.58   30 wallets refused 1,827.14 CASH   no wallet winners
  FiBLuQ1rDZ85t9TCUne1Tv12qQonTrLRAx71uPq1UGQU    11,110.59   6 wallets refused 190.96 CASH      no wallet winners
  4QcPgq6bjN5kQcvDNSzpdPUepG8ZCyGZ6vM1W5NbmYFx    10,754.10   8 wallets refused 582.55 CASH      no wallet winners
  BhiSbf98jTCRbswe3aYfacUEapdfsVeMhNTajjMtqQfc    10,500.46   13 wallets refused 240.30 CASH     1 wallet refused 0.30 CASH
  2GFfEN4ejf26RPJSGKSqbMarpKuis2YmvPkbHdYxKSQM    10,421.40   all 15 wallets paid                no wallet winners
  FAGbCPhaif2mRSsMkKKS7cSR9aDoSki1kR4iiSBmostM     8,824.00   3 wallets refused 145.22 CASH      all 2 wallets paid
  56C2ECq9bfq6wJz78zvJEn3LLaRkYfafubbZYrhnp6n6     6,543.34   7 wallets refused 905.71 CASH      no wallet winners
  AD5gocY83tyHAJuDW19yHuYLYXF6w1T6aDuWrnqPybzL     6,001.55   8 wallets refused 404.49 CASH      no wallet winners
  475kwp2bAsbwg3RrmSJUJVuHxsbvmb43umfkzWAxtZXh     5,878.46   7 wallets refused 85.46 CASH       no wallet winners

if YES wins: the program refuses winners in 9 of 10 markets, 158 wallets and 8,247.40 CASH in all
if NO wins: the program refuses winners in 1 of 10 markets, 1 wallet and 0.30 CASH in all
slot 478880559
each market resolved and paid out on the local fork only; `world settle <market> --refused` names the wallets
```

`no wallet winners` means every winning token is held by a program account, such as World's
market maker, which the operator does not push payouts to.

With `--create-cash-accounts`, each refused winner's missing CASH account is created and the
payout sent again, and the program then pays every winner in all 10:

```
$ futra world markets -n 10 --settle --create-cash-accounts
  MARKET                                         YES SUPPLY   IF YES WINS                                  IF NO WINS
  HcibqECNR5kGAJefwtQjdv2fPdPTq68HSxLqxiXyB4vz    16,930.04   all 302 wallets paid · 76 accounts created   no wallet winners
  DUrcsasbw3PqDhTSf7oLjDJYiMdn1p3LyMeWKCY9fQKF    12,399.58   all 155 wallets paid · 30 accounts created   no wallet winners
  FiBLuQ1rDZ85t9TCUne1Tv12qQonTrLRAx71uPq1UGQU    11,110.59   all 45 wallets paid · 6 accounts created     no wallet winners
  4QcPgq6bjN5kQcvDNSzpdPUepG8ZCyGZ6vM1W5NbmYFx    10,754.10   all 48 wallets paid · 8 accounts created     no wallet winners
  BhiSbf98jTCRbswe3aYfacUEapdfsVeMhNTajjMtqQfc    10,500.46   all 120 wallets paid · 13 accounts created   all 2 wallets paid · 1 account created
  2GFfEN4ejf26RPJSGKSqbMarpKuis2YmvPkbHdYxKSQM    10,421.40   all 15 wallets paid                          no wallet winners
  FAGbCPhaif2mRSsMkKKS7cSR9aDoSki1kR4iiSBmostM     8,824.00   all 22 wallets paid · 3 accounts created     all 2 wallets paid
  56C2ECq9bfq6wJz78zvJEn3LLaRkYfafubbZYrhnp6n6     6,543.34   all 69 wallets paid · 7 accounts created     no wallet winners
  AD5gocY83tyHAJuDW19yHuYLYXF6w1T6aDuWrnqPybzL     6,001.55   all 65 wallets paid · 8 accounts created     no wallet winners
  475kwp2bAsbwg3RrmSJUJVuHxsbvmb43umfkzWAxtZXh     5,878.46   all 57 wallets paid · 7 accounts created     no wallet winners

if YES wins: the program refuses winners in 0 of 10 markets, after creating 158 missing CASH accounts (0.24319992 SOL rent)
if NO wins: the program refuses winners in 0 of 10 markets, after creating 1 missing CASH account (0.00153924 SOL rent)
slot 478896402
each market resolved and paid out on the local fork only; `world settle <market> --refused` names the wallets
```

An account is created only for a winner the program refused, and the payout is then sent again,
so the accounts and rent are what the fix costs: one account per refused wallet.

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
futra perps recent                           # open positions from the latest pool transactions, with liquidation prices
futra perps position <address>               # a live position and its liquidation price
futra perps position <address> --after 7d     # ... and after 7 days of borrow fees (up to 30d)
futra perps positions <wallet>               # all of a wallet's positions, with liquidation prices
futra perps recent -t 100 --sort distance    # closest to liquidation first (also: --sort fees, size)

futra world markets -n 10                    # live markets by outstanding YES tokens
futra world markets -n 10 --settle           # ... each settled YES and NO: wallets the program refuses to pay
futra world markets -n 10 --settle --create-cash-accounts  # ... paying refused winners after creating their CASH accounts
futra world market <address>                 # state, group, holders
futra world settle <address>                 # resolve YES and NO in turn, push every payout
futra world settle <address> --refused       # also list each wallet the program refuses to pay
futra world settle <address> --create-cash-accounts  # create refused winners' CASH accounts and pay again

futra snapshot perps -o jlp.fsnap            # freeze live state, program bytes included
futra snapshot world <address> -o world.fsnap
futra --snapshot jlp.fsnap run examples/scenarios/squeeze-liquidation.json
futra run --inline '<scenario JSON>'           # the scenario as a string instead of a file
futra --snapshot jlp.fsnap backtest examples/strategies/sma-crossover.mjs --bars 336
futra schema                                 # JSON Schema for scenario files
futra mcp                                    # the commands above as MCP tools on stdio, for agents
```

Global options:

| Option | What it does |
|---|---|
| `--json` | Prints machine-readable output on stdout, for bots, CI and agents. Progress goes to stderr. |
| `--snapshot <file>` | Runs offline from a saved fork. |
| `--rpc <url>` | Sets the mainnet RPC to fork from. |
| `--verbose` | Prints stack traces and program logs on errors. |

Exit codes: `0` success, `1` failure (including a failing scenario), `2` usage error.

### Agents (MCP)

`futra mcp` serves the commands above as Model Context Protocol tools on stdio, so an agent can ask
the programs directly. Each tool runs the CLI command with `--json` and returns its output; a
non-zero exit becomes a tool error with the command's message. Global options (`--rpc`,
`--snapshot`) apply to every call.

```bash
claude mcp add futra -- npx futra mcp                       # Claude Code
claude mcp add futra -- npx futra --snapshot jlp.fsnap mcp  # offline, from a saved fork
```

Other clients take the same command: `{ "command": "npx", "args": ["futra", "mcp"] }`, with
`FUTRA_RPC_URL` in `env` for the tools that need `getProgramAccounts`.

| Tool | Command |
|---|---|
| `perps_markets` | `perps markets` |
| `perps_recent` | `perps recent` (`transactions`, `sort`, `all`) |
| `perps_position` | `perps position` (`address`, `after`) |
| `perps_positions` | `perps positions` (`owner`, `sort`, `all`) |
| `world_markets` | `world markets` (`limit`, `settle`, `createCashAccounts`) |
| `world_settle` | `world settle` (`market`, `outcome`, `refused`, `createCashAccounts`) |
| `run_scenario` | `run` (`scenario` object, or `path` to a file) |
| `scenario_schema` | `schema` |

A `perps_position` call with `{ "address": "4iEcCF3vxEfRTE1WhH2dUwt7mLBUPeDYCJbtS8eUqvWT", "after": "3d" }`
returned, for a 250x BTC long:

```json
{
  "slot": 478863360,
  "market": "BTC",
  "side": "long",
  "sizeUsd": 124420.72225,
  "collateralUsd": 497.674847,
  "oraclePrice": 47151.22410054,
  "liquidationPrice": 47119.5673949061,
  "liquidatableByFeesIn": 169593,
  "after": { "seconds": 259200, "liquidationPrice": 47151.22410054, "distance": 0 }
}
```

Fees make it liquidatable in 169,593 seconds (2 days), so after 3 days the program liquidates it at
today's oracle price. The response above omits some fields (`address`, `owner`, `open`,
`entryPrice`, `distance`).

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
fixed.cashAccountsCreated;                                // CASH accounts created for refused winners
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
mark-to-market equity. It also compares the final wallet with holding the starting balances, which
removes the price move of the capital the strategy left idle. The drawdown is measured the same way:
the largest fall of (estimated equity minus holding) from its peak, so a strategy that never trades
has none. The synthetic path starts at the
snapshot's oracle price, so the figures below are for the snapshot they came from:

```
$ futra --snapshot jlp.fsnap backtest examples/strategies/sma-crossover.mjs --bars 336
SOL · 336 bars · 46 trades · 0 liquidations
...
realised PnL -$47.23 · max drawdown vs holding (estimate) -$141.57
wallet $20,000.00 → $20,992.10; holding the starting balances: $21,069.13
strategy vs holding -$77.02
```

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
