# Futra research report (Phase 1 and Phase 2)

Date of investigation: 2026-12-07. Mainnet slot range: 478,730,000 to 478,740,000.
Everything below was verified by reading source code or by running code against mainnet state.
Where a claim rests on a web source rather than on our own check, it is marked *(reported)*.

## 1. Existing tooling

### Surfpool (txtx/surfpool, commit `afa7835`, 2026-12-07)

A local Solana validator replacement that lazily forks mainnet accounts on read. Read from
`crates/core/src` and `crates/types/src`:

- **Cheatcodes** (JSON-RPC): `surfnet_setAccount`, `surfnet_setTokenAccount`, `surfnet_setMint`,
  `surfnet_timeTravel`, `surfnet_pauseClock`/`resumeClock`, `surfnet_resetAccount`,
  `surfnet_resetNetwork`, `surfnet_exportSnapshot`, `surfnet_setProgramAuthority`,
  `surfnet_writeProgram`, `surfnet_cloneProgramAccount`, `surfnet_streamAccount(s)`,
  `surfnet_profileTransaction`, `surfnet_registerIdl`, `surfnet_registerScenario`, among others.
- **Scenarios** (`crates/core/src/scenarios`): IDL-driven, slot-scheduled account overrides with
  bundled templates for Pyth `PriceUpdateV2`, Chainlink, Jupiter v6 (TokenLedger), Kamino (lending,
  Scope, farms, vaults), **Phoenix Eternal perps (19 templates)**, Raydium, Orca, Meteora, OpenBook,
  Pump, and several prop AMMs. Some keep-alive logic rewrites fields an off-chain actor would.
- **Phoenix Eternal** is the most advanced integration. Its instruction templates run Phoenix's own
  instructions in a copy of the VM with signature checks disabled, so templates can act as the
  oracle or risk authority. The README states the templates "only prepare state. Liquidations and
  trades are sent by your own code."
- Ships an MCP server and a Studio UI.

**What it already solves:** mainnet forking, account and token cheats, time travel, snapshots, IDL
decoding, state preparation for many DeFi protocols, Phoenix perps state preparation.

**What it does not do:** run a protocol's *off-chain actors* for you (keepers, fillers, liquidators),
script multi-step trading flows with assertions, answer questions by executing the program (for
example "at what price does this position liquidate?"), track which inputs were synthetic, or
backtest. It has no Jupiter Perps or Drift support. It is a server process, so every test talks to
it over RPC.

### LiteSVM (LiteSVM/litesvm, commit `ee121c8`; npm `litesvm@1.6.3`)

An in-process SVM with Rust, Node and Python bindings. The Node API (`crates/node-litesvm/src/lib.rs`)
exposes `setAccount`, `getAccount`, `addProgram`, `setClock`, `warpToSlot`, `withSigverify(false)`,
`withBlockhashCheck(false)`, `simulateTransaction`, and `toBytes`/`fromBytes` snapshots.

**What it does not do:** fetch anything from mainnet, know about any protocol, or track provenance.

**Defect found:** `toBytes()` fails for any VM holding a program over 4 MiB
(`Encoded sequence length exceeded preallocation limit of 4194304 bytes (needed 10485760 bytes)`).
Jupiter Perps is 10.5 MB, so LiteSVM's native snapshot cannot be used. Futra snapshots at the
account level instead (restore takes about 11 ms). This should be reported upstream.

### Protocol-specific infrastructure

- **Drift** (`drift-labs/protocol-v2`, last commit 2026-06-23) has a mature TypeScript SDK and
  bankrun-based tests, but those run Drift's own source builds, not mainnet state.
- **Jupiter Perps**: no official IDL or source repository. The community repository
  `julianfssen/jupiter-perps-anchor-idl-parsing` (last commit 2025-09-07, no license file) provides
  an IDL and read-only examples (PDA derivation, liquidation-price formula, PnL). Nothing in it
  executes trades locally.
- **Hackathon backtesters** we know of replay prices through Python models of the protocol rather
  than the protocol program, which is exactly the "mathematical approximation" the brief rejects.

## 2. The gap

The brief's central assumption, that existing tools "bring Solana locally" but not markets, is
**partly wrong**. Surfpool already brings a lot of market *state* locally, including perps.

The gap that remains is narrower and more concrete:

1. **Off-chain actors.** Major Solana perps execute user intent through permissioned keepers.
   On a vanilla fork of Jupiter Perps a trader can create a request, but **nothing ever fills it**,
   and positions can never be liquidated. We verified this: filling or liquidating with any signer
   other than an allowlisted keeper fails with `InvalidKeeper` (6034). The allowlist lives inside
   the program, not in any account, so no account cheat can fix it. Impersonation (sending as the
   keeper with signature verification off) can.
2. **Questions only the program can answer.** "At what oracle price will the program liquidate this
   live position now, including accrued borrow fees?" Formulas drift from programs. Futra
   answers by bisecting over simulated `liquidateFullPosition4` calls.
3. **Reproducibility and honesty.** CI-grade runs need offline, bit-identical replays, plus a record
   of every input that did *not* come from mainnet or from program execution.
4. **Ergonomics for bots and agents.** Opening a Jupiter position correctly takes two
   instructions, 16 and 16 accounts, five PDAs, a one-second timing constraint, an oracle freshness
   rule, and a follow-up request-close instruction that the public IDL does not even contain. All of
   this is now one call.

## 3. Candidate protocols

| Protocol | Status (verified on-chain) | Source | Execution model | Local blockers | Verdict |
|---|---|---|---|---|---|
| **Drift v2** (`dRifty…`) | **Dead.** 1000/1000 most recent txs (Dec 4–7) failed with Anchor error 101 `InstructionFallbackNotFound`; the program account now holds a small replacement ELF. *(Reported: an April 2026 exploit of about $285M via admin-key compromise, then a pause and a relaunch as "Velocity".)* | Open | Permissionless fillers/liquidators | Cannot fork a live market: the production program no longer runs the protocol | Rejected despite being the brief's suggestion |
| **Jupiter Perps** (`PERPHj…`) | **Active.** 200 sampled txs in about 2 minutes: `refreshAssetsUnderManagement`, `instantIncreasePosition`, `increasePosition4`, `liquidateFullPosition4`, … | Closed, IDL community-maintained | Request then **allowlisted keeper** fill; keeper-only liquidation | Pyth Lazer-signed oracle updates (Ed25519) cannot be produced locally; keeper allowlist | **Selected.** Largest gap, live, feasible |
| **Phoenix Eternal** (`EtrnLz…`) | Active | Partial (IDL bundled in Surfpool) | On-chain orderbook + splines | n/a | Already deeply served by Surfpool: building here duplicates work |
| **Zeta** (`ZETAxs…`) | Last successful activity Nov 21, previous Sep 26 | Partial | | Inactive | Rejected |
| **World** (`prediCt…`) | **Active.** 1000 txs in 20 min, 98.8% success; 5,185 markets, 533 groups, 73,819 user-settings accounts | Closed, no IDL (reverse-engineered, see §6) | Operator resolves and **pushes** payouts; JanusFI maker mints sets via `split` (CPI) | Operator-only resolution and payout; maker-only `split` | **Feasible: second integration** |

### Jupiter Perps: what has to be reproduced locally

Dependency graph discovered automatically from `Pool.custodies` (37 accounts in total):

```
Perpetuals PDA ─ Pool (JLP) ─┬─ 6 Custody accounts (SOL, ETH, BTC, USDC, USDT, JupUSD)
                             │    ├─ custody token vault
                             │    ├─ mint
                             │    ├─ Doves AgPriceFeed  ← the price the program actually reads
                             │    └─ Pyth pull account (configured, not used by current keepers)
                             └─ program ELF (10,485,715 bytes) from its ProgramData account
```

What mainnet transactions show (for example liquidation
`nPFj13rP3xri6FZvPB5JWKCJoq7nYLta5DdbsHPZNNDu3rq9B61uZBkaUeSougcd1rMae9siqCWX6kfFAtRxX7w`):
every keeper transaction first runs `Doves::UpdateManyWithPythLazer`, which CPIs the Pyth Lazer
verifier (`pytd2yyk…`) against an Ed25519 precompile instruction, then `Doves::UpdateAgPrice2`, and
only then the perps instruction. Both custody price slots point at the Doves `AgPriceFeed` account.

| Operation | Requires | Local approach | Valid protocol transition? |
|---|---|---|---|
| Create position request | trader signature | real instruction | Yes |
| Fill request (`increasePosition4`, `decreasePosition4`) | **allowlisted keeper** | impersonate a keeper observed on mainnet | Yes: the same instruction a keeper sends; only the signature is skipped |
| Close request (`closePositionRequest3`) | keeper | impersonate; instruction reverse-engineered (absent from IDL) | Yes |
| Liquidate (`liquidateFullPosition4`) | **allowlisted keeper** | impersonate | Yes |
| Oracle price update | Pyth Lazer signature | **write `AgPriceFeed.price/timestamp` directly** | **No**: a synthetic input, always logged |
| Trader funding | real tokens | write a token account directly | **No**: a synthetic input, always logged |
| Admin config changes | `admin` multisig | not supported | n/a |

Protocol rules discovered by executing the real program (none of them appear in the IDL):

- `RequestUpdatedTooRecent` (6042): a keeper cannot fill in the same second the request was made.
- `PullOraclePublishTimeTooEarly` (6045): the oracle publish time must be strictly later than the
  position's last update.
- `InvalidKeeper` (6034) for fills and liquidations by anyone else.
- `InvalidPositionState` (6009) is how the program refuses a not-yet-liquidatable position.
- `closePositionRequest2` no longer exists (Anchor 101); live keepers use `closePositionRequest3`
  (discriminator `7a822112d32ca13a`, 15 accounts, layout taken from mainnet tx
  `Z2siSVfjpxA5EfWk7zLDfVFyQYQsKmpRWjyC4s7QnhcfMXeVf6RkErteJ7qEU8Y13BQTDPefAGGjb8tvr7zwzst`).

## 4. Feasibility (Phase 2 experiment)

The brief's eight-step experiment, run against Jupiter Perps instead of Drift:

| # | Step | Result |
|---|---|---|
| 1 | Start a local execution environment | LiteSVM in-process, signature verification off |
| 2 | Fork a real perp market | 37 accounts in ~300 ms with `getMultipleAccounts` (one slot per batch) |
| 3 | Load the original program and state | The 10.5 MB production ELF runs unmodified |
| 4 | Create and fund a trader | Synthetic USDC token account |
| 5 | Execute a real trade | `createIncreasePositionMarketRequest` + `increasePosition4`: a 10x SOL short at the oracle price, about 110–170k CU |
| 6 | Change market conditions | SOL oracle +2%, +5%, +8%, +9%, +9.5% |
| 7 | Trigger protocol behaviour | Refused (6009) at every step up to +9.5%; **liquidated at +10%** |
| 8 | Restore and reproduce | Restored the snapshot; the replay gave identical results, and the state hashes match |

**Independent cross-check.** For a live mainnet position (`6fcYFEPgzK8X8dfS1itrXoCCmFM51jPaBnz1s1pAkiTH`,
a 72x BTC long), the program-derived liquidation price was 46,995.8191 and the community-published
formula gave 46,995.8254 (difference under 0.0001%). The forked execution agrees with an independent
model of mainnet behaviour where the two should agree.

**A concrete on-chain use case.** In the same 2-minute window we sampled, keeper `H3dDE6K6…`
liquidated position `DqQFZixtcqF2txJp7NkhuiZp6rgoVU1ZsYEv17SwfyQ1` (a SOL short with USDC
collateral). Traders, liquidation-alert bots, vaults hedging JLP exposure, and risk dashboards all
need to know *where* such a position dies and *how* it behaves under a move. Today that means a
formula that can silently drift from the program (fee models change: the IDL already carries both
`tradeImpactFeeScalar` and a newer `priceImpactBuffer`). With Futra,
`futra perps position <address>` asks the production program directly in about a second.

## 5. What is impossible or impractical

- **Signed oracle updates.** Pyth Lazer messages are signed off-chain; the program trusts the Doves
  account those signatures produce. Any local price is therefore synthetic by construction.
- **Historical account-state replay.** Standard RPC has no "account at slot N" (`getAccountInfo`
  only serves current state). Historical replay of pool state would need archival snapshots or a
  Geyser/ledger replay pipeline. Futra implements *price-path replay on current state* and
  says so in every backtest report.
- **Historical oracle prices.** Pyth Benchmarks' history endpoint returned 404 and Hermes required
  authentication (both checked 2026-12-07). The built-in historical source is Binance klines, used
  as a labelled proxy. Rebuilding Doves history from on-chain `UpdateAgPrice2` transactions is
  possible in principle but needs an indexer.
- **Keeper rotation.** Jupiter can rotate keepers; impersonation then fails loudly with
  `InvalidKeeper` and tells the user how to set a new one.
- **Program upgrades.** Forks pin the program bytes they loaded. Snapshots keep the exact ELF, so
  old scenarios keep running against the program they were written for.

## 6. Prediction markets: World (`prediCtPZCttYMvm2W3PtxmMxLmT1dtN7riU6Cxh6tM`)

Added after the first report, when access to a Helius RPC made program-wide scans practical.

**Status:** live and busy. The 1 MB production program (no IDL, no Anchor instruction-name logs)
was reverse-engineered from mainnet transactions plus the program's own error messages.

**Model:** each binary market has YES/NO Token-2022 mints. The market account is their mint
authority and permanent delegate, and collateral is CASH (Token-2022). Users trade through DFlow,
routed into JanusFI (World's market maker), which mints complete sets with `split` via CPI. A single
operator key (`DDucv2De…`) creates markets, resolves them, and **pushes** payouts: users never
claim.

| Instruction | Discriminator | Signer | Notes |
|---|---|---|---|
| `initialize_market` | `2323bdc19b30aacb` | operator | |
| `split` / `merge` | `7cbd1b2b…` / `948dec2f…` | JanusFI maker (CPI) | direct calls by the user, operator or maker key are `Unauthorized` (6043) |
| `determine_outcome` (standalone) | `1871166631956d52` + u16 | operator | writes the outcome at market byte 184 (`10000` = YES) and a timestamp at bytes 176–181 |
| group resolve | `03aa5c6e9b8f21cc` + u16 | operator | standalone resolve on a group member fails with `MarketIsGroupMember`; membership is not visible in fields we decode, so Futra asks the program (simulated standalone resolve) |
| `redeem_outcome_for_user` | `0011a762e91c6b34` | operator | standalone markets, 16 accounts |
| group redeem | `e52225fe5bf890fe` | operator | 17 accounts; the group CASH vault is at group byte 72 |
| init / set user settings | `8e643ffe…` / `1ccbdc67…` | user | PDA `["user_settings", user]`, payout receiver at byte 41 |

Account discriminators: market `dbbed537…` (320 B), group `d1f9d03f…`, user settings `93e57838…` (113 B).

**Feasibility result (slot 478,748,602):** the live position of user `79YFdnyW…` (83.886639 YES in
market `BVuirFQM…`, group `JN7wFe9x…`) was forked and settled with the original program,
impersonating only the operator:

- Resolve YES, then group redeem: the program burned 83.886639 YES and paid **83.886639 CASH** to
  the user's configured payout receiver; the group vault fell by exactly that amount.
- Paying any other receiver is refused: `InvalidPayoutReceiver` (6025).
- Resolve NO: the outcome field becomes 0 and the user's YES position is unredeemable.

Zero synthetic account writes were needed. The only non-mainnet inputs are the operator's
signature and the outcome we chose.

**Settlement at scale (slot 478,751,297, largest live market `HcibqECN…`, 305 holders):**
resolving YES and pushing every payout paid 226 wallets 13,064.48 CASH. The vault (16,930.64 CASH)
covers all 16,930.04 winning tokens. The program refused 76 wallets (3,865.56 CASH):
`InsufficientLamportsForSettlementAta` (59), `InsufficientFundsForRent` (10) and
`CouldNotInitPayoutReceiverSettlementAta` (7). Rechecked at slot 478,812,976 with the same
totals: none of the 76 refused wallets had a CASH token account before settlement, while 68 paid
wallets had none either and the program created it. Wallet SOL alone does not separate the two groups
(16 paid wallets hold 0 SOL; one refused wallet holds 0.62 SOL).

**Cause of the refusals (fork of slot 478,812,976, rent 5,080 lamports per byte; the fix
below was rerun live at slot 478,821,470).** Without a CASH account at the receiver, `redeem_outcome_for_user`
closes the user's outcome token account and funds the new CASH account (Token-2022 with the CASH
mint's extensions: 175 bytes, 1,539,240 lamports) from the recovered rent, then sends the rest to
the wallet. The program logs name the first two checks:

- `InsufficientLamportsForSettlementAta` (6020, `redeem_outcome_for_user.rs:234`): "Recovered rent
  from closing the outcome account does not cover the settlement ATA rent." All 59 outcome
  accounts hold exactly 1,513,840 lamports, the minimum for their 170 bytes; the 68 wallets the program
  paid by creating the account had 1,539,240 to 2,108,880.
- `CouldNotInitPayoutReceiverSettlementAta` (6016, line 189): "payout_receiver_settlement_ata does
  not exist and cannot be created without closing the outcome account." In all 7 cases the outcome
  account's close authority is the wallet, not the market.
- `InsufficientFundsForRent` is the runtime's, not the program's: the 10 wallets hold 0 lamports and
  the leftover (348k to 570k lamports) would leave them below the 650,240-lamport minimum for an
  account.

This rule reproduces the program's verdict for all 302 winning wallets
(`test/integration/world.test.ts`). Creating the receivers' CASH accounts before settlement makes
the program pay all 302 (`futra world settle --create-cash-accounts`); for the 76 refused wallets
that is 1,539,240 lamports each, 0.11698224 SOL in total. 274 of those holders have no user-settings
account; the program pays them without one (no settings were created). If NO wins, the whole NO
side is held by the market maker, which World does not push.

Corrections to the first notes: the u64 at market byte 192 is *not* a group flag, and group
member slots are not at a fixed stride in every group version (Futra matches the raw
address).

**Buying:** reproduced through World's market maker; see section 7.

Also noted: some World transactions use Solana's **v1 transaction format**, which
`@solana/web3.js` v1 cannot decode (`Transaction version (1) is not supported`). Scans used raw
RPC.

## 7. World's market maker: JanusFI (`JanusXpm3gsW3c9ErNoUgHppL8dGLvZKB7uekkJEYFP`)

Mapped in December 2026 from mainnet transactions and by executing the program on a fork; JanusFI
publishes no IDL.

**Two programs.** Users buy through DFlow (`DF1ow4ts…`), which routes to one of JanusFI's makers.
`2DNbzPoc…` quotes only short-lived crypto "Up" markets (1,507 of the 5,000 largest open markets,
under 1% of their YES supply), with a per-market `PREDMKT` account (2,048 bytes, market at offset 48)
whose quotes its updater key rewrites in batches (instruction 15). `JanusXpm…` quotes the event
markets, including the largest. Futra runs `JanusXpm…`.

**Accounts.** One maker state per market (451 bytes, discriminator byte `02`): the maker's config at
offset 1, the market at 65, the price oracle at 97. Configs (`01…`, 400 bytes) own the maker's token
accounts; the largest holds about 4.3M CASH and is shared by many markets, smaller ones hold under
10k. The oracle is owned by `orafZ4Bd…` (112 bytes): slot at 8, a nanosecond timestamp at 16, and the
fair price of YES in millionths at 56. Probing every field on a fork: the ask follows field 56 plus a
spread (u16 at 72) and a size term (64); 24 to 48 barely move it.

**Trade instruction (7), 19 accounts:**

| # | Account | | # | Account |
|---|---|---|---|---|
| 0 | trader (signer) | | 10 | NO mint |
| 1 | maker config | | 11 | trader's CASH |
| 2 | maker state | | 12 | trader's YES or NO |
| 3 | oracle | | 13 | DFlow's CASH account `HWaTfEwD…` |
| 4 | market | | 14, 16 | Token-2022 |
| 5–7 | config's YES, NO, CASH | | 15 | market (or group) vault |
| 8 | CASH mint | | 17 | World `prediCt` |
| 9 | YES mint | | 18 | DFlow's router authority `8xeaWCsJ…` (signer) |

Data: `[7, side (0 YES, 1 NO), direction (0 buy, 1 sell), u64 amount, 0]`, the amount in CASH for a
buy and in tokens for a sell. Without account 18 as a signer the program fails with
`missing required signature`; with it, any wallet can trade as itself.

**What a trade does.** Buying YES: the trader's CASH goes to the maker, the maker CPIs World's
`split` for the tokens bought (paying the rest of each set from its own CASH), sends YES to the
trader and keeps the NO; it also pays DFlow a fee. Selling YES CPIs `merge` and pays from the vault.
Buying NO comes from the maker's NO inventory. Error codes seen (no names are published):

| Code | When |
|---|---|
| 6201 | that side or direction is not offered on this market (e.g. buying YES back on Albon) |
| 6300, 6303 | trading refused on a smaller config's markets |
| 6306 | the maker's NO in the market would exceed 100,000 (Albon); partial fills come first |

A stale oracle makes the maker quote 1.00, so Futra re-stamps it at the fork's clock before every
trade, as the quoter does on mainnet.
