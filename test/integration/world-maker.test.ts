import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { main } from '../../src/cli/main.js';
import type { Io } from '../../src/cli/output.js';
import {
  Fork,
  makerRefusal,
  runScenario,
  type Snapshot,
  WORLD_MAKER,
  World,
  type WorldCrowdSummary,
  WorldMaker,
  type WorldPathReport,
} from '../../src/index.js';
import { canPrepare, MAKER_MARKET, WORLD_MAKER_CACHE, worldMakerSnapshot } from './fixtures.js';

describe.skipIf(!canPrepare(WORLD_MAKER_CACHE, { needsGpa: true }))("World's market maker (original programs)", () => {
  let base: Snapshot;
  let fork: Fork;
  let market: string;

  beforeAll(async () => {
    base = await worldMakerSnapshot();
  });

  beforeEach(() => {
    fork = Fork.fromSnapshot(base);
    market = fork.label(MAKER_MARKET) as string;
  });

  const load = async () => WorldMaker.load(await World.load(fork, market));

  it('loads offline from the snapshot', async () => {
    const maker = await load();
    expect(maker.fairPrice()).toBeGreaterThan(0);
    expect(maker.fairPrice()).toBeLessThan(1);
  });

  it('a buy mints a complete set through World: the trader gets YES, the maker keeps the NO, the vault gets the CASH', async () => {
    const maker = await load();
    const world = maker.world;
    const routerCash = () => Number(fork.tokenBalance(WORLD_MAKER.routerCash)) / 1e6;
    const before = { state: world.state(), inventory: maker.inventory(), router: routerCash() };
    const trader = maker.createTrader('alice', 10);
    const trade = maker.buy(trader, 'YES', 10);
    expect(makerRefusal(trade.result)).toBeNull();
    expect(trade.cash).toBeCloseTo(-10, 6);
    expect(trade.tokens).toBeGreaterThan(10);
    const after = world.state();
    expect(after.yesSupply - before.state.yesSupply).toBeCloseTo(trade.tokens, 6);
    expect(after.noSupply - before.state.noSupply).toBeCloseTo(trade.tokens, 6);
    expect(after.vaultCash - before.state.vaultCash).toBeCloseTo(trade.tokens, 6);
    expect(maker.inventory().NO - before.inventory.NO).toBeCloseTo(trade.tokens, 6);
    // The maker paid the rest of each set from its own CASH, plus the router's fee.
    const fee = routerCash() - before.router;
    expect(fee).toBeGreaterThan(0);
    expect(before.inventory.cash - maker.inventory().cash).toBeCloseTo(trade.tokens - 10 + fee, 6);
  });

  it('prices around the fair price in its oracle', async () => {
    const maker = await load();
    maker.setFairPrice(0.2);
    const low = maker.quote('YES', 'buy', 1);
    maker.setFairPrice(0.6);
    const high = maker.quote('YES', 'buy', 1);
    expect(low).toBeGreaterThan(0.2);
    expect(low).toBeLessThan(0.3);
    expect(high).toBeGreaterThan(0.6);
    expect(high).toBeLessThan(0.7);
  });

  it('simulates crowds: repeats exactly, and the maker exposure adds up', async () => {
    const scenario = {
      name: 'crowd on a live market',
      protocol: 'world',
      market,
      steps: [
        { do: 'crowd', name: 'believers', traders: 5, side: 'YES', stake: { min: 5, max: 20 } },
        { do: 'crowd', name: 'late', traders: 5, side: 'YES', stake: 10, enter: { when: '+0.1' } },
        { do: 'path', to: 0.5, over: '10d', every: '1d', as: 'rally' },
        { do: 'expectCrowd', crowd: 'believers', metric: 'entered', min: 1 },
        { do: 'settle', outcome: 'YES' },
      ],
    };
    const first = await runScenario(scenario, Fork.fromSnapshot(base));
    expect(first.steps.filter((s) => !s.ok)).toEqual([]);
    const second = await runScenario(scenario, Fork.fromSnapshot(base));
    expect(second.stateHash).toBe(first.stateHash);

    const rally = first.values.rally as WorldPathReport;
    expect(rally.ticks).toHaveLength(11);
    expect(rally.ticks.at(-1)?.fairPrice).toBeCloseTo(0.5, 6);
    const { maker } = rally;
    expect(maker.pnlIfYes).toBeCloseTo(maker.cashChange + maker.yesChange, 6);
    expect(maker.pnlIfNo).toBeCloseTo(maker.cashChange + maker.noChange, 6);
    const crowds = first.state.crowds as WorldCrowdSummary[];
    const believers = crowds.find((c) => c.name === 'believers');
    // YES won and the program paid them: every token they held became 1 CASH.
    expect(believers?.pnlUsd).toBeGreaterThan(0);
    expect(believers?.tokens).toBe(0);
  });

  it('restoring a snapshot puts the crowds back with the market', async () => {
    const report = await runScenario(
      {
        name: 'rally, then go back',
        protocol: 'world',
        market,
        steps: [
          { do: 'crowd', name: 'late', traders: 3, side: 'YES', stake: 10, enter: { when: '+0.1' } },
          { do: 'snapshot', name: 'before' },
          { do: 'path', change: '+0.2', over: '2d', every: '1d' },
          { do: 'expectCrowd', crowd: 'late', metric: 'entered', min: 3 },
          { do: 'restore', name: 'before' },
          { do: 'expectCrowd', crowd: 'late', metric: 'entered', max: 0 },
          { do: 'path', change: '+0.2', over: '2d', every: '1d' },
          { do: 'expectCrowd', crowd: 'late', metric: 'entered', min: 3 },
        ],
      },
      Fork.fromSnapshot(base),
    );
    expect(report.steps.filter((s) => !s.ok)).toEqual([]);
  });

  it('CLI: prints the timeline, the crowds and the maker', async () => {
    const out: string[] = [];
    const io: Io = { color: false, stdout: (t) => out.push(t), stderr: () => {} };
    const scenario = {
      name: 'cli',
      protocol: 'world',
      market,
      steps: [
        { do: 'crowd', name: 'buyers', traders: 2, side: 'YES', stake: 5 },
        { do: 'path', change: '+0.05', over: '2d' },
      ],
    };
    const code = await main(['--snapshot', WORLD_MAKER_CACHE, 'run', '--inline', JSON.stringify(scenario)], io);
    const text = out.join('\n');
    expect(code).toBe(0);
    expect(text).toContain('"buyers": 2 YES buyers · 2 bought');
    expect(text).toContain('FAIR YES');
    expect(text).toMatch(/market maker in this market: .* if YES wins, .* if NO wins/);
  });
});
