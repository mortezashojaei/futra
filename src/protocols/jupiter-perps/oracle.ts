import type { PublicKey } from '@solana/web3.js';
import { fromBaseUnits, toBaseUnits } from '../../core/amount.js';
import type { Fork } from '../../core/fork.js';

/**
 * Doves `AgPriceFeed` account, the price Jupiter Perps reads for every custody.
 *
 * On mainnet, keepers refresh it with Pyth Lazer-signed messages verified by the Ed25519
 * precompile in the same transaction as each fill. Those signatures cannot be produced locally,
 * so Futra writes the price fields directly and records each write as a synthetic input.
 *
 * Layout (Anchor): discriminator 8 | mint 32 | edgeFeed 32 | clFeed 32 | pythFeed 32 |
 * pythFeedId 32 | price u64 @168 | expo i8 @176 | timestamp i64 @177 | ...
 */
const U64_MAX = 2n ** 64n - 1n;
const OFFSET = { price: 168, expo: 176, timestamp: 177 } as const;

export interface OraclePrice {
  price: number;
  expo: number;
  /** Publish time, unix seconds. */
  timestamp: bigint;
}

export class DovesOracle {
  constructor(
    private readonly fork: Fork,
    readonly address: PublicKey,
    readonly symbol: string,
  ) {}

  read(): OraclePrice {
    const data = this.fork.requireAccount(this.address).data;
    const expo = data.readInt8(OFFSET.expo);
    return {
      price: fromBaseUnits(data.readBigUInt64LE(OFFSET.price), -expo),
      expo,
      timestamp: data.readBigInt64LE(OFFSET.timestamp),
    };
  }

  /** The highest whole-dollar price the account's u64 price field can hold at its exponent. */
  maxPrice(): number {
    const expo = this.fork.requireAccount(this.address).data.readInt8(OFFSET.expo);
    return Number(U64_MAX / 10n ** BigInt(-expo));
  }

  /** Publish `price` at `timestamp`. */
  write(price: number, timestamp: bigint): void {
    if (!(price > 0)) throw new RangeError(`${this.symbol} price must be positive, got ${price}`);
    this.fork.patchAccount(this.address, { kind: 'oracle-price', detail: `${this.symbol} ${price}` }, (data) => {
      const units = toBaseUnits(price, -data.readInt8(OFFSET.expo));
      if (units > U64_MAX)
        throw new RangeError(`${this.symbol} price ${price} is above the oracle's maximum ${this.maxPrice()}`);
      data.writeBigUInt64LE(units, OFFSET.price);
      data.writeBigInt64LE(timestamp, OFFSET.timestamp);
    });
  }

  /** Re-publish the current price at `timestamp`, as keepers do with every fill. */
  refresh(timestamp: bigint): void {
    if (this.read().timestamp === timestamp) return;
    this.fork.patchAccount(this.address, { kind: 'oracle-timestamp', detail: this.symbol }, (data) => {
      data.writeBigInt64LE(timestamp, OFFSET.timestamp);
    });
  }
}
