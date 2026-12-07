#!/usr/bin/env node
import { Command } from 'commander';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { PublicKey } from '@solana/web3.js';
import { Fork } from './core/fork.js';
import { JupiterPerps } from './protocols/jupiter-perps/index.js';
import { runScenario, type Scenario } from './scenario/runner.js';
import { runBacktest, type Strategy } from './backtest/engine.js';
import { barsFromBinance, barsFromCsv, syntheticPath } from './backtest/data.js';
import { World } from './protocols/world/index.js';
import { settleMarket, type SettlementReport } from './protocols/world/settle.js';
import { listMarkets } from './protocols/world/discover.js';

// Load MARKETFORGE_RPC_URL (and friends) from ./.env when present. Never commit that file.
if (existsSync('.env')) process.loadEnvFile('.env');

const program = new Command()
  .name('marketforge')
  .description('Fork, manipulate and backtest real Solana markets locally (Jupiter Perps, World prediction markets).')
  .option('--rpc <url>', 'mainnet RPC used for forking (env MARKETFORGE_RPC_URL)')
  .option('--snapshot <file>', 'start from a saved snapshot instead of live mainnet')
  .option('--json', 'machine-readable output');

async function open(): Promise<JupiterPerps> {
  const o = program.opts();
  if (o.snapshot) return JupiterPerps.attach(await Fork.fromSnapshot(o.snapshot, { rpcUrl: o.rpc }));
  return JupiterPerps.fork(await Fork.create({ rpcUrl: o.rpc }));
}

const out = (human: () => void, data: unknown) => {
  if (program.opts().json) console.log(JSON.stringify(data, (_, v) => (typeof v === 'bigint' ? v.toString() : v instanceof PublicKey ? v.toBase58() : v), 2));
  else human();
};

program
  .command('fork')
  .description('fork the live JLP pool and save a snapshot (program bytes included) for offline, reproducible runs')
  .requiredOption('-o, --out <file>', 'snapshot path, e.g. jlp.mfsnap')
  .action(async ({ out: file }) => {
    const jup = await open();
    await jup.fork.save(file);
    out(() => console.log(`saved ${file} (slot ${jup.fork.forkSlot}, ${jup.fork.provenance.size} accounts)`), { file, slot: jup.fork.forkSlot });
  });

program
  .command('markets')
  .description('list markets and oracle prices at the fork')
  .action(async () => {
    const jup = await open();
    const rows = [...jup.custodies.values()].map((c) => ({ symbol: c.symbol, price: c.oracle.read().price, stable: c.isStable, tradable: jup.markets.includes(c.symbol), custody: c.address.toBase58() }));
    out(() => {
      console.log(`Jupiter Perps @ slot ${jup.fork.forkSlot}`);
      for (const r of rows) console.log(`  ${r.symbol.padEnd(7)} ${r.price.toFixed(4).padStart(14)}  ${r.tradable ? 'perp market' : r.stable ? 'stable collateral' : ''}`);
    }, { slot: jup.fork.forkSlot, markets: rows });
  });

program
  .command('liq-price')
  .description("compute a live position's liquidation price by asking the original program (no formula)")
  .argument('<position>', 'Jupiter Perps position account')
  .action(async (pos: string) => {
    const jup = await open();
    const p = await jup.loadPosition(new PublicKey(pos));
    if (!p.open) throw new Error('position is closed');
    const liq = await jup.findLiquidationPrice(p.address);
    const px = jup.price(p.market);
    const data = { position: pos, market: p.market, side: p.side, sizeUsd: p.sizeUsd, collateralUsd: p.collateralUsd, entryPrice: p.entryPrice, oraclePrice: px, liquidationPrice: liq, distance: liq ? liq / px - 1 : null, slot: jup.fork.forkSlot };
    out(() => {
      console.log(`${p.side.toUpperCase()} ${p.market}  size $${p.sizeUsd.toFixed(2)}  collateral $${p.collateralUsd.toFixed(2)}  entry ${p.entryPrice}`);
      console.log(`oracle ${px.toFixed(4)}  ->  program liquidates at ${liq?.toFixed(4)} (${((data.distance ?? 0) * 100).toFixed(2)}%)`);
    }, data);
  });

program
  .command('run')
  .description('run a JSON scenario and print a report')
  .argument('<scenario>', 'scenario .json file')
  .action(async (file: string) => {
    const scenario = JSON.parse(await readFile(file, 'utf8')) as Scenario;
    const jup = await open();
    const report = await runScenario(scenario, jup);
    out(() => {
      console.log(`${report.passed ? 'PASS' : 'FAIL'}  ${report.name}  (fork slot ${report.forkSlot})`);
      for (const s of report.steps) console.log(`  ${s.ok ? '✓' : '✗'} ${String(s.index).padStart(2)} ${s.step.do.padEnd(16)} ${JSON.stringify(s.detail)}${s.error ? `  ERROR: ${s.error}` : ''}`);
      console.log(`  synthetic inputs: ${report.syntheticInputs.length}  state hash: ${report.stateHash.slice(0, 16)}`);
    }, report);
    process.exitCode = report.passed ? 0 : 1;
  });

program
  .command('backtest')
  .description('replay a price path through the real program with a strategy module (default export)')
  .argument('<strategy>', 'strategy module (.js/.mjs; .ts when run via tsx)')
  .option('-m, --market <sym>', 'market', 'SOL')
  .option('--csv <file>', 'bars from CSV (t, close[, high, low])')
  .option('--binance <interval>', 'bars from Binance klines as a proxy, e.g. 1h')
  .option('--bars <n>', 'number of bars', '168')
  .option('--synthetic <vol>', 'seeded random-walk bars with this per-bar volatility')
  .option('--seed <n>', 'seed for --synthetic', '1')
  .action(async (strategyPath: string, o) => {
    const jup = await open();
    const strategy = (await import(pathToFileURL(resolve(strategyPath)).href)).default as Strategy;
    const bars = o.csv
      ? await barsFromCsv(o.csv)
      : o.binance
        ? await barsFromBinance(`${o.market}USDT`, o.binance, Number(o.bars))
        : syntheticPath({ start: jup.price(o.market), bars: Number(o.bars), volatility: Number(o.synthetic ?? 0.01), seed: Number(o.seed) });
    const r = await runBacktest({ jup, market: o.market, bars, strategy, initial: { USDC: 10_000, [o.market]: 10_000 / jup.price(o.market) } });
    out(() => {
      console.log(`${r.market}: ${r.bars} bars, ${r.events.length} events, ${r.liquidations} liquidations`);
      for (const e of r.events) console.log(`  #${e.index} ${e.type.padEnd(10)} ${e.side ?? ''} $${e.sizeUsd ?? ''} @ ${e.price.toFixed(4)}${e.receivedUsd !== undefined ? ` -> $${e.receivedUsd.toFixed(2)}` : ''}`);
      console.log(`  strategy realised PnL $${r.realisedPnlUsd.toFixed(2)} over ${r.events.filter((e) => e.type === 'open').length} trades; max drawdown (estimate) ${(r.maxDrawdownEstimate * 100).toFixed(2)}%`);
      console.log(`  wallet $${r.startValueUsd.toFixed(2)} -> $${r.endValueUsd.toFixed(2)} (includes spot moves of idle balances)`);
      for (const n of r.notes) console.log(`  note: ${n}`);
    }, r);
  });

const world = program.command('world').description('World (world.xyz) prediction markets, original prediCt program');

world
  .command('markets')
  .description('list live (unresolved) markets with the most outstanding YES tokens; needs an RPC that allows getProgramAccounts')
  .option('-n, --limit <n>', 'how many', '15')
  .action(async (o) => {
    const fork = await Fork.create({ rpcUrl: program.opts().rpc });
    const rows = await listMarkets(fork, Number(o.limit));
    out(() => {
      console.log('market                                          YES supply');
      for (const r of rows) console.log(`${r.market.padEnd(46)} ${r.yesSupply.toFixed(2).padStart(12)}`);
    }, rows);
  });

world
  .command('market')
  .description("show a market's state and its holders")
  .argument('<market>')
  .action(async (addr: string) => {
    const w = await World.fork(await Fork.create({ rpcUrl: program.opts().rpc }), new PublicKey(addr));
    const s = w.state();
    const holders = [...(await w.holders('YES')), ...(await w.holders('NO'))];
    out(() => {
      console.log(`${addr}  ${s.group ? `group ${s.group.toBase58()}` : 'standalone'}  ${s.resolved ? `RESOLVED ${s.outcomeBps} bps YES` : 'unresolved'}`);
      console.log(`vault ${s.vaultCash} CASH   YES supply ${s.yesSupply}   NO supply ${s.noSupply}   operator ${s.operator.toBase58()}`);
      for (const h of holders.slice(0, 20)) console.log(`  ${h.side.padEnd(3)} ${h.amount.toFixed(6).padStart(14)}  ${h.owner.toBase58()}${h.isWallet ? '' : '  (program-owned)'}`);
    }, { ...s, holders });
  });

world
  .command('settle')
  .description('resolve a live market as the operator and push every payout, for each outcome; reports whether every winner is paid in full')
  .argument('<market>')
  .option('--outcome <o>', 'YES, NO or both', 'both')
  .action(async (addr: string, o) => {
    const fork = await Fork.create({ rpcUrl: program.opts().rpc });
    const w = await World.fork(fork, new PublicKey(addr));
    const holders = [...(await w.holders('YES')), ...(await w.holders('NO'))];
    await w.loadUsers(holders.map((h) => h.owner));
    const base = fork.snapshot();
    const outcomes = o.outcome === 'both' ? (['YES', 'NO'] as const) : [o.outcome.toUpperCase() as 'YES' | 'NO'];
    const reports: SettlementReport[] = [];
    for (const outcome of outcomes) {
      fork.restore(base);
      reports.push(await settleMarket(w, outcome, holders));
    }
    out(() => {
      console.log(`World market ${addr} forked at slot ${fork.forkSlot}${w.group ? ` (group ${w.group.toBase58()})` : ''}`);
      for (const r of reports) {
        console.log(`\n  if ${r.outcome} wins:${r.resolved ? '' : ` resolve refused (${r.resolveError})`}`);
        console.log(`    collateral  vault ${r.vaultBefore.toFixed(2)} CASH vs ${(r.owedToWallets + r.heldByPrograms).toFixed(2)} winning tokens -> ${r.solvent ? 'SOLVENT' : 'UNDERCOLLATERALISED'}`);
        console.log(`    payouts     ${r.paidOut} wallets paid ${r.totalPaid.toFixed(2)} of ${r.owedToWallets.toFixed(2)} CASH owed; vault after ${r.vaultAfter.toFixed(2)}`);
        if (r.heldByPrograms) console.log(`    held by programs (e.g. market maker; World does not push these): ${r.heldByPrograms.toFixed(2)}`);
        for (const [reason, f] of Object.entries(r.failuresByReason)) console.log(`    refused     ${f.wallets} wallets, ${f.amount.toFixed(2)} CASH: ${reason}`);
        if (r.withoutSettings) console.log(`    note        ${r.withoutSettings} wallet holders have no World user settings (payout goes to the wallet itself)`);
      }
      const imp = fork.impersonations();
      const op = w.state().operator.toBase58();
      console.log(`\n  impersonated: operator ${op} (${imp.find((i) => i.key === op)?.transactions ?? 0} tx)${imp.length > 1 ? ` + ${imp.length - 1} holders (user-settings creation, only where the program required it)` : ''}`);
    }, { slot: fork.forkSlot, reports, impersonations: fork.impersonations() });
  });

program.parseAsync().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
