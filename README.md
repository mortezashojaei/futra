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
on your machine. It then plays the off-chain actors a plain fork is missing: keepers, oracle feeds,
market operators and market makers' quoters.

With that you can move prices, advance time, trade, liquidate, resolve, pay out and rewind. Each
action takes milliseconds, and after the first fork everything runs offline.

Every number Futra reports comes from executing the unmodified mainnet program. Every input that
did not come from mainnet is logged.

- **Perps traders, bot builders and risk teams (Jupiter Perpetuals):**
  - Find any live position's exact liquidation price, as the program computes it.
  - Fill trades through Jupiter's real request-and-keeper flow.
  - Backtest strategies against the program instead of a model of it.
  - Simulate the market: crowds of traders with simple rules, a price path, and a keeper that
    liquidates whatever the program accepts, over real mainnet positions too. See what it does to
    the traders and to the pool.
- **Prediction-market teams and market makers (World, world.xyz):**
  - Resolve any live market as its operator and push every payout.
  - Before the event ends, see whether the vault covers every winner.
  - See which wallets the program would refuse to pay.
  - Simulate trading before the event: crowds buy and sell through World's real market maker as
    belief moves, and the report shows what the maker fills or refuses, and what it stands to lose
    under each outcome.

```
$ futra perps recent -t 40
10 positions · last 40 pool transactions: 37 succeeded, 3 not served by the RPC · slot 478998006

  MARKET            SIZE   COLLATERAL       ENTRY      ORACLE   LIQUIDATES AT   DISTANCE   FEES LIQUIDATE IN   PNL IF CLOSED   ADDRESS
  LONG SOL    $45,000.00      $511.78     59.2284     59.9665         58.7111     -2.09%           > 30 days        +$529.27   BjFJGrgGtGrqX1DRb9edSNE6dYgtQskgJYynbPhEcszS
  SHORT SOL   $12,652.99       $86.24     60.3563     59.9665         60.6070     +1.07%           > 30 days         +$72.84   AjbJqCBR2K9HKu3yiuYFxVNJBWiw7Zo7F24Cqs46xbBo
  LONG SOL    $10,484.84      $419.53     60.0195     59.9665         57.7778     -3.65%           > 30 days         -$16.60   5BUDxs92rPGw8KCTLDQhkDDH1PDYvQvXgJw3KeogiXRS
  LONG BTC     $6,130.16      $136.36   47,721.33   47,695.99       46,787.72     -1.90%           > 30 days          -$7.55   GXeHgJPFgxfAWLWFwVctfwVwZ2UnAf4ahBk7WmF9NuEs
  SHORT SOL    $4,679.62       $56.45     60.3232     59.9665         60.8888     +1.54%           > 30 days         +$24.39   A8PLxbx9LrW73nX32EEm7A2CAJkHggiFTDqd5ZrFbTDq
  SHORT BTC    $1,157.92       $23.19   47,701.76   47,695.99       48,528.58     +1.75%           > 30 days          -$0.67   GDMuH3pYBCidFoChRmbsL2QUqtqC5nLqszCvzqzWMnJC
  SHORT SOL      $965.08        $9.32     59.9566     59.9665         60.3764     +0.68%           > 30 days          -$0.83   8ewrL86cMnGSvDJ4Yzrbbi4StrUzY21KVJAFSBaJPHEh
  LONG SOL       $671.60        $7.61     60.0253     59.9665         59.5053     -0.77%           22.7 days          -$1.13   CnfQGKoD7E8M32CYMkwX5N3jxAjHhD4GqD8gTN8r6ApT
  LONG SOL       $481.99        $9.65     59.9980     59.9665         58.9563     -1.68%           > 30 days          -$0.59   3gS8RxKuiic4J9WqSxPJe4EwjAGMRXFWyoGccJoKHR9j
  LONG BTC       $313.67        $6.28   47,299.49   47,695.99       46,479.14     -2.55%           > 30 days          +$2.41   FNX23aR4y8PspNy3tsjrNnUdf7U1Nw3xo9yReVadYRDE

$ futra perps position BjFJGrgGtGrqX1DRb9edSNE6dYgtQskgJYynbPhEcszS
LONG SOL  $45,000.00 notional · $511.78 collateral · 87.9x
entry 59.2284 · oracle 59.9973
the program liquidates at 58.7119 (-2.14% from the oracle)
at today’s prices, borrow fees do not make it liquidatable within 30 days
closing it now pays 17.7410 SOL ($1,064.41, +$552.64 against the collateral) after the program’s fees
```

`perps recent` finds open positions in the pool's latest transactions, so it always has live ones to
show. The addresses above will close eventually; run it to get current ones. Rows are largest
first; `--sort distance` puts the positions closest to liquidation (either side) first, and
`--sort fees` the ones borrow fees will liquidate soonest.

For a cron job or a bot, `--alert-within <percent>` on `perps position`, `positions` and `recent`
exits `3` when any open position is within that oracle move of its liquidation price (either side)
or is liquidatable now. It also prints which positions those are, on stderr, and in `--json` as
`alert.positions`:

```
$ futra perps positions FhUqgpRnD9X3dqgCop3FUdx4J36wZvpvfdXvCFU9REnF --alert-within 2
1 position · slot 479040209

  MARKET        SIZE   COLLATERAL     ENTRY    ORACLE   LIQUIDATES AT   DISTANCE   FEES LIQUIDATE IN   PNL IF CLOSED   ADDRESS
  LONG SOL   $933.66        $9.39   59.0591   59.1056         58.6222     -0.82%           24.1 days          +$0.08   FMsBj84fDAqcVR4gC3Y5YBacF96FUe9Wb96cH5vev3ux

alert: 1 open position within 2% of liquidation or liquidatable now: FMsBj84fDAqcVR4gC3Y5YBacF96FUe9Wb96cH5vev3ux
$ echo $?
3
```

Borrow fees keep moving the liquidation price while a position stays open. `FEES LIQUIDATE IN` is
how long fees alone take to make the program accept liquidation if prices stay where they are. It
depends on the price: for the 221.7x BTC long below it read 4.7, 7.8 and 5.4 days in three runs,
because BTC moved between them. `--after` gives the program's liquidation price after that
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
program would pay the owner now, after its fees. The fork is unchanged afterwards. `PNL IF CLOSED`
in `perps recent` and `perps positions` is that payout in USD less the collateral (`closeNow` in
`--json`; "refused" if the program refuses the close). The BTC long above later, after its owner
added to it:

```
$ futra perps position Gbv4HxDjCiEBVpEQmtmtrjjjkjsUPvVhAHMhdZyJJNK8
LONG BTC  $101,271.22 notional · $485.25 collateral · 208.7x
entry 47,184.75 · oracle 47,816.84
the program liquidates at 47,087.22 (-1.53% from the oracle)
at today’s prices, borrow fees do not make it liquidatable within 30 days
closing it now pays 0.036946 BTC ($1,766.64, +$1,281.38 against the collateral) after the program’s fees
```

`--price` asks the same questions at an oracle price you choose, absolute (`SOL=55`) or as a move
from mainnet's (`SOL=-3%`), repeatable per token. Oracle, distance, fee time and `PNL IF CLOSED` are
then at that price; the liquidation price stays the program's at mainnet prices. With SOL 3% lower,
the two SOL longs on top are past their liquidation price (`now`) and closing them would return
nothing:

```
$ futra perps recent -t 40 --sort distance --price SOL=-3%
at SOL 58.0113 (mainnet 59.8055, -3.00%); liquidation prices are at mainnet prices

8 positions · last 40 pool transactions: 34 succeeded · slot 479006888

  MARKET           SIZE   COLLATERAL       ENTRY      ORACLE   LIQUIDATES AT   DISTANCE   FEES LIQUIDATE IN   PNL IF CLOSED   ADDRESS
  LONG SOL      $628.48       $13.99     60.2753     58.0113         59.0937     +1.87%                 now         -$13.99   DhidSXVF6cegm6rQeFzRDn5rL6FRGt1usEQB1UFiVaXg
  LONG SOL    $4,836.82       $75.52     60.0038     58.0113         59.2287     +2.10%                 now         -$75.52   FcgMvGfKaJiK3BGWYFnxNxuFGuwVud1MSS2ouaXHYSmt
  LONG BTC      $808.54       $37.10   47,456.74   47,460.57       45,406.77     -4.33%           > 30 days          -$0.50   47XfHFqxLL8L6V4onj8fip2cRVEm1riJx6D7JVSCEF6n
  SHORT SOL     $100.00        $1.60     59.7964     58.0113         60.5903     +4.45%           > 30 days          +$2.91   GS8m8hRBF8mYa5ayv8G5ftEdT92yKh249dtrvMuXprX
  LONG ETH      $160.72       $15.91    1,445.16    1,445.24        1,305.95     -9.64%           > 30 days          -$0.10   29CiVXN1MP9MQYc4vpdUchRMrfbQbmqeKn8g2mXGWeCQ
  LONG ETH      $778.19       $77.73    1,442.05    1,445.24        1,301.90     -9.92%           > 30 days          +$1.18   65XQ5KLa7f6ZS733oFWSp3eCsuXYnEZjncafzmR6RXst
  LONG SOL    $2,206.00      $596.22     59.7761     58.0113         43.7809    -24.53%           > 30 days         -$66.67   7fE5VFGpCmRc6JfK2Bf7Ymqhh1NyR3F2xEVKWhPxSvDY
  LONG SOL    $3,103.36    $1,080.12     59.9717     58.0113         39.2583    -32.33%           > 30 days        -$103.62   92jEEWcooDxLjWcuLaPDLGYmtj5iNX8YDXwXSdbfyW8E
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

To apply that fix on mainnet, `--fix-transactions <payer>` adds the unsigned transactions that
create exactly those accounts, ten per transaction, with fee and rent paid by `<payer>`. Futra first
simulates each on mainnet (without signature checks) and exits `1` if one fails, for example when
the payer has no SOL. The payer signs and sends them; the blockhash expires in about a minute. Here
the payer is the market's operator, and each base64 line is cut short:

```
$ futra world settle HcibqECNR5kGAJefwtQjdv2fPdPTq68HSxLqxiXyB4vz --outcome YES --create-cash-accounts --fix-transactions DDucv2DeUsTsg1rfAcWAnUSUVpqfdHEzxX66ARB2JYVg
...
8 unsigned transactions to create the 76 CASH accounts on mainnet, fee and rent paid by DDucv2DeUsTsg1rfAcWAnUSUVpqfdHEzxX66ARB2JYVg
  all 8 transactions succeed in a mainnet simulation (slot 479065883)
  blockhash 5V5gabNoPr4iXAunvB94qGAHrrnKqrGbSKBdPPU4jriy expires in about a minute; sign with the payer and send, or rerun

AQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA...
...
```

`--json` carries them as `fix` (payer, accounts, blockhash, transactions, simulations).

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
  MARKET                                         YES SUPPLY   IF YES WINS                        IF NO WINS                   TITLE
  HcibqECNR5kGAJefwtQjdv2fPdPTq68HSxLqxiXyB4vz    16,930.04   76 wallets refused 3,865.55 CASH   no wallet winners            Alexander Albon wins DC26
  DUrcsasbw3PqDhTSf7oLjDJYiMdn1p3LyMeWKCY9fQKF    12,399.58   30 wallets refused 1,827.14 CASH   no wallet winners            Byron Donalds (Yes)
  FiBLuQ1rDZ85t9TCUne1Tv12qQonTrLRAx71uPq1UGQU    11,110.59   6 wallets refused 190.96 CASH      no wallet winners            Max Verstappen wins DC26
  4QcPgq6bjN5kQcvDNSzpdPUepG8ZCyGZ6vM1W5NbmYFx    10,754.10   8 wallets refused 582.55 CASH      no wallet winners            McLaren wins CC26
  BhiSbf98jTCRbswe3aYfacUEapdfsVeMhNTajjMtqQfc    10,500.46   13 wallets refused 240.30 CASH     1 wallet refused 0.30 CASH   Lewis Hamilton wins DC26
  2GFfEN4ejf26RPJSGKSqbMarpKuis2YmvPkbHdYxKSQM    10,491.01   all 16 wallets paid                no wallet winners            No change (Yes)
  FAGbCPhaif2mRSsMkKKS7cSR9aDoSki1kR4iiSBmostM     8,824.00   3 wallets refused 145.22 CASH      all 2 wallets paid           Donald Trump (Yes)
  56C2ECq9bfq6wJz78zvJEn3LLaRkYfafubbZYrhnp6n6     6,543.34   7 wallets refused 905.71 CASH      no wallet winners            George Russell wins DC26
  6GPQnxyvomtzzE4HZ4rBiMczu4ysXzaoNn2kuumChyo2     6,192.32   4 wallets refused 406.82 CASH      all 1 wallet paid            Paris Saint-Germain (Yes)
  AD5gocY83tyHAJuDW19yHuYLYXF6w1T6aDuWrnqPybzL     6,001.55   8 wallets refused 404.49 CASH      no wallet winners            Alpine wins CC26

if YES wins: the program refuses winners in 9 of 10 markets, 155 wallets and 8,568.76 CASH in all
if NO wins: the program refuses winners in 1 of 10 markets, 1 wallet and 0.30 CASH in all
slot 479023452
each market resolved and paid out on the local fork only; `world settle <market> --refused` names the wallets
```

`no wallet winners` means every winning token is held by a program account, such as World's
market maker, which the operator does not push payouts to. `TITLE` is the YES token's name as World set
it in the mint's metadata; some name only the outcome (`Byron Donalds (Yes)`), not the question.
`--search` (`-s`) keeps the markets whose title contains every given word, so a market can be found
and settled by name. It reads the titles of open markets (5,082 today) 100 at a time, largest first, until
`-n` match; a rare word scans them all (about 17 seconds on a paid RPC):

```
$ futra world markets -s "btc up" -n 3
  MARKET                                         YES SUPPLY   TITLE
  FA2wQmFrLEEuvNXuQJ3kV9z27z8c4KojxPKx5PLsC5fN     1,058.03   BTC Up
  ENFgyf9q3473DMdGWGVQ79aU1PxvYrNBWvRmcccragXh       501.10   BTC Up
  CSW2L2fuyoEfmdsKJR7zC2sEMuPdVGAfX5a5ykktuR9Z        20.33   BTC Up
```

With `--create-cash-accounts`, each refused winner's missing CASH account is created and the
payout sent again, and the program then pays every winner in all 10:

```
$ futra world markets -n 10 --settle --create-cash-accounts
  MARKET                                         YES SUPPLY   IF YES WINS                                  IF NO WINS                               TITLE
  HcibqECNR5kGAJefwtQjdv2fPdPTq68HSxLqxiXyB4vz    16,930.04   all 302 wallets paid · 76 accounts created   no wallet winners                        Alexander Albon wins DC26
  DUrcsasbw3PqDhTSf7oLjDJYiMdn1p3LyMeWKCY9fQKF    12,399.58   all 155 wallets paid · 30 accounts created   no wallet winners                        Byron Donalds (Yes)
  FiBLuQ1rDZ85t9TCUne1Tv12qQonTrLRAx71uPq1UGQU    11,110.59   all 45 wallets paid · 6 accounts created     no wallet winners                        Max Verstappen wins DC26
  4QcPgq6bjN5kQcvDNSzpdPUepG8ZCyGZ6vM1W5NbmYFx    10,754.10   all 48 wallets paid · 8 accounts created     no wallet winners                        McLaren wins CC26
  BhiSbf98jTCRbswe3aYfacUEapdfsVeMhNTajjMtqQfc    10,500.46   all 120 wallets paid · 13 accounts created   all 2 wallets paid · 1 account created   Lewis Hamilton wins DC26
  2GFfEN4ejf26RPJSGKSqbMarpKuis2YmvPkbHdYxKSQM    10,491.01   all 16 wallets paid                          no wallet winners                        No change (Yes)
  FAGbCPhaif2mRSsMkKKS7cSR9aDoSki1kR4iiSBmostM     8,824.00   all 22 wallets paid · 3 accounts created     all 2 wallets paid                       Donald Trump (Yes)
  56C2ECq9bfq6wJz78zvJEn3LLaRkYfafubbZYrhnp6n6     6,543.34   all 69 wallets paid · 7 accounts created     no wallet winners                        George Russell wins DC26
  6GPQnxyvomtzzE4HZ4rBiMczu4ysXzaoNn2kuumChyo2     6,192.32   all 168 wallets paid · 4 accounts created    all 1 wallet paid                        Paris Saint-Germain (Yes)
  AD5gocY83tyHAJuDW19yHuYLYXF6w1T6aDuWrnqPybzL     6,001.55   all 65 wallets paid · 8 accounts created     no wallet winners                        Alpine wins CC26

if YES wins: the program refuses winners in 0 of 10 markets, after creating 155 missing CASH accounts (0.23858220 SOL rent)
if NO wins: the program refuses winners in 0 of 10 markets, after creating 1 missing CASH account (0.00153924 SOL rent)
slot 479023675
each market resolved and paid out on the local fork only; `world settle <market> --refused` names the wallets
```

An account is created only for a winner the program refused, and the payout is then sent again,
so the accounts and rent are what the fix costs: one account per refused wallet.

Before resolving a market, a cron job or CI step can gate on `--alert`, on `world settle` and on
`world markets --settle`: exit `3` when the program would leave a wallet winner unpaid (resolve
refused, vault short, or a payout refused). The outcomes or markets are named on stderr and in
`--json` as `alert`:

```
$ futra world settle HcibqECNR5kGAJefwtQjdv2fPdPTq68HSxLqxiXyB4vz --outcome YES --alert
...
alert: winners would go unpaid if YES wins
$ echo $?
3
$ futra world settle HcibqECNR5kGAJefwtQjdv2fPdPTq68HSxLqxiXyB4vz --outcome YES --alert --create-cash-accounts
...
every winner is paid in full
$ echo $?
0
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
futra perps recent                           # open positions from the latest pool transactions, with liquidation prices
futra perps position <address>               # a live position and its liquidation price
futra perps position <address> --after 7d     # ... and after 7 days of borrow fees (up to 30d)
futra perps positions <wallet>               # all of a wallet's positions, with liquidation prices
futra perps recent -t 100 --sort distance    # closest to liquidation first (also: --sort fees, size)
futra perps positions <wallet> --price SOL=-5%  # the same table with SOL 5% lower (or SOL=55; repeatable)
futra perps positions <wallet> --alert-within 2  # exit 3 if a position is within 2% of liquidation

futra world markets -n 10                    # live markets by outstanding YES tokens
futra world markets -s verstappen --settle   # find markets by title words and settle them
futra world markets -n 10 --settle           # ... each settled YES and NO: wallets the program refuses to pay
futra world markets -n 10 --settle --create-cash-accounts  # ... paying refused winners after creating their CASH accounts
futra world market <address>                 # state, group, holders
futra world settle <address>                 # resolve YES and NO in turn, push every payout
futra world settle <address> --refused       # also list each wallet the program refuses to pay
futra world settle <address> --create-cash-accounts  # create refused winners' CASH accounts and pay again
futra world settle <address> --create-cash-accounts --fix-transactions <payer>  # ... and print the mainnet transactions that do it
futra world settle <address> --alert         # exit 3 if the program would leave a winner unpaid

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

Exit codes: `0` success, `1` failure (including a failing scenario), `2` usage error, `3` an
alert: a position within `--alert-within` of liquidation, or a World settlement with `--alert` that
leaves a winner unpaid.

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
| `perps_recent` | `perps recent` (`transactions`, `sort`, `all`, `prices`) |
| `perps_position` | `perps position` (`address`, `after`, `prices`) |
| `perps_positions` | `perps positions` (`owner`, `sort`, `all`, `prices`) |
| `world_markets` | `world markets` (`limit`, `search`, `settle`, `createCashAccounts`) |
| `world_settle` | `world settle` (`market`, `outcome`, `refused`, `createCashAccounts`, `fixTransactions` payer) |
| `run_scenario` | `run` (`scenario` object, or `path` to a file), including market simulations |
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

```ts
import { Fork, JupiterPerps, PerpsSimulation } from 'futra';

const perps = await JupiterPerps.load(new Fork());
const market = new PerpsSimulation(perps);
market.addCrowd({ name: 'degens', traders: 100, market: 'SOL', side: 'long', sizeUsd: 5_000, leverage: { min: 30, max: 90 } });
const crash = market.path({ market: 'SOL', to: perps.price('SOL') * 0.9, seconds: 6 * 3_600 });
crash.liquidations;                                       // [{ time, address, side, sizeUsd, price, ... }] in order
crash.poolValueUsd;                                       // { start, end, change }, from the program
market.crowd('degens');                                   // { entered, liquidated, refused, pnlUsd, ... }
```

```ts
import { Fork, World, WorldMaker, WorldSimulation } from 'futra';

const world = await World.load(new Fork(), 'HcibqECNR5kGAJefwtQjdv2fPdPTq68HSxLqxiXyB4vz');
const market = new WorldSimulation(await WorldMaker.load(world)); // World's market maker, its mainnet program
market.addCrowd({ name: 'believers', traders: 20, side: 'YES', sizeUsd: { min: 10, max: 50 } });
const rally = market.path({ to: 0.25, seconds: 30 * 86_400 }); // the maker's fair price of YES
rally.maker;                                              // { pnlIfYes, pnlIfNo, cashChange, ... }
world.settle('YES');                                      // the program pays every winner, crowds included
market.crowd('believers');                                // { entered, holding, refused, pnlUsd, ... }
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
| `JupiterPerps` | `load` · `markets` · `price` · `setPrice` · `advance` · `createTrader` · `openPosition` · `closePosition` · `closeQuote` · `liquidate` · `isLiquidatable` · `liquidationPrice` · `secondsToLiquidation` · `poolValueUsd` · `utilisation` · `position` · `fetchPosition` · `fetchPositions` · `fetchRecentPositions` |
| `World` | `load` · `listMarkets` · `state` · `holders` · `fetchHolders` · `createSyntheticHolder` · `resolve` · `redeem` · `settle` |
| `WorldMaker` | `load` · `fairPrice` · `setFairPrice` · `quote` · `createTrader` · `fund` · `buy` · `sell` · `balances` · `inventory` |
| `PerpsSimulation` | `addCrowd` · `watch` · `act` · `path` · `crowd` · `crowds` · `liquidations` · `pool` |
| `WorldSimulation` | `addCrowd` · `act` · `path` · `crowd` · `crowds` · `makerExposure` |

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
| `jupiter-perps` | `open`, `close`, `price` (`set`, `change: "+5%"` or `toLiquidation`), `liquidate`, `liquidationPrice`, `expect`, `expectBalance`; to simulate a market, `crowd`, `path`, `expectCrowd` |
| `world` | `holder`, `resolve`, `redeem`, `settle`, `expectCash`, `expectSolvent`; to simulate a market, `crowd`, `path`, `expectCrowd`, `expectMaker` |

The report includes:

- every step's result, with program errors by name;
- recorded values and the final state;
- a summary of synthetic inputs by kind, and the impersonated signers;
- a **state hash**. Two runs of the same scenario from the same snapshot produce the same hash.

## Simulating a market

A scenario can put people in the market. A `crowd` is many traders following one rule: which side,
how big, how much leverage, when they enter and when they leave. A `path` moves the oracle price in
a straight line, tick by tick. At every tick:

1. the keeper liquidates every position the program accepts;
2. traders whose take-profit, stop-loss or holding time is reached close their positions;
3. traders whose entry time and price condition have arrived open theirs.

The behaviour is the assumption. Every open, close and liquidation is a real transaction of the
original program, so fees, borrow interest, position limits, the liquidation threshold and the
pool's value are its own. An entry the program refuses (too much leverage, a size limit) is counted
by its error name rather than skipped.

```json
{
  "name": "Late SOL longs pile in, then a 18% crash",
  "protocol": "jupiter-perps",
  "steps": [
    { "do": "crowd", "name": "momentum longs", "traders": 150, "market": "SOL", "side": "long",
      "sizeUsd": { "min": 2000, "max": 40000 }, "leverage": { "min": 20, "max": 100 }, "enter": { "over": "3h" } },
    { "do": "crowd", "name": "shorts", "traders": 40, "market": "SOL", "side": "short",
      "sizeUsd": { "min": 5000, "max": 20000 }, "leverage": { "min": 3, "max": 10 }, "exit": { "takeProfit": "10%" } },
    { "do": "path", "market": "SOL", "change": "+4%", "over": "3h", "every": "10m", "as": "rally" },
    { "do": "crowd", "name": "dip buyers", "traders": 50, "market": "SOL", "side": "long",
      "sizeUsd": { "min": 3000, "max": 10000 }, "leverage": { "min": 5, "max": 15 },
      "enter": { "when": "-8%" }, "exit": { "takeProfit": "3%", "stopLoss": "6%" } },
    { "do": "path", "market": "SOL", "change": "-18%", "over": "6h", "every": "15m", "as": "crash" },
    { "do": "path", "market": "SOL", "change": "+6%", "over": "6h", "every": "30m", "as": "recovery" },
    { "do": "expectCrowd", "crowd": "momentum longs", "metric": "liquidated", "min": 1 }
  ]
}
```

Prices start at the fork's oracle, so these figures are for the snapshot they came from:

```
$ futra --snapshot jlp.fsnap run examples/scenarios/crowd-crash.json
...
crash  SOL -18.00% over 6 hours
  TIME      PRICE   POOL VALUE   SOL UTIL   OPEN   ENTERED   REFUSED   EXITED      LIQUIDATED
  +0:00   61.8161     $591.91M      8.57%    190
  +0:15   61.3524     $589.82M      8.56%    189                                  1 · $31.60k
  +0:30   60.8888     $587.73M      8.48%    180                                 9 · $260.92k
  +0:45   60.4252     $585.63M      8.40%    166                                14 · $222.37k
  +1:00   59.9616     $583.54M      8.21%    137                                29 · $565.08k
  +1:15   59.4980     $581.44M      8.00%    110                                27 · $591.93k
  +1:30   59.0343     $579.33M      7.72%     70                                40 · $838.89k
  +1:45   58.5707     $577.22M      7.62%     53                                17 · $283.11k
  +2:00   58.1071     $575.11M      7.56%     46                                 7 · $173.46k
  +2:15   57.6435     $572.99M      7.52%     42                                 4 · $119.50k
  +2:30   57.1799     $570.88M      7.51%     40                                  2 · $26.47k
  +2:45   56.7162     $568.77M      7.63%     90        50
  +4:30   53.4709     $553.98M      7.63%     50                           40
  +4:45   53.0073     $551.87M      7.51%      0                           47     3 · $18.60k
  +6:00   50.6892     $541.32M      7.51%      0

crowds
  CROWD            SIDE        TRADERS   ENTERED   OPEN   TOOK PROFIT   STOPPED OUT   TIMED OUT   LIQUIDATED   REFUSED           PNL
  momentum longs   LONG SOL        150       150      0                                                  150             -$62,300.45
  shorts           SHORT SOL        40        40      0            40                                                    +$47,160.38
  dip buyers       LONG SOL         50        50      0                          47                        3             -$22,419.24
```

The timeline shows the ticks where something happened (`--json` has every tick). **Pool value** is
what the program's own `getAssetsUnderManagement2` returns: the pool's tokens at oracle prices,
adjusted for traders' unrealised profit and loss, so it is what all JLP is worth. It moves with the
price of the SOL the pool holds as well as with what traders win or lose against it. A crowd's
**PnL** is what its closes paid, plus what closing its open positions would pay now (computed by the
program in a sandbox), minus the collateral it posted.

Real positions can be in the market too. `positions` copies them from mainnet, either by address or
from the latest pool transactions, and the keeper liquidates them when the program accepts:

```
$ futra run examples/scenarios/real-positions-crash.json        # "positions": { "recent": 200 }, SOL -15% over 12h
✓  0 path             crash: SOL 60.4950 → 51.4208 over 12 hours (48 ticks) · 0 entered · 0 exited · 14 liquidated ($230.85k) · pool $584.58M → $543.44M
...
  liquidated, in order:
  TIME    POSITION                                       SOURCE    SIDE          SIZE   AT PRICE
  +1:30   5c2JUHc93A7S3dP2BmMktNrqQgNDorToxSjzMUfakj6E   mainnet   LONG SOL      $920    59.3607
  +1:45   5Af2kGnZGrLcJ7Q9biDnUvkHSJBkGmk69WQxf7Qc6p4R   mainnet   LONG SOL   $73.96k    59.1717
  +1:45   EXZMWUAWC9DSpibEjxoHPzgDC13QyhG4YunhZr9Ca4qb   mainnet   LONG SOL   $30.01k    59.1717
  +1:45   5ojrgo2aJ7N54eYYu6VaMKHEcGq2d8R6J971Tf2p6U4J   mainnet   LONG SOL   $22.59k    59.1717
  ...
  +4:15   2UpS227ccVGZS339vTtszHhADex4FMd5of5smSXXgKxX   mainnet   LONG SOL   $57.49k    57.2812
  ...

real mainnet positions: 14 of 53 liquidated by the program
```

Crowds are seeded by their names, so a scenario reproduces bit for bit, state hash included. In code,
`PerpsSimulation` does the same work: `addCrowd`, `watch`, `path`, `act`, `crowds`, `pool`.

### Prediction markets

A World market trades long before it resolves. Users buy and sell through DFlow, which routes to
World's market maker (JanusFI, program `JanusXpm…`). Futra runs that maker's original program: a buy
mints complete sets through World's own `split` and the maker keeps the other side, a sell burns them
through `merge`, and the maker prices both around the fair price in its oracle. So in a World
scenario:

- a `crowd` buys YES or NO with a CASH `stake`, and can sell back on take-profit, stop-loss or time;
- a `path` moves the maker's fair price of YES (0 to 1) tick by tick;
- `settle` resolves the market and the program pays every winning wallet, crowds included.

Fills, price impact and refusals are the maker's own. A refusal is reported by its error code: the
maker publishes no IDL, so the codes have no names.

```
$ futra run examples/scenarios/world-crowd.json
✓  0 crowd            "early believers": 20 YES buyers · 20 bought · 0 waiting
✓  1 crowd            "latecomers": 60 YES buyers · 0 bought · 60 waiting
✓  2 crowd            "doubters": 20 NO buyers · 0 bought · 0 waiting · 20 refused (20 maker error 6201)
✓  3 path             rally: YES 0.10% → 25.0% over 30 days (30 ticks) · 24 bought · 0 sold · 36 refused · maker -$79,535.19 if YES, +$6,481.25 if NO
...

rally  YES 0.10% → 25.0% over 30 days
  TIME    FAIR YES       ASK       BID   YES SUPPLY      VAULT   MAKER NO   BOUGHT   SOLD   REFUSED
  +0:00      0.10%      2.0%   refused       56,766    $56.77k     53,819
  +6d         5.1%      7.0%   refused       56,766    $56.77k     53,819                         1
  +7d         5.9%      7.8%   refused       56,766    $56.77k     53,819                         2
  +8d         6.7%      8.7%   refused       56,766    $56.77k     53,819                         2
  +9d         7.6%      9.5%   refused       56,766    $56.77k     53,819                         2
  +10d        8.4%     10.3%   refused       56,766    $56.77k     53,819                         4
  +11d        9.2%     11.1%   refused       56,766    $56.77k     53,819                         5
  +12d       10.1%     12.0%   refused       56,766    $56.77k     53,819                         3
  +13d       10.9%   refused   refused      102,946   $102.95k    100,000       24               37
  +30d       25.0%   refused   refused      102,946   $102.95k    100,000

crowds
  CROWD             SIDE   TRADERS   BOUGHT   HOLDING   TOOK PROFIT   STOPPED OUT   TIMED OUT   REFUSED               EXIT REFUSED             STAKED           PNL
  early believers   YES         20       20        20                                                                 20 maker error 6201     $583.85   +$39,251.83
  latecomers        YES         60       24        24                                           36 maker error 6306                         $6,594.17   +$39,930.28
  doubters          NO          20        0         0                                           20 maker error 6201                             $0.00        +$0.00
  PNL: CASH now (payouts included) minus stakes

market maker in this market: CASH -$79,535.19, YES +0.00, NO +86,016.44 · makes -$79,535.19 if YES wins, +$6,481.25 if NO wins
```

On this market, the largest on World ("Alexander Albon wins DC26"), the maker:

- sells YES at a spread above its fair price, as long as it holds under 100,000 NO there: 24
  latecomers get in before it stops, and 36 are refused (`6306`);
- will not buy YES back or sell NO on this market (`6201`), so the early believers' take-profit
  never fills and they hold to resolution;
- pays DFlow's router a fee on each fill;
- ends up short 86,016 YES: it loses $79,535 if YES wins and makes $6,481 if NO wins.

What the maker allows differs by market and changes over time; another market may sell NO and buy
back. `WorldMaker` (`buy`, `sell`, `quote`, `setFairPrice`, `inventory`) and `WorldSimulation`
(`addCrowd`, `path`, `act`, `crowds`, `makerExposure`) do the same in code.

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
| Every crowd trade's fill, refusal and liquidation; the pool's value | Crowd behaviour (entry and exit rules) and the price path |
| World's market maker (`JanusXpm…`): every buy, sell, `split`, `merge` and refusal | The maker's fair price and oracle timestamps; DFlow's router signature (impersonated) |

Signature verification is off for the whole VM, but programs still enforce their `is_signer`,
owner and authority checks. For example, impersonating someone other than the token owner still
fails. The tests cover this.

## Known limitations

- **Two protocols:** Jupiter Perps (JLP pool) and World. Drift's production program no longer runs
  the protocol (see [research](docs/RESEARCH.md)).
- **World trading goes to the maker directly.**
  - Crowds trade World's market maker (`JanusXpm…`), which quotes the event markets. The
    short-lived crypto "Up" markets use another JanusFI program and are not simulated.
  - DFlow's routing is skipped: its authority co-signs as on mainnet, but its own fees and routes
    are not run.
  - The fair price is an input. The maker's quoter does not react to the crowds as it would on
    mainnet; its on-chain spread, depth and limits do.
  - Split outcomes are not settled.
  - World publishes no IDL; its layout is reverse-engineered.
- **Closed-source programs.** Futra learns their behaviour from the IDL, mainnet transactions and
  the programs' own responses. `closePositionRequest3` was reconstructed from mainnet transactions.
- **Keepers can rotate.** Fills impersonate keepers seen on mainnet in December 2026. If Jupiter
  rotates them, fills fail with a clear `InvalidKeeper` message. Set `FUTRA_JUPITER_KEEPER` to a
  current keeper. World maker trades likewise use DFlow's router accounts seen in December 2026;
  if DFlow changes them, maker trades fail with a missing signature.
- **No historical state.** Standard RPC cannot serve accounts at past slots, and Jupiter's oracle
  history has no public API.
- **The market moves only as you script it.** Only your actions and your crowds change the fork: no
  LPs, AUM refreshes or other markets' prices. Crowds follow fixed rules and do not react to each
  other, and a price path is an input: liquidations do not push the price further. Fills land one
  second after the request, at the oracle price.
- **Borrow fees over 30 days.** Nobody else trades on the fork, so the program accrues borrow
  interest over a clock jump in one step. For USDC-collateral shorts its arithmetic overflows
  (`MathOverflow`) beyond about 33 days, so fee projections stop at 30 days.
- **Liquidation at ticks.** Liquidation is checked when you ask, once per bar in backtests, and at
  each tick of a path, not continuously.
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
