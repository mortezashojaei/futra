import anchor from '@coral-xyz/anchor';
import type { Idl, Program as ProgramT, BorshAccountsCoder as CoderT } from '@coral-xyz/anchor';

const { AnchorProvider, BN, BorshAccountsCoder, Program, Wallet } = anchor;
type BN = InstanceType<typeof BN>;
import { Keypair, PublicKey, SystemProgram, type TransactionInstruction } from '@solana/web3.js';
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  NATIVE_MINT,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
} from '@solana/spl-token';
import { createRequire } from 'node:module';
import { Fork, TxError, type TxResult } from '../../core/fork.js';
import { DovesAgOracle } from './oracle.js';

const require = createRequire(import.meta.url);
const IDL = require('./idl.json') as Idl & { errors: { code: number; name: string; msg: string }[] };

export const PROGRAM_ID = new PublicKey('PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu');
export const JLP_POOL = new PublicKey('5BUwFW4nRbftYTDMbgxykoFWqWHPzahFSNAaaaJtVKsq');

/**
 * Keeper wallets observed filling and liquidating positions on mainnet (December 2026).
 * The program checks its keeper allowlist internally (not in an account), so a fork can only
 * fill requests by impersonating one of these. Override with MARKETFORGE_JUP_KEEPER if rotated.
 */
export const KNOWN_KEEPERS = [
  new PublicKey('H3dDE6K6uqBp5kBKctH6w8hzpV5eAmxUiqvcdHxuE9i4'),
  new PublicKey('DFZcDnmEYNUK1khquZzx5dQYiEyjJ3N5STqaDVLZ88ZU'),
];

const KNOWN_MINTS: Record<string, string> = {
  So11111111111111111111111111111111111111112: 'SOL',
  '7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs': 'ETH',
  '3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh': 'BTC',
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 'USDC',
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 'USDT',
  JuprjznTrTSp2UFa3ZBUFgwdAmtZCq4MQCwysN55USD: 'JupUSD',
};

const USD_DECIMALS = 6;
const toUsd = (bn: BN | bigint) => Number(BigInt(bn.toString())) / 10 ** USD_DECIMALS;
const usd = (x: number) => new BN(Math.round(x * 10 ** USD_DECIMALS).toString());

export type Side = 'long' | 'short';

export interface Custody {
  symbol: string;
  address: PublicKey;
  mint: PublicKey;
  decimals: number;
  isStable: boolean;
  tokenAccount: PublicKey;
  oracle: DovesAgOracle;
}

export interface Trader {
  name: string;
  keypair: Keypair;
  publicKey: PublicKey;
}

export interface PositionState {
  address: PublicKey;
  owner: PublicKey;
  market: string;
  collateralToken: string;
  side: Side;
  /** False once the program has closed or liquidated the position (size zero). */
  open: boolean;
  sizeUsd: number;
  collateralUsd: number;
  entryPrice: number;
  realisedPnlUsd: number;
  openTime: number;
  updateTime: number;
}

export interface OpenPositionParams {
  market: string;
  side: Side;
  /** Position notional in USD. */
  sizeUsd: number;
  /** Collateral in units of the collateral token (the market asset for longs, a stablecoin for shorts). */
  collateral: number;
  /** Stablecoin used as short collateral. Default USDC. */
  collateralToken?: string;
  /** Max price deviation accepted by the program. Default 2%. */
  slippage?: number;
}

/**
 * Jupiter Perpetuals (JLP pool) running from its original mainnet program inside a Fork.
 *
 * Everything that changes protocol state goes through real program instructions. The only
 * synthetic inputs are oracle prices (Pyth Lazer-signed updates cannot be produced locally),
 * token balances given to local traders, and keeper signatures (impersonated).
 */
export class JupiterPerps {
  readonly program: ProgramT;
  readonly coder: CoderT;
  readonly perpetuals: PublicKey;
  readonly eventAuthority: PublicKey;
  readonly transferAuthority: PublicKey;
  readonly custodies = new Map<string, Custody>();
  keeper: PublicKey;
  private counter = 1n;

  private constructor(readonly fork: Fork, readonly pool: PublicKey) {
    this.coder = new BorshAccountsCoder(IDL);
    this.program = new Program(IDL, PROGRAM_ID, new AnchorProvider(fork.rpc, new Wallet(Keypair.generate()), {}));
    this.perpetuals = pda([Buffer.from('perpetuals')]);
    this.eventAuthority = pda([Buffer.from('__event_authority')]);
    this.transferAuthority = pda([Buffer.from('transfer_authority')]);
    this.keeper = process.env.MARKETFORGE_JUP_KEEPER ? new PublicKey(process.env.MARKETFORGE_JUP_KEEPER) : KNOWN_KEEPERS[0];
    fork.errors.register(IDL.errors);
  }

  /** Discover and load everything the JLP pool needs from mainnet: program, pool, custodies, vaults, oracles, mints. */
  static async fork(fork: Fork, { pool = JLP_POOL } = {}): Promise<JupiterPerps> {
    const jup = new JupiterPerps(fork, pool);
    await fork.loadProgram(PROGRAM_ID);
    const perpetuals = jup.perpetuals;
    await fork.load([perpetuals, pool]);
    const custodies = jup.decode('Pool', pool).custodies as PublicKey[];
    await fork.load(custodies);
    const deps: PublicKey[] = [];
    for (const c of custodies) {
      const d = jup.decode('Custody', c);
      deps.push(d.tokenAccount, d.mint, d.dovesAgOracle, d.oracle.oracleAccount);
    }
    await fork.load(deps);
    jup.indexCustodies();
    jup.syncOracles();
    return jup;
  }

  /** Attach to a fork restored from a snapshot that already contains the JLP accounts. */
  static attach(fork: Fork, { pool = JLP_POOL } = {}): JupiterPerps {
    const jup = new JupiterPerps(fork, pool);
    if (!fork.programs.has(PROGRAM_ID.toBase58())) throw new Error('snapshot does not contain the Jupiter Perps program');
    fork.errors.register(IDL.errors);
    jup.indexCustodies();
    return jup;
  }

  private indexCustodies() {
    this.custodies.clear();
    for (const c of this.decode('Pool', this.pool).custodies as PublicKey[]) {
      const d = this.decode('Custody', c);
      const symbol = KNOWN_MINTS[d.mint.toBase58()] ?? d.mint.toBase58().slice(0, 6);
      this.custodies.set(symbol, {
        symbol,
        address: c,
        mint: d.mint,
        decimals: d.decimals,
        isStable: d.isStable,
        tokenAccount: d.tokenAccount,
        oracle: new DovesAgOracle(this.fork, d.dovesAgOracle),
      });
    }
  }

  decode(type: string, key: PublicKey) {
    return this.coder.decode(type, this.fork.mustGetAccount(key).data);
  }

  /** Markets that accept new positions. */
  get markets(): string[] {
    return [...this.custodies.values()]
      .filter((c) => !c.isStable && this.decode('Custody', c.address).permissions.allowIncreasePosition)
      .map((c) => c.symbol);
  }

  custody(symbol: string): Custody {
    const c = this.custodies.get(symbol.toUpperCase()) ?? this.custodies.get(symbol);
    if (!c) throw new Error(`unknown custody ${symbol}; available: ${[...this.custodies.keys()].join(', ')}`);
    return c;
  }

  // ---------------------------------------------------------------- market conditions

  price(symbol: string): number {
    return this.custody(symbol).oracle.read().price;
  }

  /** Set the oracle price the program will read (synthetic input) and refresh every feed's timestamp. */
  setPrice(symbol: string, price: number) {
    if (!(price > 0)) throw new Error(`price must be positive, got ${price}`);
    this.custody(symbol).oracle.write(price, this.fork.now());
    this.syncOracles();
  }

  /**
   * Re-stamp every custody's oracle with the current fork time, keeping prices.
   * Mainnet keepers post a fresh price in the same transaction as every fill; the program rejects
   * prices older than the custody's `maxPriceAgeSec` (5s at the time of writing).
   */
  syncOracles() {
    const now = this.fork.now();
    for (const c of this.custodies.values()) {
      const { price, timestamp } = c.oracle.read();
      if (timestamp !== now) c.oracle.write(price, now);
    }
  }

  /** Advance fork time and keep oracles fresh. Borrow fees accrue inside the program as time passes. */
  advance(seconds: number) {
    this.fork.advance(seconds);
    this.syncOracles();
  }

  // ---------------------------------------------------------------- traders

  /** A deterministic local trader funded with synthetic balances, e.g. `{ USDC: 1000, SOL: 2 }`. */
  createTrader(name: string, balances: Record<string, number> = {}): Trader {
    const keypair = this.fork.keypair(`trader:${name}`);
    this.fork.airdrop(keypair.publicKey, 10);
    for (const [symbol, amount] of Object.entries(balances)) this.fund({ name, keypair, publicKey: keypair.publicKey }, symbol, amount);
    return { name, keypair, publicKey: keypair.publicKey };
  }

  fund(trader: Trader, symbol: string, amount: number) {
    const c = this.custody(symbol);
    const current = this.fork.tokenBalance(getAssociatedTokenAddressSync(c.mint, trader.publicKey));
    this.fork.setTokenBalance(trader.publicKey, c.mint, current + toBase(amount, c.decimals));
  }

  balance(trader: Trader, symbol: string): number {
    const c = this.custody(symbol);
    return Number(this.fork.tokenBalance(getAssociatedTokenAddressSync(c.mint, trader.publicKey))) / 10 ** c.decimals;
  }

  // ---------------------------------------------------------------- positions

  positionAddress(owner: PublicKey, market: string, side: Side, collateralToken = 'USDC'): PublicKey {
    const custody = this.custody(market);
    const collateral = side === 'long' ? custody : this.custody(collateralToken);
    return pda([Buffer.from('position'), owner.toBuffer(), this.pool.toBuffer(), custody.address.toBuffer(), collateral.address.toBuffer(), Buffer.from([side === 'long' ? 1 : 2])]);
  }

  private nextRequest(position: PublicKey, change: 'increase' | 'decrease') {
    const counter = new BN((this.counter++).toString());
    const positionRequest = pda([Buffer.from('position_request'), position.toBuffer(), counter.toArrayLike(Buffer, 'le', 8), Buffer.from([change === 'increase' ? 1 : 2])]);
    return { counter, positionRequest };
  }

  private oracleAccounts(custody: Custody, collateral: Custody) {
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

  /**
   * Open (or increase) a position with Jupiter's two-step flow, exactly as mainnet does it:
   * 1. the trader signs `createIncreasePositionMarketRequest` (collateral moves into escrow),
   * 2. a keeper executes `increasePosition4` at the oracle price at least one second later.
   */
  async openPosition(trader: Trader, p: OpenPositionParams): Promise<{ position: PublicKey; request: TxResult; fill: TxResult }> {
    const custody = this.custody(p.market);
    const collateral = p.side === 'long' ? custody : this.custody(p.collateralToken ?? 'USDC');
    const position = this.positionAddress(trader.publicKey, p.market, p.side, collateral.symbol);
    const { counter, positionRequest } = this.nextRequest(position, 'increase');
    const positionRequestAta = getAssociatedTokenAddressSync(collateral.mint, positionRequest, true);
    const px = this.price(p.market);
    const slip = p.slippage ?? 0.02;
    const requestIx = await this.program.methods
      .createIncreasePositionMarketRequest({
        sizeUsdDelta: usd(p.sizeUsd),
        collateralTokenDelta: new BN(toBase(p.collateral, collateral.decimals).toString()),
        side: p.side === 'long' ? { long: {} } : { short: {} },
        priceSlippage: usd(p.side === 'long' ? px * (1 + slip) : px * (1 - slip)),
        jupiterMinimumOut: null,
        counter,
      })
      .accounts({
        owner: trader.publicKey,
        fundingAccount: getAssociatedTokenAddressSync(collateral.mint, trader.publicKey),
        perpetuals: this.perpetuals,
        pool: this.pool,
        position,
        positionRequest,
        positionRequestAta,
        custody: custody.address,
        collateralCustody: collateral.address,
        inputMint: collateral.mint,
        referral: PROGRAM_ID,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        eventAuthority: this.eventAuthority,
        program: PROGRAM_ID,
      })
      .instruction();
    const request = this.fork.send([requestIx], { signers: [trader.keypair] });

    this.advance(1); // the program refuses to execute a request in the second it was created
    const fillIx = await this.program.methods
      .increasePosition4({})
      .accounts({
        keeper: this.keeper,
        perpetuals: this.perpetuals,
        pool: this.pool,
        positionRequest,
        positionRequestAta,
        position,
        ...this.oracleAccounts(custody, collateral),
        tokenProgram: TOKEN_PROGRAM_ID,
        eventAuthority: this.eventAuthority,
        program: PROGRAM_ID,
      })
      .instruction();
    const closeIx = await this.closeRequestIx(trader.publicKey, positionRequest, positionRequestAta, position, collateral.mint);
    const fill = this.keeperSend([fillIx, closeIx]);
    return { position, request, fill };
  }

  /** Close (or partially close) a position via `createDecreasePositionMarketRequest` + keeper `decreasePosition4`. */
  async closePosition(trader: Trader, position: PublicKey, { sizeUsd, slippage = 0.02 }: { sizeUsd?: number; slippage?: number } = {}) {
    const pos = this.getPosition(position);
    if (!pos.open) throw new Error(`position ${position.toBase58()} is not open`);
    const custody = this.custody(pos.market);
    const collateral = this.custody(pos.collateralToken);
    const { counter, positionRequest } = this.nextRequest(position, 'decrease');
    const receivingAccount = getAssociatedTokenAddressSync(collateral.mint, trader.publicKey);
    const positionRequestAta = getAssociatedTokenAddressSync(collateral.mint, positionRequest, true);
    const px = this.price(pos.market);
    const entire = sizeUsd === undefined || sizeUsd >= pos.sizeUsd;
    const createAta = createAssociatedTokenAccountIdempotentInstruction(trader.publicKey, receivingAccount, trader.publicKey, collateral.mint);
    const requestIx = await this.program.methods
      .createDecreasePositionMarketRequest({
        collateralUsdDelta: new BN(0),
        sizeUsdDelta: entire ? new BN(0) : usd(sizeUsd!),
        priceSlippage: usd(pos.side === 'long' ? px * (1 - slippage) : px * (1 + slippage)),
        jupiterMinimumOut: null,
        entirePosition: entire,
        counter,
      })
      .accounts({
        owner: trader.publicKey,
        receivingAccount,
        perpetuals: this.perpetuals,
        pool: this.pool,
        position,
        positionRequest,
        positionRequestAta,
        custody: custody.address,
        collateralCustody: collateral.address,
        desiredMint: collateral.mint,
        referral: PROGRAM_ID,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        eventAuthority: this.eventAuthority,
        program: PROGRAM_ID,
      })
      .instruction();
    const isNative = collateral.mint.equals(NATIVE_MINT);
    const wallet = () => this.fork.tokenBalance(receivingAccount) + (isNative ? this.fork.getAccount(trader.publicKey)?.lamports ?? 0n : 0n);
    const before = wallet();
    const request = this.fork.send([createAta, requestIx], { signers: [trader.keypair] });
    this.advance(1);
    const fillIx = await this.program.methods
      .decreasePosition4({})
      .accounts({
        keeper: this.keeper,
        owner: trader.publicKey,
        transferAuthority: this.transferAuthority,
        perpetuals: this.perpetuals,
        pool: this.pool,
        positionRequest,
        positionRequestAta,
        position,
        ...this.oracleAccounts(custody, collateral),
        tokenProgram: TOKEN_PROGRAM_ID,
        eventAuthority: this.eventAuthority,
        program: PROGRAM_ID,
      })
      .instruction();
    // Mainnet keepers follow the fill with closePositionRequest3, which forwards the escrowed
    // proceeds to the owner and closes the request accounts.
    const closeIx = await this.closeRequestIx(trader.publicKey, positionRequest, positionRequestAta, position, collateral.mint, receivingAccount);
    const fill = this.keeperSend([fillIx, closeIx]);
    // Net change of the trader's wallet in the collateral asset. For SOL the program unwraps to
    // native lamports, so lamports count too (including request account rent paid and refunded).
    const received = Number(wallet() - before) / 10 ** collateral.decimals;
    return { request, fill, received, receivedToken: collateral.symbol };
  }

  private closeRequestIx(owner: PublicKey, positionRequest: PublicKey, positionRequestAta: PublicKey, position: PublicKey, mint: PublicKey, ownerAta?: PublicKey) {
    const pos = this.decode('Position', position);
    const mintCustody = [...this.custodies.values()].find((c) => c.mint.equals(mint))!;
    return this.program.methods
      .closePositionRequest3()
      .accounts({
        custody: pos.custody,
        mintCustody: mintCustody.address,
        keeper: this.keeper,
        owner,
        ownerAta: ownerAta ?? getAssociatedTokenAddressSync(mint, owner),
        pool: this.pool,
        positionRequest,
        positionRequestAta,
        position,
        mint,
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        eventAuthority: this.eventAuthority,
        program: PROGRAM_ID,
      })
      .instruction();
  }

  private async liquidateIx(position: PublicKey, signer: PublicKey): Promise<TransactionInstruction> {
    const pos = this.getPosition(position);
    return this.program.methods
      .liquidateFullPosition4({})
      .accounts({
        signer,
        perpetuals: this.perpetuals,
        pool: this.pool,
        position,
        ...this.oracleAccounts(this.custody(pos.market), this.custody(pos.collateralToken)),
        eventAuthority: this.eventAuthority,
        program: PROGRAM_ID,
      })
      .instruction();
  }

  /** Ask the program to liquidate. Returns the result; a refusal (`ok: false`) is not thrown. */
  async liquidate(position: PublicKey, { as }: { as?: PublicKey } = {}): Promise<TxResult> {
    const signer = as ?? this.keeper;
    this.ensureFreshPrice(position);
    return this.fork.send([await this.liquidateIx(position, signer)], { impersonate: [signer], allowFailure: true });
  }

  /** Whether the program would liquidate the position right now (simulated, no state change). */
  async isLiquidatable(position: PublicKey): Promise<boolean> {
    this.ensureFreshPrice(position);
    return this.fork.simulate([await this.liquidateIx(position, this.keeper)], { impersonate: [this.keeper] }).ok;
  }

  /**
   * The oracle price at which the program itself starts accepting liquidation, found by bisection
   * over simulated `liquidateFullPosition4` calls at the current fork time. Not a formula: fees,
   * borrow interest and the program's own rounding are all included because the program decides.
   */
  async findLiquidationPrice(position: PublicKey, { tolerance = 1e-4 }: { tolerance?: number } = {}): Promise<number | null> {
    const pos = this.getPosition(position);
    if (!pos.open) return null;
    this.ensureFreshPrice(position);
    const custody = this.custody(pos.market);
    const ix = await this.liquidateIx(position, this.keeper);
    const px0 = this.price(pos.market);
    const probe = (price: number) =>
      this.fork.withRollback([custody.oracle.address], () => {
        custody.oracle.write(price, this.fork.now());
        return this.fork.simulate([ix], { impersonate: [this.keeper] }).ok;
      });
    if (probe(px0)) return px0;
    // Bracket: [safe, liquidatable] in the direction of loss.
    let safe = px0;
    let bad = pos.side === 'long' ? px0 / 2 : px0 * 2;
    for (let i = 0; i < 40 && !probe(bad); i++) {
      safe = bad;
      bad = pos.side === 'long' ? bad / 2 : bad * 2;
    }
    if (!probe(bad)) return null;
    while (Math.abs(bad - safe) / px0 > tolerance) {
      const mid = (bad + safe) / 2;
      if (probe(mid)) bad = mid;
      else safe = mid;
    }
    return bad;
  }

  /**
   * The program only accepts an oracle price published strictly after the position's last update
   * (`PullOraclePublishTimeTooEarly`). On mainnet that is always true by the time a keeper acts;
   * locally, step the clock forward one second when needed.
   */
  private ensureFreshPrice(position: PublicKey) {
    const { updateTime } = this.getPosition(position);
    if (this.fork.now() <= BigInt(updateTime)) this.advance(Number(BigInt(updateTime) - this.fork.now()) + 1);
  }

  getPosition(position: PublicKey): PositionState {
    const d = this.decode('Position', position);
    const symbolOf = (custody: PublicKey) => [...this.custodies.values()].find((c) => c.address.equals(custody))?.symbol ?? custody.toBase58();
    const sizeUsd = toUsd(d.sizeUsd);
    return {
      address: position,
      owner: d.owner,
      market: symbolOf(d.custody),
      collateralToken: symbolOf(d.collateralCustody),
      side: 'long' in d.side ? 'long' : 'short',
      open: sizeUsd > 0,
      sizeUsd,
      collateralUsd: toUsd(d.collateralUsd),
      entryPrice: toUsd(d.price),
      realisedPnlUsd: Number(BigInt(d.realisedPnlUsd.toString())) / 1e6,
      openTime: Number(d.openTime.toString()),
      updateTime: Number(d.updateTime.toString()),
    };
  }

  /** Bring a live mainnet position into the fork, e.g. to stress-test a real user's exposure. */
  async loadPosition(position: PublicKey): Promise<PositionState> {
    await this.fork.load([position]);
    return this.getPosition(position);
  }

  private keeperSend(ixs: TransactionInstruction[]): TxResult {
    try {
      return this.fork.send(ixs, { impersonate: [this.keeper] });
    } catch (e) {
      if (e instanceof TxError && e.result.error?.name === 'InvalidKeeper') {
        throw new Error(
          `Jupiter Perps rejected keeper ${this.keeper.toBase58()} (InvalidKeeper). Keepers may have rotated: ` +
            'find the signer of a recent increasePosition4 transaction and set MARKETFORGE_JUP_KEEPER.',
        );
      }
      throw e;
    }
  }
}

function pda(seeds: Buffer[]): PublicKey {
  return PublicKey.findProgramAddressSync(seeds, PROGRAM_ID)[0];
}

function toBase(amount: number, decimals: number): bigint {
  const [i, f = ''] = amount.toFixed(decimals).split('.');
  return BigInt(i + f.padEnd(decimals, '0').slice(0, decimals));
}
