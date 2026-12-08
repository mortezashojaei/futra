import {
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
  TOKEN_2022_PROGRAM_ID,
} from '@solana/spl-token';
import { type Keypair, LAMPORTS_PER_SOL, PublicKey, TransactionInstruction } from '@solana/web3.js';
import { readPublicKey } from '../../core/address.js';
import { fromBaseUnits, toBaseUnits } from '../../core/amount.js';
import { UnsupportedError } from '../../core/errors.js';
import type { Fork } from '../../core/fork.js';
import type { TransactionResult } from '../../core/transaction.js';
import { DECIMALS, MAKER, makerTradeData, PROGRAM_ID } from './layout.js';
import type { OutcomeSide, World } from './world.js';

export interface WorldTrader {
  name: string;
  keypair: Keypair;
  publicKey: PublicKey;
}

export interface MakerTrade {
  result: TransactionResult;
  /** CASH the trader paid (negative) or received (positive). */
  cash: number;
  /** Outcome tokens the trader received (positive) or gave (negative). */
  tokens: number;
}

export interface MakerInventory {
  /** Outcome tokens the maker holds in this market. */
  YES: number;
  NO: number;
  /** The maker's CASH, shared by every market it quotes. */
  cash: number;
}

const ata = (mint: PublicKey, owner: PublicKey) =>
  getAssociatedTokenAddressSync(mint, owner, true, TOKEN_2022_PROGRAM_ID);
const toUnits = (amount: number) => toBaseUnits(amount, DECIMALS);
const toCash = (units: bigint) => fromBaseUnits(units, DECIMALS);
const TRADER_LAMPORTS = BigInt(LAMPORTS_PER_SOL);

/**
 * World's market maker (JanusFI's `JanusXpm…` program) for one market, running from its original
 * mainnet program. Users buy and sell outcome tokens from it: a buy mints complete sets through
 * World's `split` and keeps the other side, a sell burns them through `merge`, and both are priced
 * by the maker's own program around the fair price in its oracle.
 *
 * Two inputs are not mainnet's. DFlow's router authority, which co-signs every trade, is
 * impersonated. The oracle's fair price and timestamps are written directly, as the maker's quoter
 * does on mainnet, and logged as synthetic: without fresh timestamps the maker quotes 1.00.
 */
export class WorldMaker {
  private constructor(
    readonly world: World,
    readonly state: PublicKey,
    readonly config: PublicKey,
    readonly oracle: PublicKey,
  ) {}

  get fork(): Fork {
    return this.world.fork;
  }

  /**
   * Load the maker's program and accounts for `world`'s market. Its state account is found with
   * `getProgramAccounts` once and remembered in the fork's labels, so snapshots reload offline.
   *
   * @throws UnsupportedError if the maker does not quote this market.
   */
  static async load(world: World): Promise<WorldMaker> {
    const fork = world.fork;
    const market = world.market.toBase58();
    await fork.fetchProgram(MAKER.program);
    const label = `world-maker:${market}`;
    let state = fork.label(label);
    if (!state) {
      const found = await fork.query((rpc) =>
        rpc.getProgramAccounts(MAKER.program, {
          dataSlice: { offset: 0, length: 0 },
          filters: [{ dataSize: MAKER.state.size }, { memcmp: { offset: MAKER.state.market, bytes: market } }],
        }),
      );
      const first = found[0];
      if (!first) {
        throw new UnsupportedError(
          `World's market maker (JanusFI, ${MAKER.program.toBase58()}) does not quote ${market}; ` +
            'crowds can only trade markets it quotes',
        );
      }
      state = first.pubkey.toBase58();
      fork.setLabel(label, state);
    }
    await fork.fetch([state]);
    const data = fork.requireAccount(state).data;
    const config = readPublicKey(data, MAKER.state.config);
    const oracle = readPublicKey(data, MAKER.state.oracle);
    const { cashMint } = world.state();
    await fork.fetch([
      config,
      oracle,
      MAKER.routerAuthority,
      MAKER.routerCash,
      ata(world.mint('YES'), config),
      ata(world.mint('NO'), config),
      ata(cashMint, config),
    ]);
    return new WorldMaker(world, new PublicKey(state), config, oracle);
  }

  // ------------------------------------------------------------------ price

  /** The maker's fair price of YES, 0 to 1 (NO's is one minus it). */
  fairPrice(): number {
    return toCash(Buffer.from(this.fork.requireAccount(this.oracle).data).readBigUInt64LE(MAKER.oracle.fairPrice));
  }

  /** Publish a fair price for YES (a synthetic input), with fresh timestamps. */
  setFairPrice(price: number): void {
    if (!(price > 0 && price < 1)) throw new RangeError(`a fair price is between 0 and 1, got ${price}`);
    this.fork.patchAccount(this.oracle, { kind: 'maker-price', detail: String(price) }, (data) =>
      data.writeBigUInt64LE(toUnits(price), MAKER.oracle.fairPrice),
    );
    this.refresh();
  }

  /** Re-stamp the oracle at the fork's clock, keeping the price, as the maker's quoter does. */
  refresh(): void {
    const slot = this.fork.slot();
    const nanos = this.fork.now() * 1_000_000_000n;
    this.fork.patchAccount(this.oracle, { kind: 'maker-oracle-timestamp', detail: String(slot) }, (data) => {
      data.writeBigUInt64LE(slot, MAKER.oracle.slot);
      data.writeBigUInt64LE(nanos, MAKER.oracle.timestampNs);
    });
  }

  /**
   * The average price the maker's program fills at, per token: buying `side` with `cash` CASH, or
   * selling `tokens` of it. Computed by trading in a sandbox; null when the maker refuses.
   */
  quote(side: OutcomeSide, direction: 'buy' | 'sell', amount: number): number | null {
    return this.fork.sandbox(() => {
      const trader = this.createTrader(`quote:${side}:${direction}`);
      if (direction === 'buy') this.fund(trader, amount);
      else this.#giveTokens(trader, side, amount);
      const trade = direction === 'buy' ? this.buy(trader, side, amount) : this.sell(trader, side, amount);
      return trade.result.ok && trade.tokens !== 0 ? Math.abs(trade.cash / trade.tokens) : null;
    });
  }

  // ------------------------------------------------------------------ trading

  /** A local wallet with SOL for rent and token accounts for CASH, YES and NO. */
  createTrader(name: string, cash = 0): WorldTrader {
    const keypair = this.fork.wallet(`world-trader:${name}`);
    const trader = { name, keypair, publicKey: keypair.publicKey };
    this.fork.airdrop(trader.publicKey, TRADER_LAMPORTS);
    const { cashMint } = this.world.state();
    this.fork.send(
      [cashMint, this.world.mint('YES'), this.world.mint('NO')].map((mint) =>
        createAssociatedTokenAccountIdempotentInstruction(
          this.fork.payer.publicKey,
          ata(mint, trader.publicKey),
          trader.publicKey,
          mint,
          TOKEN_2022_PROGRAM_ID,
        ),
      ),
    );
    if (cash > 0) this.fund(trader, cash);
    return trader;
  }

  /** Add CASH to a trader's wallet (synthetic; CASH supply moves with it). */
  fund(trader: WorldTrader, cash: number): void {
    const { cashMint } = this.world.state();
    const account = ata(cashMint, trader.publicKey);
    this.fork.setTokenAmount(account, this.fork.tokenBalance(account) + toUnits(cash));
  }

  /** Buy `side` with `cash` CASH from the maker. The program decides the fill, or refuses. */
  buy(trader: WorldTrader, side: OutcomeSide, cash: number): MakerTrade {
    return this.#trade(trader, side, 'buy', toUnits(cash));
  }

  /** Sell `tokens` of `side` to the maker for CASH. */
  sell(trader: WorldTrader, side: OutcomeSide, tokens: number): MakerTrade {
    return this.#trade(trader, side, 'sell', toUnits(tokens));
  }

  /** A trader's CASH and outcome tokens. */
  balances(trader: WorldTrader | PublicKey): { cash: number; YES: number; NO: number } {
    const owner = trader instanceof PublicKey ? trader : trader.publicKey;
    const { cashMint } = this.world.state();
    const balance = (mint: PublicKey) => {
      const account = this.fork.getAccount(ata(mint, owner));
      return account ? toCash(this.fork.tokenBalance(ata(mint, owner))) : 0;
    };
    return { cash: balance(cashMint), YES: balance(this.world.mint('YES')), NO: balance(this.world.mint('NO')) };
  }

  /** What the maker holds: this market's outcome tokens, and its CASH across all markets. */
  inventory(): MakerInventory {
    const b = this.balances(this.config);
    return { YES: b.YES, NO: b.NO, cash: b.cash };
  }

  #trade(trader: WorldTrader, side: OutcomeSide, direction: 'buy' | 'sell', amount: bigint): MakerTrade {
    if (amount <= 0n) throw new RangeError('a trade needs a positive amount');
    const state = this.world.state();
    const YES = this.world.mint('YES');
    const NO = this.world.mint('NO');
    const token = side === 'YES' ? YES : NO;
    const me = trader.publicKey;
    const keys: [PublicKey, boolean, boolean][] = [
      [me, true, true],
      [this.config, false, true],
      [this.state, false, true],
      [this.oracle, false, false],
      [this.world.market, false, true],
      [ata(YES, this.config), false, true],
      [ata(NO, this.config), false, true],
      [ata(state.cashMint, this.config), false, true],
      [state.cashMint, false, false],
      [YES, false, true],
      [NO, false, true],
      [ata(state.cashMint, me), false, true],
      [ata(token, me), false, true],
      [MAKER.routerCash, false, true],
      [TOKEN_2022_PROGRAM_ID, false, false],
      [state.vault, false, true],
      [TOKEN_2022_PROGRAM_ID, false, false],
      [PROGRAM_ID, false, false],
      [MAKER.routerAuthority, true, false],
    ];
    const ix = new TransactionInstruction({
      programId: MAKER.program,
      data: makerTradeData(side, direction, amount),
      keys: keys.map(([pubkey, isSigner, isWritable]) => ({ pubkey, isSigner, isWritable })),
    });
    const before = this.balances(trader);
    this.refresh();
    const result = this.fork.send([ix], {
      signers: [trader.keypair],
      impersonate: [MAKER.routerAuthority],
      allowFailure: true,
    });
    const after = this.balances(trader);
    return { result, cash: after.cash - before.cash, tokens: after[side] - before[side] };
  }

  #giveTokens(trader: WorldTrader, side: OutcomeSide, tokens: number): void {
    const account = ata(this.world.mint(side), trader.publicKey);
    this.fork.setTokenAmount(account, this.fork.tokenBalance(account) + toUnits(tokens));
  }
}

/** Why the programs refused a maker trade (the error name, or the program and code), or null if it went through. */
export function makerRefusal(result: TransactionResult): string | null {
  if (result.ok) return null;
  const { name, code, programId } = result.error;
  if (name) return name;
  const program =
    programId === MAKER.program.toBase58() ? 'maker' : programId === PROGRAM_ID.toBase58() ? 'World' : 'program';
  return code === undefined ? 'refused' : `${program} error ${code}`;
}
