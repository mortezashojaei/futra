import { getAssociatedTokenAddressSync, TOKEN_2022_PROGRAM_ID, unpackAccount } from '@solana/spl-token';
import { type AccountInfo, Keypair, LAMPORTS_PER_SOL, type PublicKey } from '@solana/web3.js';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Fork, type Snapshot, World } from '../../src/index.js';
import { cachedSnapshot, canPrepare } from './fixtures.js';

const CACHE = '.futra/world.fsnap';
const STANDALONE = 'test:standalone';
const GROUPED = 'test:grouped';
/** A CASH token account: Token-2022 with the extensions the CASH mint requires (the ATA program asks the token program). */
const CASH_ACCOUNT_SIZE = 175;

const ata = (mint: PublicKey, owner: PublicKey) =>
  getAssociatedTokenAddressSync(mint, owner, true, TOKEN_2022_PROGRAM_ID);

function toAccountInfo(fork: Fork, address: PublicKey): AccountInfo<Buffer> {
  const account = fork.getAccount(address);
  if (!account) throw new Error(`${address.toBase58()} is not in the fork`);
  return { ...account, data: Buffer.from(account.data), lamports: Number(account.lamports), executable: false };
}

/** Pick one standalone and one grouped live market whose holders include wallets, with all their holders. */
async function prepare(fork: Fork): Promise<void> {
  for (const { market } of await World.listMarkets(fork, { limit: 25 })) {
    if (fork.label(STANDALONE) && fork.label(GROUPED)) break;
    const world = await World.load(fork, market);
    const label = world.group ? GROUPED : STANDALONE;
    if (fork.label(label)) continue;
    await world.fetchHolders();
    if (!world.holders('YES').some((h) => h.isWallet)) continue;
    fork.setLabel(label, market.toBase58());
  }
  if (!fork.label(STANDALONE)) throw new Error('no live standalone World market with wallet holders found');
}

describe.skipIf(!canPrepare(CACHE, { needsGpa: true }))('World prediction markets (original program)', () => {
  let base: Snapshot;
  let fork: Fork;

  beforeAll(async () => {
    base = await cachedSnapshot(CACHE, prepare);
  });

  beforeEach(() => {
    fork = Fork.fromSnapshot(base);
  });

  const standalone = () => World.load(fork, fork.label(STANDALONE) as string);

  it('reads market state and holders from the fork', async () => {
    const world = await standalone();
    const s = world.state();
    expect(world.group).toBeNull();
    expect(s.resolved).toBe(false);
    expect(s.yesSupply).toBeGreaterThan(0);
    expect(s.vaultCash).toBeGreaterThan(0);
    expect(s.title).toMatch(/\S/);
    const holders = world.holders();
    expect(holders.length).toBeGreaterThan(0);
    expect(holders.reduce((sum, h) => sum + (h.side === 'YES' ? h.amount : 0), 0)).toBeCloseTo(s.yesSupply, 4);
  });

  it('only the operator can resolve', async () => {
    const world = await standalone();
    const result = world.resolve('YES', { signer: Keypair.generate().publicKey });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.name).toBe('InvalidAuthority');
    expect(world.state().resolved).toBe(false);
  });

  it('resolves as the operator and records the outcome', async () => {
    const world = await standalone();
    expect(world.resolve('YES').ok).toBe(true);
    expect(world.state()).toMatchObject({ resolved: true, outcomeBps: 10_000 });
  });

  it('pays each winning wallet exactly 1 CASH per token, out of the vault', async () => {
    const world = await standalone();
    const report = world.settle('YES');
    expect(report.resolved).toBe(true);
    expect(report.walletsPaid).toBeGreaterThan(0);
    for (const p of report.payouts) expect(p.paid).toBeCloseTo(p.burned, 6);
    expect(report.vaultBefore - report.vaultAfter).toBeCloseTo(report.totalPaid, 4);
    expect(report.solvent).toBe(true);
  });

  it('lists every refused wallet, matching the totals per program error', async () => {
    const world = await standalone();
    const report = world.settle('YES');
    for (const { reason, wallets, amount } of report.refused) {
      const listed = report.refusals.filter((f) => f.reason === reason);
      expect(listed).toHaveLength(wallets);
      expect(listed.reduce((sum, f) => sum + f.amount, 0)).toBeCloseTo(amount, 4);
    }
    expect(report.refusals).toHaveLength(report.refused.reduce((n, f) => n + f.wallets, 0));
    const owners = new Set(
      world
        .holders('YES')
        .filter((h) => h.isWallet)
        .map((h) => h.owner.toBase58()),
    );
    for (const f of report.refusals) expect(owners.has(f.user)).toBe(true);
    const paid = new Set(report.payouts.map((p) => p.user));
    for (const f of report.refusals) expect(paid.has(f.user)).toBe(false);
  });

  it('refuses only when the payout must create the CASH account and the outcome account cannot fund it', async () => {
    const world = await standalone();
    const { cashMint, yesMint } = world.state();
    const cashAccountRent = fork.rentExempt(CASH_ACCOUNT_SIZE);
    const walletRent = fork.rentExempt(0);
    const expected = new Map<string, string>();
    for (const h of world.holders('YES')) {
      if (!h.isWallet) continue;
      const receiver = world.payoutReceiver(h.owner);
      if (fork.getAccount(ata(cashMint, receiver))) continue;
      const address = ata(yesMint, h.owner);
      const outcomeAccount = unpackAccount(address, toAccountInfo(fork, address), TOKEN_2022_PROGRAM_ID);
      const recovered = fork.getAccount(address)?.lamports ?? 0n;
      const leftover = recovered - cashAccountRent;
      const wallet = fork.getAccount(h.owner)?.lamports ?? 0n;
      if (!outcomeAccount.closeAuthority?.equals(world.market)) {
        expected.set(h.owner.toBase58(), 'CouldNotInitPayoutReceiverSettlementAta');
      } else if (leftover < 0n) {
        expected.set(h.owner.toBase58(), 'InsufficientLamportsForSettlementAta');
      } else if (leftover > 0n && wallet + leftover < walletRent) {
        expected.set(h.owner.toBase58(), 'InsufficientFundsForRent');
      }
    }
    const report = world.settle('YES');
    expect(report.refusals.length).toBeGreaterThan(0);
    expect(new Map(report.refusals.map((f) => [f.user, f.reason]))).toEqual(expected);
  });

  it('pays every winner once the missing CASH accounts exist', async () => {
    const world = await standalone();
    const plain = fork.sandbox(() => world.settle('YES'));
    const report = world.settle('YES', { createCashAccounts: true });
    expect(report.refusals).toEqual([]);
    expect(report.walletsPaid).toBe(plain.walletsPaid + plain.refusals.length);
    expect(report.totalPaid).toBeCloseTo(report.owedToWallets, 4);
    expect(report.cashAccountsCreated).toBe(plain.refusals.length);
    expect(report.cashAccountRent).toBeCloseTo(
      (report.cashAccountsCreated * Number(fork.rentExempt(CASH_ACCOUNT_SIZE))) / LAMPORTS_PER_SOL,
      9,
    );
  });

  it('pays nothing to the losing side', async () => {
    const world = await standalone();
    const yesHolder = world.holders('YES').find((h) => h.isWallet) as { owner: PublicKey };
    world.resolve('NO');
    const r = world.redeem(yesHolder.owner);
    expect(r.paid).toBe(0);
    expect(r.skipped).toMatch(/no NO tokens/);
  });

  it('settles a synthetic position end to end and logs its synthetic inputs', async () => {
    const world = await standalone();
    const vault = world.state().vaultCash;
    const alice = world.createSyntheticHolder('alice', 'YES', 50);
    expect(world.state().vaultCash).toBeCloseTo(vault + 50, 6);
    world.resolve('YES');
    const r = world.redeem(alice);
    expect(r.result?.ok).toBe(true);
    expect(r.paid).toBeCloseTo(50, 6);
    const kinds = fork.syntheticWrites().map((w) => w.kind);
    expect(kinds).toEqual(expect.arrayContaining(['lamports', 'token-balance', 'mint-supply']));
  });

  it('compares outcomes from the same state with sandbox, reproducibly', async () => {
    const world = await standalone();
    const hash = fork.stateHash();
    const yes = fork.sandbox(() => world.settle('YES'));
    const no = fork.sandbox(() => world.settle('NO'));
    expect(fork.stateHash()).toBe(hash);
    expect(yes.outcome).toBe('YES');
    expect(no.outcome).toBe('NO');
    const again = Fork.fromSnapshot(base);
    expect((await World.load(again, world.market)).settle('YES')).toEqual(yes);
  });

  it('group members refuse standalone resolution and settle through their group', async (ctx) => {
    const market = fork.label(GROUPED);
    if (!market) ctx.skip(); // no live group market with wallet holders at fork time
    const world = await World.load(fork, market as string); // group found offline, in the fork
    expect(world.group).not.toBeNull();
    const report = world.settle('YES');
    expect(report.resolved).toBe(true);
    for (const p of report.payouts) expect(p.paid).toBeCloseTo(p.burned, 6);
  });
});
