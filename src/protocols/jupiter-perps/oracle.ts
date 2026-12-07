import type { PublicKey } from '@solana/web3.js';
import type { Fork } from '../../core/fork.js';

/**
 * Doves `AgPriceFeed` account (owner DoVEsk76QybCEHQGzkvYPWLQu9gzNoZZZt3TPiL597e), the price
 * Jupiter Perps reads for every custody. On mainnet keepers refresh it with Pyth Lazer-signed
 * messages verified by the Ed25519 precompile in the same transaction as each fill. Those
 * signatures cannot be produced locally, so MarketForge writes the price fields directly.
 *
 * Layout (Anchor, from the Doves IDL): 8 discriminator | mint 32 | edgeFeed 32 | clFeed 32 |
 * pythFeed 32 | pythFeedId 32 | price u64 @168 | expo i8 @176 | timestamp i64 @177 | ...
 */
const PRICE = 168;
const EXPO = 176;
const TIMESTAMP = 177;

export class DovesAgOracle {
  constructor(private fork: Fork, readonly address: PublicKey) {}

  read(): { price: number; expo: number; timestamp: bigint } {
    const d = this.fork.mustGetAccount(this.address).data;
    const expo = d.readInt8(EXPO);
    return { price: Number(d.readBigUInt64LE(PRICE)) * 10 ** expo, expo, timestamp: d.readBigInt64LE(TIMESTAMP) };
  }

  write(price: number, timestamp: bigint) {
    this.fork.patchAccount(this.address, `oracle price ${price}`, (d) => {
      const expo = d.readInt8(EXPO);
      d.writeBigUInt64LE(BigInt(Math.round(price / 10 ** expo)), PRICE);
      d.writeBigInt64LE(timestamp, TIMESTAMP);
    });
  }
}
