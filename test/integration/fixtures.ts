import { existsSync, mkdirSync } from 'node:fs';
import { Fork, readSnapshot, type Snapshot } from '../../src/index.js';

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
    await fork.save(cache);
  }
  return readSnapshot(cache);
}
