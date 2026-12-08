import { existsSync, mkdirSync, renameSync } from 'node:fs';
import { Fork, readSnapshot, type Snapshot, World, WorldMaker } from '../../src/index.js';

/**
 * Integration tests run against original mainnet programs. The first run forks mainnet and
 * caches a snapshot in .futra/ (gitignored: it contains protocol program binaries, which this
 * repository does not redistribute). Later runs are offline and deterministic.
 *
 * FUTRA_SKIP_NETWORK=1 skips suites whose cache is missing instead of fetching.
 */
export const CACHE_DIR = '.futra';

export function canPrepare(cache: string, { needsGpa = false } = {}): boolean {
  if (existsSync(cache)) return true;
  if (process.env.FUTRA_SKIP_NETWORK === '1') return false;
  // getProgramAccounts is not served by the public endpoint.
  return !needsGpa || Boolean(process.env.FUTRA_RPC_URL);
}

export async function cachedSnapshot(cache: string, build: (fork: Fork) => Promise<void>): Promise<Snapshot> {
  if (!existsSync(cache)) {
    mkdirSync(CACHE_DIR, { recursive: true });
    const fork = new Fork();
    await build(fork);
    // Test files run in parallel and may build the same cache: write it whole, then rename, so no
    // file ever reads a half-written snapshot.
    const partial = `${cache}.${process.pid}.partial`;
    await fork.save(partial);
    renameSync(partial, cache);
  }
  return readSnapshot(cache);
}

export const WORLD_CACHE = `${CACHE_DIR}/world.fsnap`;
export const STANDALONE = 'test:standalone';
export const GROUPED = 'test:grouped';

/**
 * The World cache, shared by every file that reads it: one standalone and one grouped live market
 * whose holders include wallets, with all their holders.
 */
export function worldSnapshot(): Promise<Snapshot> {
  return cachedSnapshot(WORLD_CACHE, async (fork) => {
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
  });
}

export const WORLD_MAKER_CACHE = `${CACHE_DIR}/world-maker.fsnap`;
export const MAKER_MARKET = 'test:maker-market';

/**
 * A live World market that World's market maker is quoting (it sells YES for CASH), with the maker
 * loaded. Markets come and go, so the first of the largest that trades is taken.
 */
export function worldMakerSnapshot(): Promise<Snapshot> {
  return cachedSnapshot(WORLD_MAKER_CACHE, async (fork) => {
    for (const { market } of await World.listMarkets(fork, { limit: 40 })) {
      const world = await World.load(fork, market);
      const maker = await WorldMaker.load(world).catch(() => null);
      if (!maker || maker.quote('YES', 'buy', 1) === null) continue;
      fork.setLabel(MAKER_MARKET, market.toBase58());
      return;
    }
    throw new Error('no live World market where the market maker sells YES was found');
  });
}
