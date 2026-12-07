import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { Keypair } from '@solana/web3.js';
import { Fork, JupiterPerps, readSnapshot, runBacktest, runScenario, syntheticPath, type Scenario, type Snapshot } from '../src/index.js';

/**
 * Integration tests against the original Jupiter Perps program.
 * The first run forks mainnet once and caches a snapshot in .marketforge/ (gitignored: it holds
 * Jupiter's program bytes, which this repository does not redistribute). Later runs are offline.
 * Set MARKETFORGE_SKIP_NETWORK=1 to skip when there is no cache and no network.
 */
const CACHE = '.marketforge/test-jlp.mfsnap';
const skip = !existsSync(CACHE) && process.env.MARKETFORGE_SKIP_NETWORK === '1';

describe.skipIf(skip)('Jupiter Perps (original program)', () => {
  let base: Snapshot;
  let fork: Fork;
  let jup: JupiterPerps;

  beforeAll(async () => {
    if (!existsSync(CACHE)) {
      mkdirSync('.marketforge', { recursive: true });
      const f = await Fork.create();
      await JupiterPerps.fork(f);
      await f.save(CACHE);
    }
    base = await readSnapshot(CACHE);
  }, 120_000);

  beforeEach(async () => {
    fork = await Fork.create();
    fork.restore(base);
    jup = JupiterPerps.attach(fork);
  });

  it('discovers markets and oracle prices', () => {
    expect(jup.markets).toEqual(expect.arrayContaining(['SOL', 'ETH', 'BTC']));
    expect(jup.price('SOL')).toBeGreaterThan(1);
    expect(jup.price('USDC')).toBeCloseTo(1, 1);
  });

  it('opens a short through request + keeper fill at the oracle price', async () => {
    const alice = jup.createTrader('alice', { USDC: 1000 });
    const { position } = await jup.openPosition(alice, { market: 'SOL', side: 'short', sizeUsd: 1000, collateral: 100 });
    const p = jup.getPosition(position);
    expect(p).toMatchObject({ open: true, side: 'short', market: 'SOL', collateralToken: 'USDC', sizeUsd: 1000 });
    expect(p.entryPrice).toBeCloseTo(jup.price('SOL'), 2);
    expect(p.collateralUsd).toBeLessThan(100); // the program charged its open fee
    expect(jup.balance(alice, 'USDC')).toBe(900);
  });

  it('cannot fill trades without impersonating an allowlisted keeper', async () => {
    const alice = jup.createTrader('alice', { USDC: 1000 });
    jup.keeper = Keypair.generate().publicKey;
    await expect(jup.openPosition(alice, { market: 'SOL', side: 'short', sizeUsd: 1000, collateral: 100 })).rejects.toThrow(/InvalidKeeper/);
  });

  it('liquidation is keeper-gated too', async () => {
    const alice = jup.createTrader('alice', { USDC: 1000 });
    const { position } = await jup.openPosition(alice, { market: 'SOL', side: 'short', sizeUsd: 1000, collateral: 100 });
    jup.setPrice('SOL', jup.price('SOL') * 1.5);
    const r = await jup.liquidate(position, { as: Keypair.generate().publicKey });
    expect(r.ok).toBe(false);
    expect(r.error?.name).toBe('InvalidKeeper');
  });

  it("finds the program's exact liquidation threshold", async () => {
    const alice = jup.createTrader('alice', { USDC: 1000 });
    const { position } = await jup.openPosition(alice, { market: 'SOL', side: 'short', sizeUsd: 1000, collateral: 100 });
    const liq = (await jup.findLiquidationPrice(position, { tolerance: 1e-6 }))!;
    expect(liq).toBeGreaterThan(jup.price('SOL') * 1.05);
    expect(liq).toBeLessThan(jup.price('SOL') * 1.15);

    jup.setPrice('SOL', liq * (1 - 1e-4));
    const refused = await jup.liquidate(position);
    expect(refused.ok).toBe(false);
    expect(refused.error?.name).toBe('InvalidPositionState');
    jup.setPrice('SOL', liq * (1 + 1e-4));
    expect((await jup.liquidate(position)).ok).toBe(true);
    expect(jup.getPosition(position).open).toBe(false);
  });

  it('matches the published liquidation formula for a fresh position', async () => {
    const bob = jup.createTrader('bob', { SOL: 10 });
    const { position } = await jup.openPosition(bob, { market: 'SOL', side: 'long', sizeUsd: 2000, collateral: 4 });
    const p = jup.decode('Position', position);
    const c = jup.decode('Custody', p.custody);
    const B = (x: { toString(): string }) => BigInt(x.toString());
    const size = B(p.sizeUsd);
    const impactBps = (size * 10_000n + B(c.pricing.tradeImpactFeeScalar) - 1n) / B(c.pricing.tradeImpactFeeScalar);
    const closeFee = (size * (B(c.decreasePositionBps) + impactBps)) / 10_000n;
    const maxLoss = (size * 10_000n) / B(c.pricing.maxLeverage) + closeFee;
    const formula = Number(B(p.price) - ((B(p.collateralUsd) - maxLoss) * B(p.price)) / size) / 1e6;
    const program = (await jup.findLiquidationPrice(position, { tolerance: 1e-7 }))!;
    expect(Math.abs(program / formula - 1)).toBeLessThan(1e-4);
  });

  it('accrues borrow fees over time inside the program', async () => {
    const bob = jup.createTrader('bob', { SOL: 10 });
    const { position } = await jup.openPosition(bob, { market: 'SOL', side: 'long', sizeUsd: 2000, collateral: 4 });
    const day0 = (await jup.findLiquidationPrice(position))!;
    jup.advance(30 * 86400);
    const day30 = (await jup.findLiquidationPrice(position))!;
    expect(day30).toBeGreaterThan(day0);
  });

  it('closes a long and pays the trader in SOL', async () => {
    const bob = jup.createTrader('bob', { SOL: 10 });
    const { position } = await jup.openPosition(bob, { market: 'SOL', side: 'long', sizeUsd: 500, collateral: 1 });
    jup.advance(60);
    jup.setPrice('SOL', jup.price('SOL') * 1.05);
    const r = await jup.closePosition(bob, position);
    expect(jup.getPosition(position).open).toBe(false);
    expect(r.receivedToken).toBe('SOL');
    expect(r.received).toBeGreaterThan(1.1); // collateral back plus ~0.2 SOL profit, minus fees
  });

  it('reproduces a scenario bit-for-bit from the same snapshot', async () => {
    const scenario = JSON.parse(await readFile('examples/squeeze-liquidation.json', 'utf8')) as Scenario;
    const first = await runScenario(scenario, jup);
    expect(first.passed).toBe(true);

    const fork2 = await Fork.create();
    fork2.restore(base);
    const second = await runScenario(scenario, JupiterPerps.attach(fork2));
    expect(second.passed).toBe(true);
    expect(second.stateHash).toBe(first.stateHash);
    expect(second.values).toEqual(first.values);
  });

  it('reports every synthetic input', async () => {
    const report = await runScenario({ name: 't', traders: { a: { USDC: 10 } }, steps: [{ do: 'price', market: 'SOL', change: '+1%' }] }, jup);
    const reasons = report.syntheticInputs.map((s) => s.reason).join('\n');
    expect(reasons).toMatch(/oracle price/);
    expect(reasons).toMatch(/token balance/);
  });

  it('runs a deterministic backtest through the program', async () => {
    const bars = syntheticPath({ start: jup.price('SOL'), bars: 48, volatility: 0.02, seed: 11 });
    const strategy = async (ctx: Parameters<Parameters<typeof runBacktest>[0]['strategy']>[0]) => {
      if (ctx.index === 1) await ctx.open({ side: 'short', sizeUsd: 5000, collateral: 250 });
    };
    const a = await runBacktest({ jup, market: 'SOL', bars, strategy });
    const fork2 = await Fork.create();
    fork2.restore(base);
    const b = await runBacktest({ jup: JupiterPerps.attach(fork2), market: 'SOL', bars, strategy });
    expect(b.events).toEqual(a.events);
    expect(a.events[0].type).toBe('open');
  });
});
