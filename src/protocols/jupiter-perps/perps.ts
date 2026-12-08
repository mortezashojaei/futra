import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
  NATIVE_MINT,
  TOKEN_PROGRAM_ID,
} from '@solana/spl-token';
import { type Keypair, type PublicKey, SystemProgram } from '@solana/web3.js';
import bs58 from 'bs58';
import { type AddressLike, toPublicKey } from '../../core/address.js';
import { fromBaseUnits, toBaseUnits } from '../../core/amount.js';
import { FutraError, TransactionFailedError } from '../../core/errors.js';
import type { Fork } from '../../core/fork.js';
import type { SuccessfulTransaction, TransactionResult } from '../../core/transaction.js';
import {
  EVENT_AUTHORITY,
  JLP_POOL,
  KNOWN_KEEPERS,
  KNOWN_MINTS,
  PERPETUALS,
  PROGRAM_ID,
  positionAddress,
  positionRequestAddress,
  type Side,
  TRANSFER_AUTHORITY,
  USD_DECIMALS,
} from './constants.js';
import { DovesOracle } from './oracle.js';
import {
  accountDiscriminator,
  type CustodyAccount,
  decodeAccount,
  IDL,
  instruction,
  type PoolAccount,
  type PositionAccount,
  sideArg,
  toBigInt,
  u64,
} from './program.js';

export interface JupiterPerpsOptions {
  /** Pool to load. Default: the JLP pool. */
  pool?: AddressLike;
  /** Keeper to impersonate for fills and liquidations. Default: `FUTRA_JUPITER_KEEPER`, then a known keeper. */
  keeper?: AddressLike;
}

export interface Custody {
  symbol: string;
  address: PublicKey;
  mint: PublicKey;
  decimals: number;
  isStable: boolean;
  /** Pool vault holding this custody's tokens. */
  tokenAccount: PublicKey;
  oracle: DovesOracle;
}

export interface Market {
  symbol: string;
  price: number;
  isStable: boolean;
  /** Accepts new positions (a non-stable custody with increases enabled). */
  tradable: boolean;
  custody: PublicKey;
}

export interface Trader {
  name: string;
  keypair: Keypair;
  publicKey: PublicKey;
}

export interface Position {
  address: PublicKey;
  owner: PublicKey;
  market: string;
  collateralToken: string;
  side: Side;
  /** False once the program has closed or liquidated it (size zero). */
  open: boolean;
  sizeUsd: number;
  collateralUsd: number;
  entryPrice: number;
  realisedPnlUsd: number;
  /** Unix seconds. */
  openTime: number;
  updateTime: number;
}

export interface OpenPositionParams {
  market: string;
  side: Side;
  /** Notional in USD. */
  sizeUsd: number;
  /** Collateral in tokens: the market asset for longs, a stablecoin for shorts. */
  collateral: number;
  /** Stablecoin posted as short collateral. Default USDC. */
  collateralToken?: string;
  /** Maximum accepted price deviation from the oracle, as a fraction. Default 0.02. */
  slippage?: number;
}

export interface OpenPositionResult {
  position: PublicKey;
  request: SuccessfulTransaction;
  fill: SuccessfulTransaction;
}

export interface ClosePositionOptions {
  /** Reduce by this notional; omit to close the entire position. */
  sizeUsd?: number;
  slippage?: number;
}

export interface CloseQuote {
  /** Tokens the owner's wallet would receive, in the collateral asset. */
  received: number;
  receivedToken: string;
  /** `received` at the collateral's oracle price. */
  receivedUsd: number;
}

export interface ClosePositionResult {
  request: SuccessfulTransaction;
  fill: SuccessfulTransaction;
  /** Net change of the trader's wallet in the collateral asset (native SOL included for SOL). */
  received: number;
  receivedToken: string;
}

const DEFAULT_SLIPPAGE = 0.02;
const TRADER_LAMPORTS = 10n * 1_000_000_000n;

/**
 * Jupiter Perpetuals running from its original mainnet program inside a `Fork`.
 *
 * State changes go through the program's own instructions, in the same two-step flow mainnet
 * uses: the trader signs a request, then a keeper (impersonated) fills it. The synthetic inputs
 * are oracle prices, the balances given to local traders, and the keeper's signature, and all
 * three are logged.
 */
/**
 * The longest clock jump over which the program can accrue borrow interest for every position: on
 * a fork nobody else trades, USDC-collateral shorts overflow beyond about 33 days.
 */
export const MAX_FEE_HORIZON = 30 * 86_400;

/**
 * A liquidation probe that fails with `MathOverflow` says nothing about the position's safety:
 * the program could not accrue the pending borrow interest in one step. Throw instead of letting a
 * caller read it as "not liquidatable".
 */
function throwIfBorrowOverflow(result: TransactionResult, seconds?: number): void {
  if (result.ok || result.error.name !== 'MathOverflow') return;
  throw new FutraError(
    seconds === undefined
      ? 'Jupiter Perps overflows (MathOverflow) accruing the borrow interest pending since the last trade on the fork in one step; advance the clock less (about 33 days is the limit)'
      : `Jupiter Perps overflows (MathOverflow) accruing ${(seconds / 86_400).toFixed(1)} days of borrow interest in one step; use a shorter horizon`,
  );
}

export class JupiterPerps {
  readonly pool: PublicKey;
  /** Signer impersonated for fills and liquidations. */
  keeper: PublicKey;
  readonly #custodies = new Map<string, Custody>();
  #requestCounter = 1n;

  private constructor(
    readonly fork: Fork,
    options: JupiterPerpsOptions,
  ) {
    this.pool = toPublicKey(options.pool ?? JLP_POOL);
    const configured = options.keeper ?? process.env.FUTRA_JUPITER_KEEPER;
    this.keeper = configured ? toPublicKey(configured) : (KNOWN_KEEPERS[0] as PublicKey);
    fork.errors.register(PROGRAM_ID.toBase58(), IDL.errors);
  }

  /**
   * Load the program, pool, custodies, vaults, mints and oracles into `fork`. Only accounts the
   * fork does not already hold are fetched, so this runs offline on a restored snapshot.
   */
  static async load(fork: Fork, options: JupiterPerpsOptions = {}): Promise<JupiterPerps> {
    const perps = new JupiterPerps(fork, options);
    await fork.fetchProgram(PROGRAM_ID);
    await fork.fetch([PERPETUALS, perps.pool, EVENT_AUTHORITY]);
    const { custodies } = perps.#decode<PoolAccount>('Pool', perps.pool);
    await fork.fetch(custodies);
    await fork.fetch(
      custodies.flatMap((c) => {
        const d = perps.#decode<CustodyAccount>('Custody', c);
        return [d.tokenAccount, d.mint, d.dovesAgOracle, d.oracle.oracleAccount];
      }),
    );
    perps.#indexCustodies(custodies);
    perps.refreshOracles();
    return perps;
  }

  #indexCustodies(custodies: PublicKey[]): void {
    for (const address of custodies) {
      const d = this.#decode<CustodyAccount>('Custody', address);
      const symbol = KNOWN_MINTS[d.mint.toBase58()] ?? d.mint.toBase58().slice(0, 6);
      this.#custodies.set(symbol, {
        symbol,
        address,
        mint: d.mint,
        decimals: d.decimals,
        isStable: d.isStable,
        tokenAccount: d.tokenAccount,
        oracle: new DovesOracle(this.fork, d.dovesAgOracle, symbol),
      });
    }
  }

  #decode<T>(name: 'Pool' | 'Custody' | 'Position', address: PublicKey): T {
    return decodeAccount<T>(name, this.fork.requireAccount(address).data);
  }

  /** Decode one of the program's accounts in the fork with the IDL (`Pool`, `Custody`, `Position`). */
  decode(name: 'Pool' | 'Custody' | 'Position', address: AddressLike): Record<string, unknown> {
    return this.#decode(name, toPublicKey(address));
  }

  // ------------------------------------------------------------------ markets and prices

  custodies(): Custody[] {
    return [...this.#custodies.values()];
  }

  custody(symbol: string): Custody {
    const custody = this.#custodies.get(symbol) ?? this.#custodies.get(symbol.toUpperCase());
    if (!custody) {
      throw new FutraError(`unknown token ${symbol}; this pool has ${[...this.#custodies.keys()].join(', ')}`);
    }
    return custody;
  }

  markets(): Market[] {
    return this.custodies().map((c) => ({
      symbol: c.symbol,
      price: c.oracle.read().price,
      isStable: c.isStable,
      tradable: !c.isStable && this.#decode<CustodyAccount>('Custody', c.address).permissions.allowIncreasePosition,
      custody: c.address,
    }));
  }

  /** Oracle price the program will use. */
  price(symbol: string): number {
    return this.custody(symbol).oracle.read().price;
  }

  /** Publish an oracle price (a synthetic input) and keep every other feed fresh. */
  setPrice(symbol: string, price: number): void {
    this.custody(symbol).oracle.write(price, this.fork.now());
    this.refreshOracles();
  }

  /**
   * Re-publish every oracle at the current fork time, keeping prices. Mainnet keepers post a fresh
   * price with every fill, and the program rejects prices older than the custody's maximum age.
   */
  refreshOracles(): void {
    const now = this.fork.now();
    for (const custody of this.#custodies.values()) custody.oracle.refresh(now);
  }

  /** Move time forward with fresh oracles. Borrow fees accrue inside the program. */
  advance(seconds: number): void {
    this.fork.advance(seconds);
    this.refreshOracles();
  }

  // ------------------------------------------------------------------ pool

  /**
   * The pool's value in USD as the program computes it (`getAssetsUnderManagement2`): its tokens
   * at oracle prices, adjusted for traders' unrealised profit and loss. This is what JLP is worth
   * in total, so its change is what trading did to liquidity providers. Changes nothing.
   */
  poolValueUsd(): number {
    const custodies = this.custodies();
    const ix = instruction(
      'getAssetsUnderManagement2',
      { perpetuals: PERPETUALS, pool: this.pool },
      { params: { mode: null } },
    );
    // The program reads every custody, then every custody's price feed, from the remaining accounts.
    for (const pubkey of [...custodies.map((c) => c.address), ...custodies.map((c) => c.oracle.address)]) {
      ix.keys.push({ pubkey, isSigner: false, isWritable: false });
    }
    const result = this.fork.simulate([ix]);
    if (!result.ok) throw new TransactionFailedError(result, 'pool value');
    const data = Buffer.from(result.returnData);
    const value = data.readBigUInt64LE(0) + (data.readBigUInt64LE(8) << 64n);
    return fromBaseUnits(value, USD_DECIMALS);
  }

  /** The fraction of a custody's tokens locked to back open positions (0 when it holds none). */
  utilisation(symbol: string): number {
    const { assets } = this.#decode<CustodyAccount>('Custody', this.custody(symbol).address);
    const owned = toBigInt(assets.owned);
    return owned === 0n ? 0 : Number((toBigInt(assets.locked) * 1_000_000n) / owned) / 1_000_000;
  }

  // ------------------------------------------------------------------ traders

  /** A local trader with a deterministic address, funded synthetically, e.g. `{ USDC: 1000 }`. */
  createTrader(name: string, balances: Readonly<Record<string, number>> = {}): Trader {
    const keypair = this.fork.wallet(`trader:${name}`);
    const trader = { name, keypair, publicKey: keypair.publicKey };
    this.fork.airdrop(trader.publicKey, TRADER_LAMPORTS);
    for (const [symbol, amount] of Object.entries(balances)) this.fund(trader, symbol, amount);
    return trader;
  }

  /** Add `amount` tokens to a trader's wallet (synthetic). */
  fund(trader: Trader, symbol: string, amount: number): void {
    const { mint, decimals } = this.custody(symbol);
    const current = this.fork.tokenBalance(getAssociatedTokenAddressSync(mint, trader.publicKey));
    this.fork.setTokenBalance(trader.publicKey, mint, current + toBaseUnits(amount, decimals));
  }

  /** Token balance of a wallet's associated token account. */
  balance(owner: Trader | AddressLike, symbol: string): number {
    const { mint, decimals } = this.custody(symbol);
    const key = isTrader(owner) ? owner.publicKey : toPublicKey(owner);
    return fromBaseUnits(this.fork.tokenBalance(getAssociatedTokenAddressSync(mint, key, true)), decimals);
  }

  // ------------------------------------------------------------------ positions

  positionAddress(owner: AddressLike, market: string, side: Side, collateralToken = 'USDC'): PublicKey {
    const custody = this.custody(market);
    const collateral = side === 'long' ? custody : this.custody(collateralToken);
    return positionAddress(toPublicKey(owner), this.pool, custody.address, collateral.address, side);
  }

  /**
   * Open or increase a position the way mainnet does: the trader signs
   * `createIncreasePositionMarketRequest`, then one second later the keeper fills it with
   * `increasePosition4` at the oracle price and closes the request. Atomic: if the fill fails,
   * the request is undone too and the error is thrown.
   */
  openPosition(trader: Trader, params: OpenPositionParams): OpenPositionResult {
    const custody = this.custody(params.market);
    const collateral = params.side === 'long' ? custody : this.custody(params.collateralToken ?? 'USDC');
    const position = positionAddress(trader.publicKey, this.pool, custody.address, collateral.address, params.side);
    const counter = this.#requestCounter++;
    const positionRequest = positionRequestAddress(position, counter, 'increase');
    const positionRequestAta = getAssociatedTokenAddressSync(collateral.mint, positionRequest, true);
    const price = this.price(params.market);
    const slippage = params.slippage ?? DEFAULT_SLIPPAGE;
    const limit = params.side === 'long' ? price * (1 + slippage) : price * (1 - slippage);

    return this.fork.atomic(() => {
      const request = this.fork.send(
        [
          instruction(
            'createIncreasePositionMarketRequest',
            {
              owner: trader.publicKey,
              fundingAccount: getAssociatedTokenAddressSync(collateral.mint, trader.publicKey),
              perpetuals: PERPETUALS,
              pool: this.pool,
              position,
              positionRequest,
              positionRequestAta,
              custody: custody.address,
              collateralCustody: collateral.address,
              inputMint: collateral.mint,
              tokenProgram: TOKEN_PROGRAM_ID,
              associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
              systemProgram: SystemProgram.programId,
              eventAuthority: EVENT_AUTHORITY,
              program: PROGRAM_ID,
            },
            {
              params: {
                sizeUsdDelta: u64(toBaseUnits(params.sizeUsd, USD_DECIMALS)),
                collateralTokenDelta: u64(toBaseUnits(params.collateral, collateral.decimals)),
                side: sideArg(params.side),
                priceSlippage: u64(toBaseUnits(limit, USD_DECIMALS)),
                jupiterMinimumOut: null,
                counter: u64(counter),
              },
            },
          ),
        ],
        { signers: [trader.keypair] },
      );
      this.advance(1); // the program refuses to fill a request in the second it was created
      const fill = this.#keeperSend('fill the increase request', [
        instruction(
          'increasePosition4',
          {
            keeper: this.keeper,
            perpetuals: PERPETUALS,
            pool: this.pool,
            positionRequest,
            positionRequestAta,
            position,
            ...this.#oracleAccounts(custody, collateral),
            tokenProgram: TOKEN_PROGRAM_ID,
            eventAuthority: EVENT_AUTHORITY,
            program: PROGRAM_ID,
          },
          { params: {} },
        ),
        this.#closeRequest(trader.publicKey, positionRequest, positionRequestAta, position, collateral),
      ]);
      return { position, request, fill };
    });
  }

  /**
   * Close or reduce a position: the trader signs `createDecreasePositionMarketRequest`, the keeper
   * fills it with `decreasePosition4`, then `closePositionRequest3` forwards the proceeds to the
   * trader. Atomic, like `openPosition`.
   */
  closePosition(trader: Trader, position: AddressLike, options: ClosePositionOptions = {}): ClosePositionResult {
    const address = toPublicKey(position);
    if (!this.position(address).owner.equals(trader.publicKey))
      throw new FutraError(`position ${address.toBase58()} is not ${trader.name}'s`);
    return this.#close(address, trader.publicKey, { signers: [trader.keypair] }, options);
  }

  /**
   * What closing the entire position now would pay its owner, as the program computes it: the
   * owner's signature is impersonated and the request-and-keeper close runs in a sandbox, so the
   * fork is unchanged afterwards. Copies the owner's wallet and token account from mainnet first.
   * Fees and price impact are the program's; the fill is at the current oracle price.
   */
  async fetchCloseQuote(position: AddressLike): Promise<CloseQuote> {
    await this.fetchOwnerAccounts([position]);
    return this.closeQuote(position);
  }

  /**
   * Copies, in batched calls, the owner wallet and collateral token account of each open position,
   * which `closeQuote` uses.
   */
  async fetchOwnerAccounts(positions: readonly AddressLike[]): Promise<void> {
    const accounts = positions.flatMap((position) => {
      const state = this.position(position);
      if (!state.open) return [];
      const { mint } = this.custody(state.collateralToken);
      return [state.owner, getAssociatedTokenAddressSync(mint, state.owner)];
    });
    await this.fork.fetch(accounts);
  }

  /**
   * `fetchCloseQuote` on the accounts already in the fork: call `fetchOwnerAccounts` first to use
   * the owner's mainnet wallet and token account.
   */
  closeQuote(position: AddressLike): CloseQuote {
    const address = toPublicKey(position);
    const state = this.position(address);
    if (!state.open) throw new FutraError(`position ${address.toBase58()} is not open`);
    const { mint, symbol } = this.custody(state.collateralToken);
    const ata = getAssociatedTokenAddressSync(mint, state.owner);
    return this.fork.sandbox(() => {
      // Lamports for the request account's rent, and the receiving token account if it is missing,
      // so neither cost is counted against the payout.
      this.fork.airdrop(state.owner, TRADER_LAMPORTS);
      this.fork.setTokenBalance(state.owner, mint, this.fork.tokenBalance(ata));
      const { received } = this.#close(address, state.owner, { impersonate: [state.owner] });
      const priceUsd = this.price(symbol);
      return { received, receivedToken: symbol, receivedUsd: received * priceUsd };
    });
  }

  #close(
    address: PublicKey,
    owner: PublicKey,
    signing: { signers: Keypair[] } | { impersonate: PublicKey[] },
    options: ClosePositionOptions = {},
  ): ClosePositionResult {
    const state = this.position(address);
    if (!state.open) throw new FutraError(`position ${address.toBase58()} is not open`);
    const custody = this.custody(state.market);
    const collateral = this.custody(state.collateralToken);
    const counter = this.#requestCounter++;
    const positionRequest = positionRequestAddress(address, counter, 'decrease');
    const positionRequestAta = getAssociatedTokenAddressSync(collateral.mint, positionRequest, true);
    const receivingAccount = getAssociatedTokenAddressSync(collateral.mint, owner);
    const entire = options.sizeUsd === undefined || options.sizeUsd >= state.sizeUsd;
    const slippage = options.slippage ?? DEFAULT_SLIPPAGE;
    const price = this.price(state.market);
    const limit = state.side === 'long' ? price * (1 - slippage) : price * (1 + slippage);
    const isNative = collateral.mint.equals(NATIVE_MINT);
    const wallet = () =>
      this.fork.tokenBalance(receivingAccount) + (isNative ? (this.fork.getAccount(owner)?.lamports ?? 0n) : 0n);

    return this.fork.atomic(() => {
      const before = wallet();
      const request = this.fork.send(
        [
          createAssociatedTokenAccountIdempotentInstruction(owner, receivingAccount, owner, collateral.mint),
          instruction(
            'createDecreasePositionMarketRequest',
            {
              owner,
              receivingAccount,
              perpetuals: PERPETUALS,
              pool: this.pool,
              position: address,
              positionRequest,
              positionRequestAta,
              custody: custody.address,
              collateralCustody: collateral.address,
              desiredMint: collateral.mint,
              tokenProgram: TOKEN_PROGRAM_ID,
              associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
              systemProgram: SystemProgram.programId,
              eventAuthority: EVENT_AUTHORITY,
              program: PROGRAM_ID,
            },
            {
              params: {
                collateralUsdDelta: u64(0n),
                sizeUsdDelta: u64(entire ? 0n : toBaseUnits(options.sizeUsd ?? 0, USD_DECIMALS)),
                priceSlippage: u64(toBaseUnits(limit, USD_DECIMALS)),
                jupiterMinimumOut: null,
                entirePosition: entire,
                counter: u64(counter),
              },
            },
          ),
        ],
        signing,
      );
      this.advance(1);
      const fill = this.#keeperSend('fill the decrease request', [
        instruction(
          'decreasePosition4',
          {
            keeper: this.keeper,
            owner,
            transferAuthority: TRANSFER_AUTHORITY,
            perpetuals: PERPETUALS,
            pool: this.pool,
            positionRequest,
            positionRequestAta,
            position: address,
            ...this.#oracleAccounts(custody, collateral),
            tokenProgram: TOKEN_PROGRAM_ID,
            eventAuthority: EVENT_AUTHORITY,
            program: PROGRAM_ID,
          },
          { params: {} },
        ),
        this.#closeRequest(owner, positionRequest, positionRequestAta, address, collateral, receivingAccount),
      ]);
      const received = fromBaseUnits(wallet() - before, collateral.decimals);
      return { request, fill, received, receivedToken: collateral.symbol };
    });
  }

  /**
   * Ask the program to liquidate. A refusal is returned (`ok: false`), not thrown. If the position
   * was updated in the current second, the clock first moves forward so the oracle publish time
   * is newer than the position, as it always is by the time a mainnet keeper acts.
   */
  liquidate(position: AddressLike, { signer }: { signer?: AddressLike } = {}): TransactionResult {
    const address = toPublicKey(position);
    const as = signer ? toPublicKey(signer) : this.keeper;
    this.#ensureFreshPrice(address);
    return this.fork.send([this.#liquidateInstruction(address, as)], { impersonate: [as], allowFailure: true });
  }

  /** Whether the program would liquidate the position now. Changes nothing. */
  isLiquidatable(position: AddressLike): boolean {
    const address = toPublicKey(position);
    return this.fork.sandbox(() => {
      this.#ensureFreshPrice(address);
      return this.fork.simulate([this.#liquidateInstruction(address, this.keeper)], { impersonate: [this.keeper] }).ok;
    });
  }

  /**
   * The oracle price at which the program starts accepting liquidation, found by bisection over
   * simulated `liquidateFullPosition4` calls at the current fork time. The program decides at each
   * probe, so fees, accrued borrow interest and its own rounding are all included. Changes nothing.
   *
   * @returns the price, or `null` if the position is closed or cannot be liquidated at any price the
   *   oracle can hold.
   * @throws FutraError if the program overflows accruing the pending borrow interest (see
   *   {@link MAX_FEE_HORIZON}).
   */
  liquidationPrice(position: AddressLike, { tolerance = 1e-4 }: { tolerance?: number } = {}): number | null {
    const address = toPublicKey(position);
    const state = this.position(address);
    if (!state.open) return null;
    const { oracle } = this.custody(state.market);
    return this.fork.sandbox(() => {
      this.#ensureFreshPrice(address);
      const ix = this.#liquidateInstruction(address, this.keeper);
      const now = this.fork.now();
      const simulateAt = (price: number) => {
        oracle.write(price, now);
        return this.fork.simulate([ix], { impersonate: [this.keeper] });
      };
      const liquidatableAt = (price: number) => simulateAt(price).ok;
      const start = oracle.read().price;
      const first = simulateAt(start);
      if (first.ok) return start;
      throwIfBorrowOverflow(first);
      // Search away from the current price; a short's search stops where the oracle field runs out.
      const step = state.side === 'long' ? 0.5 : 2;
      const ceiling = oracle.maxPrice();
      let safe = start;
      let unsafe = Math.min(start * step, ceiling);
      for (let i = 0; i < 40 && unsafe !== safe && !liquidatableAt(unsafe); i++) {
        safe = unsafe;
        unsafe = Math.min(unsafe * step, ceiling);
      }
      if (unsafe === safe || !liquidatableAt(unsafe)) return null;
      while (Math.abs(unsafe - safe) / start > tolerance) {
        const mid = (unsafe + safe) / 2;
        if (liquidatableAt(mid)) unsafe = mid;
        else safe = mid;
      }
      return unsafe;
    });
  }

  /**
   * How long until borrow fees alone make the program accept liquidation, if every oracle price
   * stays where it is now. Found by bisection over time: each probe advances the clock, re-publishes
   * the current prices and simulates `liquidateFullPosition4`. Changes nothing.
   *
   * Nobody else trades on the fork, so the program accrues borrow interest over the whole gap in one
   * step. For USDC-collateral shorts its arithmetic overflows (`MathOverflow`) on gaps beyond about
   * 33 days, so `within` defaults to 30 days, and an overflowing probe throws instead of reading as
   * "not liquidatable".
   *
   * @returns seconds from now (0 if liquidatable already, otherwise rounded up to `resolution`), or
   *   `null` if the position is closed or survives `within` seconds.
   */
  secondsToLiquidation(
    position: AddressLike,
    { within = MAX_FEE_HORIZON, resolution = 3_600 }: { within?: number; resolution?: number } = {},
  ): number | null {
    const address = toPublicKey(position);
    if (!this.position(address).open) return null;
    const liquidatableAfter = (seconds: number) =>
      this.fork.sandbox(() => {
        this.advance(seconds);
        this.refreshOracles();
        this.#ensureFreshPrice(address);
        const result = this.fork.simulate([this.#liquidateInstruction(address, this.keeper)], {
          impersonate: [this.keeper],
        });
        throwIfBorrowOverflow(result, seconds);
        return result.ok;
      });
    if (liquidatableAfter(0)) return 0;
    if (!liquidatableAfter(within)) return null;
    let safe = 0;
    let unsafe = within;
    while (unsafe - safe > resolution) {
      const mid = Math.floor((safe + unsafe) / 2);
      if (liquidatableAfter(mid)) unsafe = mid;
      else safe = mid;
    }
    return unsafe;
  }

  /** A position in the fork. */
  position(address: AddressLike): Position {
    const key = toPublicKey(address);
    if (!isPoolPosition(this.fork.requireAccount(key), this.pool)) {
      throw new FutraError(`${key.toBase58()} is not a Jupiter Perps position in this pool`);
    }
    const d = this.#decode<PositionAccount>('Position', key);
    const symbol = (custody: PublicKey) =>
      this.custodies().find((c) => c.address.equals(custody))?.symbol ?? custody.toBase58();
    const sizeUsd = fromBaseUnits(toBigInt(d.sizeUsd), USD_DECIMALS);
    return {
      address: key,
      owner: d.owner,
      market: symbol(d.custody),
      collateralToken: symbol(d.collateralCustody),
      side: d.side.long ? 'long' : 'short',
      open: sizeUsd > 0,
      sizeUsd,
      collateralUsd: fromBaseUnits(toBigInt(d.collateralUsd), USD_DECIMALS),
      entryPrice: fromBaseUnits(toBigInt(d.price), USD_DECIMALS),
      realisedPnlUsd: fromBaseUnits(BigInt.asIntN(64, toBigInt(d.realisedPnlUsd)), USD_DECIMALS),
      openTime: Number(toBigInt(d.openTime)),
      updateTime: Number(toBigInt(d.updateTime)),
    };
  }

  /** Copy a live mainnet position into the fork. */
  async fetchPosition(address: AddressLike): Promise<Position> {
    await this.fork.fetch([address]);
    this.fork.requireAccount(address, 'not found on mainnet');
    return this.position(address);
  }

  /**
   * Every position account a wallet has in this pool on mainnet, copied into the fork. Includes
   * closed ones (`open: false`); the program keeps position accounts after they close. Needs an
   * RPC that serves `getProgramAccounts`.
   */
  async fetchPositions(owner: AddressLike): Promise<Position[]> {
    const accounts = await this.fork.query((rpc) =>
      rpc.getProgramAccounts(PROGRAM_ID, {
        dataSlice: { offset: 0, length: 0 },
        filters: [
          { memcmp: { offset: 0, bytes: bs58.encode(accountDiscriminator('Position')) } },
          { memcmp: { offset: 8, bytes: toPublicKey(owner).toBase58() } },
          { memcmp: { offset: 40, bytes: this.pool.toBase58() } },
        ],
      }),
    );
    const addresses = accounts.map((a) => a.pubkey);
    await this.fork.fetch(addresses, { refresh: true });
    return addresses.map((a) => this.position(a)).sort((a, b) => b.sizeUsd - a.sizeUsd);
  }

  /**
   * Position accounts of this pool touched by its most recent mainnet transactions, copied into
   * the fork. Includes closed ones (`open: false`). Works on the public endpoint: it reads recent
   * signatures and transactions instead of calling `getProgramAccounts`. Transactions the RPC will
   * not serve (rate limits) are skipped and counted in `unread`.
   */
  async fetchRecentPositions({ transactions = 20 }: { transactions?: number } = {}): Promise<RecentPositions> {
    const signatures = await this.fork.query((rpc) => rpc.getSignaturesForAddress(this.pool, { limit: transactions }));
    const keys = new Set<string>();
    let read = 0;
    let unread = 0;
    for (const { signature, err } of signatures) {
      if (err) continue;
      const tx = await this.fork
        .query((rpc) => rpc.getTransaction(signature, { maxSupportedTransactionVersion: 0, commitment: 'confirmed' }))
        .catch(() => null);
      if (!tx) {
        unread++;
        continue;
      }
      read++;
      const loaded = tx.meta?.loadedAddresses;
      for (const key of [
        ...tx.transaction.message.staticAccountKeys,
        ...(loaded?.writable ?? []),
        ...(loaded?.readonly ?? []),
      ])
        keys.add(key.toBase58());
    }
    const candidates = [...keys].map((k) => toPublicKey(k));
    const headers: Array<{ owner: PublicKey; data: Uint8Array } | null> = [];
    for (let i = 0; i < candidates.length; i += 100) {
      const batch = candidates.slice(i, i + 100);
      headers.push(
        ...(await this.fork.query((rpc) =>
          rpc.getMultipleAccountsInfo(batch, { dataSlice: { offset: 0, length: POSITION_HEADER_LENGTH } }),
        )),
      );
    }
    const addresses = candidates.filter((_, i) => isPoolPosition(headers[i] ?? null, this.pool));
    await this.fork.fetch(addresses, { refresh: true });
    const positions = addresses.map((a) => this.position(a)).sort((a, b) => b.sizeUsd - a.sizeUsd);
    return { positions, read, unread };
  }

  // ------------------------------------------------------------------ internals

  #oracleAccounts(custody: Custody, collateral: Custody) {
    return {
      custody: custody.address,
      custodyDovesPriceAccount: custody.oracle.address,
      custodyPythnetPriceAccount: custody.oracle.address,
      collateralCustody: collateral.address,
      collateralCustodyDovesPriceAccount: collateral.oracle.address,
      collateralCustodyPythnetPriceAccount: collateral.oracle.address,
      collateralCustodyTokenAccount: collateral.tokenAccount,
    };
  }

  #closeRequest(
    owner: PublicKey,
    positionRequest: PublicKey,
    positionRequestAta: PublicKey,
    position: PublicKey,
    collateral: Custody,
    ownerAta = getAssociatedTokenAddressSync(collateral.mint, owner),
  ) {
    return instruction('closePositionRequest3', {
      keeper: this.keeper,
      owner,
      ownerAta,
      pool: this.pool,
      positionRequest,
      positionRequestAta,
      position,
      custody: this.#decode<PositionAccount>('Position', position).custody,
      mint: collateral.mint,
      tokenProgram: TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      mintCustody: collateral.address,
      eventAuthority: EVENT_AUTHORITY,
      program: PROGRAM_ID,
    });
  }

  #liquidateInstruction(position: PublicKey, signer: PublicKey) {
    const state = this.position(position);
    return instruction(
      'liquidateFullPosition4',
      {
        signer,
        perpetuals: PERPETUALS,
        pool: this.pool,
        position,
        ...this.#oracleAccounts(this.custody(state.market), this.custody(state.collateralToken)),
        eventAuthority: EVENT_AUTHORITY,
        program: PROGRAM_ID,
      },
      { params: {} },
    );
  }

  /** The program only accepts oracle prices published after the position's last update. */
  #ensureFreshPrice(position: PublicKey): void {
    const updated = BigInt(this.position(position).updateTime);
    const now = this.fork.now();
    if (now <= updated) this.advance(Number(updated - now) + 1);
  }

  #keeperSend(action: string, instructions: Parameters<Fork['send']>[0]): SuccessfulTransaction {
    try {
      return this.fork.send(instructions, { impersonate: [this.keeper] });
    } catch (error) {
      if (error instanceof TransactionFailedError && error.result.error.name === 'InvalidKeeper') {
        throw new FutraError(
          `Jupiter Perps rejected keeper ${this.keeper.toBase58()} (InvalidKeeper) trying to ${action}. ` +
            'Keepers may have rotated: set FUTRA_JUPITER_KEEPER to the signer of a recent increasePosition4 transaction.',
          { cause: error },
        );
      }
      throw error;
    }
  }
}

function isTrader(value: Trader | AddressLike): value is Trader {
  return typeof value === 'object' && 'keypair' in value;
}

export interface RecentPositions {
  positions: Position[];
  /** Successful pool transactions read. */
  read: number;
  /** Successful pool transactions the RPC did not serve. */
  unread: number;
}

/** Discriminator (8), owner (32), pool (32): enough of a Position account to recognise it. */
const POSITION_HEADER_LENGTH = 72;

/** Whether an account (or the first 72 bytes of one) is a Jupiter Perps position in `pool`. */
export function isPoolPosition(account: { owner: PublicKey; data: Uint8Array } | null, pool: PublicKey): boolean {
  if (!account?.owner.equals(PROGRAM_ID) || account.data.length < POSITION_HEADER_LENGTH) return false;
  const data = Buffer.from(account.data);
  return data.subarray(0, 8).equals(accountDiscriminator('Position')) && data.subarray(40, 72).equals(pool.toBuffer());
}
