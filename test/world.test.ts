import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { Keypair, PublicKey } from '@solana/web3.js';
import { Fork, World, readSnapshot, settleMarket, type Holder, type Snapshot } from '../src/index.js';
import { listMarkets } from '../src/protocols/world/discover.js';
import { MARKET, PROGRAM_ID, pubkeyAt } from '../src/protocols/world/layout.js';

/**
 * Integration tests against World's original prediCt program.
 * The first run picks live markets from mainnet (needs an RPC that allows getProgramAccounts,
 * e.g. Helius via MARKETFORGE_RPC_URL in .env) and freezes them into .marketforge/ (gitignored).
 * Later runs are offline and deterministic.
 */
const CACHE = '.marketforge/test-world.mfsnap';
const META = '.marketforge/test-world.json';
const canFetch = !!process.env.MARKETFORGE_RPC_URL;
const skip = !existsSync(CACHE) && (!canFetch || process.env.MARKETFORGE_SKIP_NETWORK === '1');

interface Meta {
  standalone: string;
  grouped: { market: string; group: string } | null;
  holders: Record<string, (Omit<Holder, 'owner' | 'tokenAccount'> & { owner: string; tokenAccount: string })[]>;
}

async function prepare(): Promise<void> {
  mkdirSync('.marketforge', { recursive: true });
  const fork = await Fork.create();
  await fork.loadProgram(PROGRAM_ID);
  const candidates = await listMarkets(fork, 25);
  const meta: Meta = { standalone: '', grouped: null, holders: {} };
  for (const c of candidates) {
    if (meta.standalone && meta.grouped) break;
    const mk = new PublicKey(c.market);
    await fork.load([mk]);
    const op = pubkeyAt(fork.mustGetAccount(mk).data, MARKET.operator);
    await fork.load([op]);
    const isGroup = World.probeIsGroupMember(fork, mk, op);
    if (isGroup ? meta.grouped : meta.standalone) continue;
    const w = await World.fork(fork, mk);
    const holders = [...(await w.holders('YES')), ...(await w.holders('NO'))];
    if (!holders.some((h) => h.isWallet && h.side === 'YES')) continue;
    await w.loadUsers(holders.map((h) => h.owner));
    meta.holders[c.market] = holders.map((h) => ({ ...h, owner: h.owner.toBase58(), tokenAccount: h.tokenAccount.toBase58() }));
    if (isGroup) meta.grouped = { market: c.market, group: w.group!.toBase58() };
    else meta.standalone = c.market;
  }
  if (!meta.standalone) throw new Error('no live standalone World market with wallet holders found');
  await fork.save(CACHE);
  await writeFile(META, JSON.stringify(meta, null, 2));
}

describe.skipIf(skip)('World prediction markets (original program)', () => {
  let base: Snapshot;
  let meta: Meta;
  let fork: Fork;

  const holdersOf = (market: string): Holder[] =>
    meta.holders[market].map((h) => ({ ...h, owner: new PublicKey(h.owner), tokenAccount: new PublicKey(h.tokenAccount) }));
  const open = (market: string, group: string | null = null) => World.attach(fork, new PublicKey(market), group ? new PublicKey(group) : null);

  beforeAll(async () => {
    if (!existsSync(CACHE) || !existsSync(META)) await prepare();
    base = await readSnapshot(CACHE);
    meta = JSON.parse(await readFile(META, 'utf8'));
  }, 600_000);

  beforeEach(async () => {
    fork = await Fork.create();
    fork.restore(base);
  });

  it('reads market state from the forked account', () => {
    const s = open(meta.standalone).state();
    expect(s.resolved).toBe(false);
    expect(s.yesSupply).toBeGreaterThan(0);
    expect(s.vaultCash).toBeGreaterThan(0);
  });

  it('only the operator can resolve', () => {
    const w = open(meta.standalone);
    const r = w.resolve('YES', { as: Keypair.generate().publicKey });
    expect(r.ok).toBe(false);
    expect(r.error?.name).toBe('InvalidAuthority');
    expect(w.state().resolved).toBe(false);
  });

  it('resolves as the operator and writes the outcome', () => {
    const w = open(meta.standalone);
    expect(w.resolve('YES').ok).toBe(true);
    expect(w.state()).toMatchObject({ resolved: true, outcomeBps: 10_000 });
  });

  it('pays each winning wallet exactly 1 CASH per token, from the vault', async () => {
    const w = open(meta.standalone);
    const r = await settleMarket(w, 'YES', holdersOf(meta.standalone));
    expect(r.resolved).toBe(true);
    expect(r.paidOut).toBeGreaterThan(0);
    for (const p of r.payouts) expect(p.paid).toBeCloseTo(p.burned, 6);
    expect(r.vaultBefore - r.vaultAfter).toBeCloseTo(r.totalPaid, 4);
  });

  it('pays nothing to holders of the losing side', async () => {
    const w = open(meta.standalone);
    const yesHolder = holdersOf(meta.standalone).find((h) => h.isWallet && h.side === 'YES')!;
    w.resolve('NO');
    const r = await w.redeem(yesHolder.owner);
    expect(r.paid).toBe(0);
    expect(r.skipped).toMatch(/no NO tokens/);
  });

  it('settles a synthetic position end to end and logs the synthetic inputs', async () => {
    const w = open(meta.standalone);
    const vault0 = w.state().vaultCash;
    const alice = w.createSyntheticHolder('alice', 'YES', 50);
    expect(w.state().vaultCash).toBeCloseTo(vault0 + 50, 6);
    w.resolve('YES');
    const r = await w.redeem(alice);
    expect(r.result?.ok).toBe(true);
    expect(r.paid).toBeCloseTo(50, 6);
    expect(fork.syntheticInputs().map((s) => s.reason).join('\n')).toMatch(/YES balance \+50[\s\S]*vault collateral \+50/);
  });

  it('settlement is reproducible bit-for-bit from the snapshot', async () => {
    const a = await settleMarket(open(meta.standalone), 'YES', holdersOf(meta.standalone));
    const h1 = fork.stateHash();
    fork.restore(base);
    const b = await settleMarket(open(meta.standalone), 'YES', holdersOf(meta.standalone));
    expect(fork.stateHash()).toBe(h1);
    expect(b.payouts).toEqual(a.payouts);
  });

  it('group members refuse standalone resolution and settle through the group', async () => {
    if (!meta.grouped) return; // no live group market with wallet holders at fork time
    const { market, group } = meta.grouped;
    const mk = new PublicKey(market);
    const op = pubkeyAt(fork.mustGetAccount(mk).data, MARKET.operator);
    expect(World.probeIsGroupMember(fork, mk, op)).toBe(true);
    const r = await settleMarket(open(market, group), 'YES', holdersOf(market));
    expect(r.resolved).toBe(true);
    for (const p of r.payouts) expect(p.paid).toBeCloseTo(p.burned, 6);
  });
});
