import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { main } from '../../src/cli/main.js';
import { McpServer } from '../../src/cli/mcp.js';
import type { Io } from '../../src/cli/output.js';
import {
  type CrowdSummary,
  Fork,
  JupiterPerps,
  type PathReport,
  runBacktest,
  runScenario,
  type Snapshot,
  syntheticPath,
} from '../../src/index.js';
import { cachedSnapshot, canPrepare, STANDALONE, WORLD_CACHE, worldSnapshot } from './fixtures.js';

const JLP = '.futra/jlp.fsnap';
const WORLD = WORLD_CACHE;
const example = (name: string) => JSON.parse(readFileSync(`examples/scenarios/${name}.json`, 'utf8')) as unknown;

function capture(): Io & { out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, color: false, stdout: (t) => out.push(t), stderr: (t) => err.push(t) };
}

describe.skipIf(!canPrepare(JLP))('scenarios and backtests on Jupiter Perps', () => {
  let base: Snapshot;

  beforeAll(async () => {
    base = await cachedSnapshot(JLP, async (f) => {
      await JupiterPerps.load(f);
    });
  });

  it('reproduces a scenario bit for bit from the same snapshot', async () => {
    const first = await runScenario(example('squeeze-liquidation'), Fork.fromSnapshot(base));
    const second = await runScenario(example('squeeze-liquidation'), Fork.fromSnapshot(base));
    expect(first.passed).toBe(true);
    expect(second.stateHash).toBe(first.stateHash);
    expect(second.values).toEqual(first.values);
    expect(first.impersonations).toHaveLength(1);
  });

  it('stops at the first failed expectation and reports the rest as skipped', async () => {
    const report = await runScenario(
      {
        name: 'expects too much',
        protocol: 'jupiter-perps',
        traders: { a: { USDC: 10 } },
        steps: [
          { do: 'expectBalance', trader: 'a', token: 'USDC', min: 11 },
          { do: 'advance', by: '1h' },
        ],
      },
      Fork.fromSnapshot(base),
    );
    expect(report.passed).toBe(false);
    expect(report.steps.map((s) => [s.ok, s.error])).toEqual([
      [false, "a's USDC balance is 10, expected at least 11"],
      [false, 'skipped after an earlier failure'],
    ]);
  });

  it('simulates crowds: the program fills, refuses and liquidates, and runs repeat exactly', async () => {
    const scenario = {
      name: 'a small crash',
      protocol: 'jupiter-perps',
      traders: { alice: { USDC: 1_000 } },
      steps: [
        { do: 'open', trader: 'alice', market: 'SOL', side: 'short', sizeUsd: 1_000, collateral: 200, as: 'hedge' },
        {
          do: 'crowd',
          name: 'degens',
          traders: 6,
          market: 'SOL',
          side: 'long',
          sizeUsd: 5_000,
          leverage: { min: 40, max: 90 },
        },
        { do: 'crowd', name: 'reckless', traders: 2, market: 'SOL', side: 'long', sizeUsd: 5_000, leverage: 1_000 },
        {
          do: 'crowd',
          name: 'careful',
          traders: 3,
          market: 'SOL',
          side: 'long',
          sizeUsd: 2_000,
          leverage: 2,
          enter: { when: '-1%' },
          exit: { stopLoss: '2%' },
        },
        { do: 'path', market: 'SOL', change: '-5%', over: '2h', every: '10m', as: 'crash' },
        { do: 'expectCrowd', crowd: 'degens', metric: 'liquidated', min: 6 },
        { do: 'expectCrowd', crowd: 'reckless', metric: 'refused', min: 2 },
        { do: 'expectCrowd', crowd: 'careful', metric: 'closed', min: 3 },
        { do: 'expect', position: 'hedge', open: true },
      ],
    };
    const first = await runScenario(scenario, Fork.fromSnapshot(base));
    expect(first.steps.filter((s) => !s.ok)).toEqual([]);
    const second = await runScenario(scenario, Fork.fromSnapshot(base));
    expect(second.stateHash).toBe(first.stateHash);

    const crash = first.values.crash as PathReport;
    expect(crash.ticks).toHaveLength(13);
    expect(crash.liquidated).toBe(6);
    expect(crash.liquidations.every((l) => l.crowd === 'degens' && l.side === 'long')).toBe(true);
    // The program's own pool valuation: positive, and falling with the price of the SOL it holds.
    expect(crash.poolValueUsd.start).toBeGreaterThan(1e6);
    expect(crash.poolValueUsd.change).toBeLessThan(0);
    const crowds = first.state.crowds as CrowdSummary[];
    const reckless = crowds.find((c) => c.name === 'reckless');
    expect(Object.keys(reckless?.refused ?? {})).toHaveLength(1);
    const degens = crowds.find((c) => c.name === 'degens');
    expect(degens?.pnlUsd).toBeCloseTo(-(degens?.collateralUsd ?? 0), 6);
  });

  it('restoring a snapshot puts the crowds back with the market', async () => {
    const report = await runScenario(
      {
        name: 'crash, then go back and rally',
        protocol: 'jupiter-perps',
        steps: [
          { do: 'crowd', name: 'degens', traders: 4, market: 'SOL', side: 'long', sizeUsd: 5_000, leverage: 80 },
          { do: 'snapshot', name: 'before' },
          { do: 'path', market: 'SOL', change: '-5%', over: '1h', every: '10m' },
          { do: 'expectCrowd', crowd: 'degens', metric: 'liquidated', min: 4 },
          { do: 'restore', name: 'before' },
          { do: 'expectCrowd', crowd: 'degens', metric: 'liquidated', max: 0 },
          { do: 'expectCrowd', crowd: 'degens', metric: 'open', min: 4 },
          // The keeper still watches the restored positions.
          { do: 'path', market: 'SOL', change: '-5%', over: '1h', every: '10m' },
          { do: 'expectCrowd', crowd: 'degens', metric: 'liquidated', min: 4 },
        ],
      },
      Fork.fromSnapshot(base),
    );
    expect(report.steps.filter((s) => !s.ok)).toEqual([]);
  });

  it('CLI: prints a path timeline and the crowds', async () => {
    const io = capture();
    const scenario = {
      name: 'cli crowd',
      protocol: 'jupiter-perps',
      steps: [
        { do: 'crowd', name: 'longs', traders: 3, market: 'SOL', side: 'long', sizeUsd: 3_000, leverage: 60 },
        { do: 'path', market: 'SOL', change: '-4%', over: '1h' },
      ],
    };
    const code = await main(['--snapshot', JLP, 'run', '--inline', JSON.stringify(scenario)], io);
    const text = io.out.join('\n');
    expect(code).toBe(0);
    expect(text).toMatch(/path:1: SOL .* over 1 hours \(24 ticks\)/);
    expect(text).toContain('POOL VALUE');
    expect(text).toMatch(/longs\s+LONG SOL\s+3\s+3\s+0\s+3/);
  });

  it('runs a deterministic backtest through the program', async () => {
    const run = async () => {
      const perps = await JupiterPerps.load(Fork.fromSnapshot(base));
      const bars = syntheticPath({ start: perps.price('SOL'), bars: 48, volatility: 0.02, seed: 11 });
      return runBacktest({
        perps,
        market: 'SOL',
        bars,
        strategy: (ctx) => {
          if (ctx.index === 1) ctx.open({ side: 'short', sizeUsd: 5000, collateral: 250 });
        },
      });
    };
    const a = await run();
    expect(a.events[0]?.type).toBe('open');
    expect(a.events.at(-1)?.type).toMatch(/close|liquidation/);
    expect((await run()).events).toEqual(a.events);
  });

  it('measures a backtest against holding the starting balances', async () => {
    const perps = await JupiterPerps.load(Fork.fromSnapshot(base));
    const start = perps.price('SOL');
    const bars = syntheticPath({ start, bars: 24, volatility: 0.02, seed: 3 });
    const last = (bars.at(-1) as { close: number }).close;
    const idle = await runBacktest({
      perps,
      market: 'SOL',
      bars,
      strategy: () => {},
      initial: { USDC: 1000, SOL: 10 },
    });
    expect(idle.holdValueUsd).toBeCloseTo(1000 + 10 * last, 6);
    expect(idle.endValueUsd).toBeCloseTo(idle.holdValueUsd, 6);
    expect(idle.maxDrawdownVsHoldUsd).toBeCloseTo(0, 6);
    expect(idle.startValueUsd).toBeCloseTo(1000 + 10 * (bars[0] as { close: number }).close, 6);
  });

  it('CLI: runs a scenario from a snapshot and prints JSON', async () => {
    const io = capture();
    const code = await main(['--snapshot', JLP, '--json', 'run', 'examples/scenarios/borrow-fees-over-time.json'], io);
    expect(code).toBe(0);
    const report = JSON.parse(io.out.join('\n'));
    expect(report.passed).toBe(true);
    expect(report.values.day30).toBeGreaterThan(report.values.day0);
  });

  it('MCP: runs an inline scenario', async () => {
    const mcp = new McpServer(main, ['--snapshot', JLP]);
    const response = (await mcp.handle(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'run_scenario', arguments: { scenario: example('borrow-fees-over-time') } },
      }),
    )) as { result: { content: { text: string }[]; isError?: boolean } };
    expect(response.result.isError).toBeUndefined();
    const report = JSON.parse(response.result.content[0]?.text ?? '');
    expect(report.passed).toBe(true);
    expect(report.values.day30).toBeGreaterThan(report.values.day0);
  });

  it('CLI: reports when borrow fees alone make a position liquidatable', async () => {
    const fork = Fork.fromSnapshot(base);
    const perps = await JupiterPerps.load(fork);
    const alice = perps.createTrader('alice', { USDC: 1000 });
    const { position } = perps.openPosition(alice, { market: 'SOL', side: 'short', sizeUsd: 1000, collateral: 100 });
    perps.setPrice('SOL', (perps.liquidationPrice(position) as number) * 0.999);
    const expected = perps.secondsToLiquidation(position) as number;
    expect(expected).toBeGreaterThan(0);
    const file = join(mkdtempSync(join(tmpdir(), 'futra-')), 'near-liquidation.fsnap');
    await fork.save(file);

    const io = capture();
    expect(await main(['--snapshot', file, '--json', 'perps', 'position', position.toBase58()], io)).toBe(0);
    const report = JSON.parse(io.out.join('\n'));
    expect(report.liquidatableByFeesIn).toBe(expected);
    expect(report.closeNow).toMatchObject({ receivedToken: 'USDC' });
    expect(report.closeNow.received).toBeGreaterThan(0);
  });

  it('CLI: --alert-within exits 3 when a position is that close to liquidation', async () => {
    const fork = Fork.fromSnapshot(base);
    const perps = await JupiterPerps.load(fork);
    const alice = perps.createTrader('alice', { USDC: 1000 });
    const { position } = perps.openPosition(alice, { market: 'SOL', side: 'short', sizeUsd: 1000, collateral: 100 });
    perps.setPrice('SOL', (perps.liquidationPrice(position) as number) * 0.995);
    const file = join(mkdtempSync(join(tmpdir(), 'futra-')), 'alert.fsnap');
    await fork.save(file);
    const address = position.toBase58();

    const near = capture();
    expect(await main(['--snapshot', file, '--json', 'perps', 'position', address, '--alert-within', '1%'], near)).toBe(
      3,
    );
    const report = JSON.parse(near.out.join('\n'));
    expect(report.distance).toBeCloseTo(1 / 0.995 - 1, 3);
    expect(report.alert).toEqual({ within: 0.01, positions: [address] });

    const far = capture();
    expect(await main(['--snapshot', file, '--json', 'perps', 'position', address, '--alert-within', '0.2'], far)).toBe(
      0,
    );
    expect(JSON.parse(far.out.join('\n')).alert).toEqual({ within: 0.002, positions: [] });

    const human = capture();
    expect(await main(['--snapshot', file, 'perps', 'position', address, '--alert-within', '1'], human)).toBe(3);
    expect(human.err.join('\n')).toContain(
      `alert: 1 open position within 1% of liquidation or liquidatable now: ${address}`,
    );
  });

  it('CLI: --price prices a position at a set oracle price, keeping the liquidation price', async () => {
    const fork = Fork.fromSnapshot(base);
    const perps = await JupiterPerps.load(fork);
    const alice = perps.createTrader('alice', { USDC: 1000 });
    const { position } = perps.openPosition(alice, { market: 'SOL', side: 'short', sizeUsd: 1000, collateral: 100 });
    const liquidationPrice = perps.liquidationPrice(position) as number;
    const mainnet = perps.price('SOL');
    const file = join(mkdtempSync(join(tmpdir(), 'futra-')), 'price.fsnap');
    await fork.save(file);
    const run = async (...args: string[]) => {
      const io = capture();
      expect(await main(['--snapshot', file, '--json', 'perps', 'position', position.toBase58(), ...args], io)).toBe(0);
      return JSON.parse(io.out.join('\n'));
    };

    const atMainnet = await run();
    expect(atMainnet.prices).toBeUndefined();
    expect(atMainnet.liquidatableByFeesIn).not.toBe(0);

    const past = await run('--price', `SOL=${(liquidationPrice * 1.01).toFixed(4)}`);
    expect(past.prices).toEqual([{ symbol: 'SOL', mainnet, price: Number((liquidationPrice * 1.01).toFixed(4)) }]);
    expect(past.liquidationPrice).toBe(atMainnet.liquidationPrice);
    expect(past.oraclePrice).toBeCloseTo(liquidationPrice * 1.01, 4);
    expect(past.liquidatableByFeesIn).toBe(0);

    // A short gains when the price falls: closing pays more than at mainnet's price.
    const down = await run('--price', 'SOL=-2%');
    expect(down.oraclePrice).toBeCloseTo(mainnet * 0.98, 4);
    expect(down.closeNow.receivedUsd).toBeGreaterThan(atMainnet.closeNow.receivedUsd + 15);
  });

  it('CLI: perps position says what the address is when it is not a position', async () => {
    const fork = Fork.fromSnapshot(base);
    const perps = await JupiterPerps.load(fork);
    const alice = perps.createTrader('alice', { USDC: 1000 });
    const file = join(mkdtempSync(join(tmpdir(), 'futra-')), 'wallet.fsnap');
    await fork.save(file);

    const wallet = alice.publicKey.toBase58();
    let io = capture();
    expect(await main(['--snapshot', file, 'perps', 'position', wallet], io)).toBe(1);
    expect(io.err.join('\n')).toContain(`${wallet} is a wallet, not a position; run: futra perps positions ${wallet}`);

    io = capture();
    expect(await main(['--snapshot', file, 'perps', 'position', perps.pool.toBase58()], io)).toBe(1);
    expect(io.err.join('\n')).toContain(`${perps.pool.toBase58()} is not a Jupiter Perps position in this pool`);
  });

  it('CLI: lists markets in a table', async () => {
    const io = capture();
    expect(await main(['--snapshot', JLP, 'perps', 'markets'], io)).toBe(0);
    expect(io.out.join('\n')).toMatch(/SOL\s+[\d,.]+\s+perp market/);
  });

  it('MCP: a tool call returns the command’s JSON', async () => {
    const mcp = new McpServer(main, ['--snapshot', JLP]);
    const response = (await mcp.handle(
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'perps_markets', arguments: {} } }),
    )) as { result: { content: { text: string }[]; isError?: boolean } };
    expect(response.result.isError).toBeUndefined();
    const { slot, markets } = JSON.parse(response.result.content[0]?.text ?? '') as {
      slot: number;
      markets: unknown[];
    };
    expect(slot).toBeGreaterThan(0);
    expect(markets).toContainEqual(expect.objectContaining({ symbol: 'SOL', tradable: true }));
  });
});

describe('CLI errors', () => {
  it('exits 2 on usage errors', async () => {
    const io = capture();
    expect(await main(['perps', 'nope'], io)).toBe(2);
    expect(io.err.join('\n')).toMatch(/unknown command 'nope'/);
  });

  it('exits 2 when an address argument is not a base58 address', async () => {
    for (const argv of [
      ['perps', 'position', 'notanaddress'],
      ['perps', 'positions', 'x'],
      ['world', 'settle', '0x1234'],
    ]) {
      const io = capture();
      expect(await main(argv, io)).toBe(2);
      expect(io.err.join('\n')).toMatch(/expected a base58 Solana address/);
    }
  });

  it('exits 2 when --after is not a positive duration', async () => {
    for (const after of ['soon', '0', '31d']) {
      const io = capture();
      expect(await main(['perps', 'position', 'x', '--after', after], io)).toBe(2);
      expect(io.err.join('\n')).toMatch(/--after <duration>.* is invalid/);
    }
  });

  it('exits 2 on a malformed --price', async () => {
    const io = capture();
    expect(await main(['perps', 'recent', '--price', 'SOL=-100%'], io)).toBe(2);
    expect(io.err.join('\n')).toContain('expected TOKEN=PRICE or TOKEN=±PERCENT%');
  });

  it('exits 2 on a malformed --alert-within', async () => {
    for (const within of ['near', '0', '-1', '101%', '']) {
      const io = capture();
      expect(await main(['perps', 'recent', '--alert-within', within], io)).toBe(2);
      expect(io.err.join('\n')).toContain('expected a percentage above 0 and at most 100');
    }
  });

  it('exits 2 on an unknown --sort key', async () => {
    const io = capture();
    expect(await main(['perps', 'recent', '--sort', 'pnl'], io)).toBe(2);
    expect(io.err.join('\n')).toMatch(/expected one of size, distance, fees, got "pnl"/);
  });

  it('exits 1 with a readable message for an invalid scenario', async () => {
    const io = capture();
    expect(await main(['run', 'package.json'], io)).toBe(1);
    expect(io.err.join('\n')).toMatch(/invalid scenario:\n {2}- protocol: /);
  });

  it('exits 2 on world markets --create-cash-accounts without --settle', async () => {
    const io = capture();
    expect(await main(['world', 'markets', '--create-cash-accounts'], io)).toBe(2);
    expect(io.err.join('\n')).toMatch(/--create-cash-accounts needs --settle/);
  });

  it('exits 2 on world settle --fix-transactions without --create-cash-accounts', async () => {
    const io = capture();
    const argv = [
      'world',
      'settle',
      '11111111111111111111111111111111',
      '--fix-transactions',
      '11111111111111111111111111111111',
    ];
    expect(await main(argv, io)).toBe(2);
    expect(io.err.join('\n')).toMatch(/--fix-transactions needs --create-cash-accounts/);
  });

  it('exits 2 on world markets --alert without --settle', async () => {
    const io = capture();
    expect(await main(['world', 'markets', '--alert'], io)).toBe(2);
    expect(io.err.join('\n')).toMatch(/--alert needs --settle/);
  });

  it('exits 2 on world markets --search without a word', async () => {
    const io = capture();
    expect(await main(['world', 'markets', '--search', ' '], io)).toBe(2);
    expect(io.err.join('\n')).toMatch(/expected at least one word/);
  });

  it('exits 2 unless run gets exactly one of a file or --inline', async () => {
    for (const argv of [['run'], ['run', 'a.json', '--inline', '{}']]) {
      const io = capture();
      expect(await main(argv, io)).toBe(2);
      expect(io.err.join('\n')).toMatch(/give a scenario file or --inline <json>, not both/);
    }
  });

  it('exits 1 when --inline is not JSON', async () => {
    const io = capture();
    expect(await main(['run', '--inline', '{nope'], io)).toBe(1);
    expect(io.err.join('\n')).toMatch(/--inline is not valid JSON/);
  });

  it('prints the scenario JSON Schema', async () => {
    const io = capture();
    expect(await main(['schema'], io)).toBe(0);
    expect(JSON.parse(io.out.join('\n')).title).toBe('Futra scenario');
  });
});

describe.skipIf(!canPrepare(WORLD, { needsGpa: true }))('scenarios on World', () => {
  beforeAll(async () => {
    await worldSnapshot();
  });

  it('runs the settlement example against a market in the snapshot', async () => {
    const io = capture();
    expect(await main(['--snapshot', WORLD, 'run', 'examples/scenarios/world-settlement.json'], io)).toBe(0);
    expect(io.out.join('\n')).toMatch(/PASS/);
  });

  it('world settle --alert exits 3 while the program refuses a winner, 0 once their CASH accounts exist', async () => {
    const market = Fork.fromSnapshot(await worldSnapshot()).label(STANDALONE) as string;
    const refused = capture();
    expect(
      await main(['--snapshot', WORLD, '--json', 'world', 'settle', market, '--outcome', 'YES', '--alert'], refused),
    ).toBe(3);
    expect(JSON.parse(refused.out.join('\n')).alert).toEqual({ outcomes: ['YES'] });

    const human = capture();
    expect(await main(['--snapshot', WORLD, 'world', 'settle', market, '--outcome', 'YES', '--alert'], human)).toBe(3);
    expect(human.err.join('\n')).toContain('alert: winners would go unpaid if YES wins');

    const fixed = capture();
    const argv = [
      '--snapshot',
      WORLD,
      '--json',
      'world',
      'settle',
      market,
      '--outcome',
      'YES',
      '--alert',
      '--create-cash-accounts',
    ];
    expect(await main(argv, fixed)).toBe(0);
    expect(JSON.parse(fixed.out.join('\n')).alert).toEqual({ outcomes: [] });
  });
});
