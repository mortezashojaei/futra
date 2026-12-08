import { Keypair } from '@solana/web3.js';
import { describe, expect, it } from 'vitest';
import { JLP_POOL, JUPITER_PERPS_PROGRAM_ID } from '../../src/index.js';
import { isPoolPosition } from '../../src/protocols/jupiter-perps/perps.js';
import { accountDiscriminator } from '../../src/protocols/jupiter-perps/program.js';

function header(discriminator: Buffer, pool = JLP_POOL): Uint8Array {
  return Buffer.concat([discriminator, Keypair.generate().publicKey.toBuffer(), pool.toBuffer()]);
}

describe('isPoolPosition', () => {
  const position = header(accountDiscriminator('Position'));

  it('accepts a Position account of the pool', () => {
    expect(isPoolPosition({ owner: JUPITER_PERPS_PROGRAM_ID, data: position }, JLP_POOL)).toBe(true);
  });

  it('rejects missing accounts, other owners, other pools, other account types and short data', () => {
    const other = Keypair.generate().publicKey;
    expect(isPoolPosition(null, JLP_POOL)).toBe(false);
    expect(isPoolPosition({ owner: other, data: position }, JLP_POOL)).toBe(false);
    expect(isPoolPosition({ owner: JUPITER_PERPS_PROGRAM_ID, data: position }, other)).toBe(false);
    const request = header(Buffer.alloc(8, 1));
    expect(isPoolPosition({ owner: JUPITER_PERPS_PROGRAM_ID, data: request }, JLP_POOL)).toBe(false);
    expect(isPoolPosition({ owner: JUPITER_PERPS_PROGRAM_ID, data: position.subarray(0, 40) }, JLP_POOL)).toBe(false);
  });
});
