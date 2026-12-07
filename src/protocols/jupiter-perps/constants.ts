import { PublicKey } from '@solana/web3.js';

export const PROGRAM_ID = new PublicKey('PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu');
export const JLP_POOL = new PublicKey('5BUwFW4nRbftYTDMbgxykoFWqWHPzahFSNAaaaJtVKsq');

/**
 * Keepers seen filling and liquidating positions on mainnet (December 2026). The program checks
 * its keeper allowlist in code, not in an account, so a fork can only fill requests by
 * impersonating one of these. If Jupiter rotates them, pass `keeper` or set `FUTRA_JUPITER_KEEPER`
 * to the signer of a recent `increasePosition4` transaction.
 */
export const KNOWN_KEEPERS: readonly PublicKey[] = [
  new PublicKey('H3dDE6K6uqBp5kBKctH6w8hzpV5eAmxUiqvcdHxuE9i4'),
  new PublicKey('DFZcDnmEYNUK1khquZzx5dQYiEyjJ3N5STqaDVLZ88ZU'),
];

/** Display symbols for the pool's custody mints. Unknown mints fall back to a prefix. */
export const KNOWN_MINTS: Readonly<Record<string, string>> = {
  So11111111111111111111111111111111111111112: 'SOL',
  '7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs': 'ETH',
  '3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh': 'BTC',
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 'USDC',
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 'USDT',
  JuprjznTrTSp2UFa3ZBUFgwdAmtZCq4MQCwysN55USD: 'JupUSD',
};

/** USD amounts in the program use 6 decimals. */
export const USD_DECIMALS = 6;

const pda = (...seeds: Uint8Array[]) => PublicKey.findProgramAddressSync(seeds, PROGRAM_ID)[0];

export const PERPETUALS = pda(Buffer.from('perpetuals'));
export const EVENT_AUTHORITY = pda(Buffer.from('__event_authority'));
export const TRANSFER_AUTHORITY = pda(Buffer.from('transfer_authority'));

export type Side = 'long' | 'short';

export function positionAddress(
  owner: PublicKey,
  pool: PublicKey,
  custody: PublicKey,
  collateralCustody: PublicKey,
  side: Side,
): PublicKey {
  return pda(
    Buffer.from('position'),
    owner.toBuffer(),
    pool.toBuffer(),
    custody.toBuffer(),
    collateralCustody.toBuffer(),
    Uint8Array.of(side === 'long' ? 1 : 2),
  );
}

export function positionRequestAddress(
  position: PublicKey,
  counter: bigint,
  change: 'increase' | 'decrease',
): PublicKey {
  const le = Buffer.alloc(8);
  le.writeBigUInt64LE(counter);
  return pda(Buffer.from('position_request'), position.toBuffer(), le, Uint8Array.of(change === 'increase' ? 1 : 2));
}
