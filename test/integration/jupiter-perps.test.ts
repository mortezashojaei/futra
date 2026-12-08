import { Keypair } from '@solana/web3.js';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Fork, JupiterPerps, type Snapshot } from '../../src/index.js';
import { cachedSnapshot, canPrepare } from './fixtures.js';

const CACHE = '.futra/jlp.fsnap';

describe.skipIf(!canPrepare(CACHE))('Jupiter Perps (original program)', () => {
  let base: Snapshot;
  let fork: Fork;
  let perps: JupiterPerps;

  beforeAll(async () => {
    base = await cachedSnapshot(CACHE, async (f) => {
      await JupiterPerps.load(f);
    });
  });

  beforeEach(async () => {
    fork = Fork.fromSnapshot(base);
    perps = await JupiterPerps.load(fork); // offline: everything is in the snapshot
  });

  const shortSol = () => {
    const alice = perps.createTrader('alice', { USDC: 1000 });
    const { position } = perps.openPosition(alice, { market: 'SOL', side: 'short', sizeUsd: 1000, collateral: 100 });
    return { alice, position };
  };

  it('loads from a snapshot without touching the network', () => {
    expect(fork.forkSlot).toBe(base.forkSlot);
    expect(
      perps
        .markets()
        .filter((m) => m.tradable)
        .map((m) => m.symbol),
    ).toEqual(expect.arrayContaining(['SOL', 'ETH', 'BTC']));
    expect(perps.price('SOL')).toBeGreaterThan(1);
    expect(perps.price('USDC')).toBeCloseTo(1, 1);
  });

  it('opens a short through request + keeper fill at the oracle price', () => {
    const { alice, position } = shortSol();
    const p = perps.position(position);
    expect(p).toMatchObject({ open: true, side: 'short', market: 'SOL', collateralToken: 'USDC', sizeUsd: 1000 });
    expect(p.entryPrice).toBeCloseTo(perps.price('SOL'), 2);
    expect(p.collateralUsd).toBeLessThan(100); // the program charged its opening fee
    expect(perps.balance(alice, 'USDC')).toBe(900);
    expect(fork.impersonations().map((i) => i.address)).toEqual([perps.keeper.toBase58()]);
  });

  it('cannot fill without an allowlisted keeper, and the failed open leaves no trace', () => {
    const alice = perps.createTrader('alice', { USDC: 1000 });
    const hash = fork.stateHash();
    perps.keeper = Keypair.generate().publicKey;
    expect(() => perps.openPosition(alice, { market: 'SOL', side: 'short', sizeUsd: 1000, collateral: 100 })).toThrow(
      /InvalidKeeper/,
    );
    expect(fork.stateHash()).toBe(hash);
    expect(perps.balance(alice, 'USDC')).toBe(1000);
  });

  it('liquidation is keeper-gated too', () => {
    const { position } = shortSol();
    perps.setPrice('SOL', perps.price('SOL') * 1.5);
    const result = perps.liquidate(position, { signer: Keypair.generate().publicKey });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.name).toBe('InvalidKeeper');
  });

  it("finds the program's exact liquidation threshold without changing state", () => {
    const { position } = shortSol();
    const hash = fork.stateHash();
    const writes = fork.syntheticWrites().length;
    const liq = perps.liquidationPrice(position, { tolerance: 1e-6 }) as number;
    expect(fork.stateHash()).toBe(hash);
    expect(fork.syntheticWrites()).toHaveLength(writes);
    expect(perps.isLiquidatable(position)).toBe(false);
    expect(liq).toBeGreaterThan(perps.price('SOL') * 1.05);
    expect(liq).toBeLessThan(perps.price('SOL') * 1.15);

    perps.setPrice('SOL', liq * (1 - 1e-4));
    const refused = perps.liquidate(position);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.name).toBe('InvalidPositionState');
    perps.setPrice('SOL', liq * (1 + 1e-4));
    expect(perps.isLiquidatable(position)).toBe(true);
    expect(perps.liquidate(position).ok).toBe(true);
    expect(perps.position(position).open).toBe(false);
  });

  it('agrees with the published liquidation formula for a fresh position', () => {
    const bob = perps.createTrader('bob', { SOL: 10 });
    const { position } = perps.openPosition(bob, { market: 'SOL', side: 'long', sizeUsd: 2000, collateral: 4 });
    const p = perps.decode('Position', position) as Record<string, { toString(): string }>;
    const c = perps.decode('Custody', perps.custody('SOL').address) as {
      decreasePositionBps: { toString(): string };
      pricing: { tradeImpactFeeScalar: { toString(): string }; maxLeverage: { toString(): string } };
    };
    const big = (x: { toString(): string } | undefined) => BigInt(String(x));
    const size = big(p.sizeUsd);
    const scalar = big(c.pricing.tradeImpactFeeScalar);
    const impactBps = (size * 10_000n + scalar - 1n) / scalar;
    const closeFee = (size * (big(c.decreasePositionBps) + impactBps)) / 10_000n;
    const maxLoss = (size * 10_000n) / big(c.pricing.maxLeverage) + closeFee;
    const formula = Number(big(p.price) - ((big(p.collateralUsd) - maxLoss) * big(p.price)) / size) / 1e6;
    const program = perps.liquidationPrice(position, { tolerance: 1e-7 }) as number;
    expect(Math.abs(program / formula - 1)).toBeLessThan(1e-4);
  });

  it('accrues borrow fees over time inside the program', () => {
    const bob = perps.createTrader('bob', { SOL: 10 });
    const { position } = perps.openPosition(bob, { market: 'SOL', side: 'long', sizeUsd: 2000, collateral: 4 });
    const day0 = perps.liquidationPrice(position) as number;
    perps.advance(30 * 86_400);
    expect(perps.liquidationPrice(position) as number).toBeGreaterThan(day0);
  });

  it('finds when borrow fees alone make a position liquidatable at a constant price', () => {
    const { position } = shortSol();
    perps.setPrice('SOL', (perps.liquidationPrice(position) as number) * 0.999);
    const seconds = perps.secondsToLiquidation(position, { resolution: 60 }) as number;
    expect(seconds).toBeGreaterThan(0);
    const after = (s: number) =>
      fork.sandbox(() => {
        perps.advance(s);
        perps.refreshOracles();
        return perps.isLiquidatable(position);
      });
    expect(after(seconds)).toBe(true);
    expect(after(seconds - 60)).toBe(false);
    expect(perps.position(position).open).toBe(true); // probes change nothing
    expect(perps.secondsToLiquidation(position, { within: 60 })).toBeNull();
  });

  it('reports the program overflowing on a long borrow-fee jump instead of calling the position safe', () => {
    const { position } = shortSol();
    expect(() => perps.secondsToLiquidation(position, { within: 60 * 86_400 })).toThrow(/MathOverflow/);
  });

  it('reports the overflow from a liquidation price after a long clock jump instead of a RangeError', () => {
    const { position } = shortSol();
    perps.advance(40 * 86_400);
    expect(() => perps.liquidationPrice(position)).toThrow(/MathOverflow/);
  });

  it('refuses an oracle price its u64 field cannot hold', () => {
    const max = perps.custody('SOL').oracle.maxPrice();
    expect(max).toBeGreaterThan(1e9);
    perps.setPrice('SOL', max);
    expect(perps.price('SOL')).toBe(max);
    expect(() => perps.setPrice('SOL', max * 2)).toThrow(/above the oracle's maximum/);
  });

  it('closes a long and pays the trader in native SOL', () => {
    const bob = perps.createTrader('bob', { SOL: 10 });
    const { position } = perps.openPosition(bob, { market: 'SOL', side: 'long', sizeUsd: 500, collateral: 1 });
    perps.advance(60);
    perps.setPrice('SOL', perps.price('SOL') * 1.05);
    const result = perps.closePosition(bob, position);
    expect(perps.position(position).open).toBe(false);
    expect(result.receivedToken).toBe('SOL');
    expect(result.received).toBeGreaterThan(1.1); // collateral back plus ~0.2 SOL profit, minus fees
  });

  it('quotes a close as the owner, without a key and without changing the fork', async () => {
    const bob = perps.createTrader('bob', { SOL: 10 });
    const { position } = perps.openPosition(bob, { market: 'SOL', side: 'long', sizeUsd: 500, collateral: 1 });
    perps.advance(60);
    perps.setPrice('SOL', perps.price('SOL') * 1.05);
    const hash = fork.stateHash();
    const quote = await perps.fetchCloseQuote(position);
    expect(fork.stateHash()).toBe(hash);
    expect(perps.position(position).open).toBe(true);
    expect(quote.receivedToken).toBe('SOL');
    expect(quote.receivedUsd).toBeCloseTo(quote.received * perps.price('SOL'), 6);
    expect(perps.closeQuote(position)).toEqual(quote);
    expect(perps.closePosition(bob, position).received).toBeCloseTo(quote.received, 9);
  });

  it('partially closes a position', () => {
    const { alice, position } = shortSol();
    perps.advance(60);
    perps.closePosition(alice, position, { sizeUsd: 400 });
    expect(perps.position(position)).toMatchObject({ open: true, sizeUsd: 600 });
  });

  it('records every synthetic input by kind', () => {
    shortSol();
    perps.setPrice('SOL', 150);
    const kinds = new Set(fork.syntheticWrites().map((w) => w.kind));
    expect([...kinds]).toEqual(expect.arrayContaining(['lamports', 'token-balance', 'mint-supply', 'oracle-price']));
  });
});
