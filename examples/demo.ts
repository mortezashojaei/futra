// The 60-second MarketForge demo:  npx tsx examples/demo.ts
//
// Forks the live Jupiter Perps JLP pool, opens a real 10x SOL short through Jupiter's own
// request -> keeper flow, asks the program where it will liquidate, pumps SOL, watches the
// original program refuse and then liquidate, and rewinds to show the run is reproducible.
import { Fork, JupiterPerps } from '../src/index.js';

const fmt = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 4 });
const step = (s: string) => console.log(`\n▸ ${s}`);

const t0 = Date.now();
const fork = await Fork.create();
const jup = await JupiterPerps.fork(fork);
step(`Forked Jupiter Perps at mainnet slot ${fork.forkSlot} in ${Date.now() - t0}ms`);
console.log(`  original program loaded (${(fork.programs.values().next().value!.length / 1e6).toFixed(1)} MB), ${fork.provenance.size} accounts`);
console.log(`  SOL ${fmt(jup.price('SOL'))}  ETH ${fmt(jup.price('ETH'))}  BTC ${fmt(jup.price('BTC'))}`);

step('Alice opens a $1,000 SOL short with $100 USDC (10x)');
const alice = jup.createTrader('alice', { USDC: 1_000 });
const { position, fill } = await jup.openPosition(alice, { market: 'SOL', side: 'short', sizeUsd: 1_000, collateral: 100 });
const p = jup.getPosition(position);
console.log(`  request signed by Alice, filled by impersonated keeper ${jup.keeper.toBase58().slice(0, 8)}… (${fill.computeUnits} CU)`);
console.log(`  entry ${fmt(p.entryPrice)}, collateral after open fee $${fmt(p.collateralUsd)}`);

const liq = (await jup.findLiquidationPrice(position))!;
step(`The program says it will liquidate at SOL = ${fmt(liq)} (+${((liq / p.entryPrice - 1) * 100).toFixed(2)}%)`);

const checkpoint = fork.snapshot();

for (const px of [liq * 0.97, liq * 0.999, liq * 1.001]) {
  jup.advance(30);
  jup.setPrice('SOL', px);
  const r = await jup.liquidate(position);
  console.log(`  SOL ${fmt(px).padEnd(9)} → ${r.ok ? 'LIQUIDATED by the original program' : `refused (${r.error?.name})`}`);
  if (r.ok) break;
}

step('Rewind to the checkpoint and replay');
fork.restore(checkpoint);
console.log(`  position open again: ${jup.getPosition(position).open}, SOL back at ${fmt(jup.price('SOL'))}`);

step('What was synthetic in this run (everything else is mainnet state or program execution):');
const reasons = new Map<string, number>();
for (const s of fork.syntheticInputs()) {
  const k = s.reason.replace(/ [\d.e+-]+(?= |$)/g, ' …').replace(/ of \w+$/, ' (token mint elided)');
  reasons.set(k, (reasons.get(k) ?? 0) + 1);
}
for (const [k, n] of reasons) console.log(`  ${String(n).padStart(3)} × ${k}`);
console.log('  + keeper signatures impersonated (signature verification disabled; the program still checks its keeper allowlist)');
