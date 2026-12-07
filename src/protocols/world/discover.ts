import bs58 from 'bs58';
import { PublicKey } from '@solana/web3.js';
import type { Fork } from '../../core/fork.js';
import { ACCOUNT_DISC, MARKET, PROGRAM_ID, pubkeyAt } from './layout.js';

export interface MarketListing {
  market: string;
  yesMint: string;
  yesSupply: number;
}

/** Unresolved World markets ranked by outstanding YES tokens. Needs getProgramAccounts. */
export async function listMarkets(fork: Fork, limit = 15): Promise<MarketListing[]> {
  const accts = await fork.rpc.getProgramAccounts(PROGRAM_ID, {
    dataSlice: { offset: 0, length: MARKET.resolvedAt + 8 },
    filters: [{ memcmp: { offset: 0, bytes: bs58.encode(Buffer.from(ACCOUNT_DISC.market, 'hex')) } }],
  });
  const live = accts
    .map((a) => ({ market: a.pubkey, d: a.account.data }))
    .filter(({ d }) => d.length >= MARKET.resolvedAt + 8 && d.readBigUInt64LE(MARKET.resolvedAt) === 0n);
  const rows: MarketListing[] = [];
  for (let i = 0; i < live.length; i += 100) {
    const batch = live.slice(i, i + 100);
    const mints = batch.map(({ d }) => pubkeyAt(d, MARKET.yesMint));
    const infos = await fork.rpc.getMultipleAccountsInfo(mints, { dataSlice: { offset: 36, length: 8 } });
    batch.forEach(({ market, d }, j) => {
      const info = infos[j];
      if (!info || info.data.length < 8) return;
      rows.push({ market: market.toBase58(), yesMint: mints[j].toBase58(), yesSupply: Number(info.data.readBigUInt64LE(0)) / 1e6 });
    });
  }
  return rows.sort((a, b) => b.yesSupply - a.yesSupply).slice(0, limit);
}

