import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { maxFallUsd } from '../../src/backtest/engine.js';
import { ProgramErrorDecoder } from '../../src/core/errors.js';
import {
  decodeSnapshot,
  encodeSnapshot,
  FutraError,
  fromBaseUnits,
  isAddress,
  redactRpcUrl,
  syntheticPath,
  toBaseUnits,
} from '../../src/index.js';

describe('amounts', () => {
  it('converts human amounts to base units exactly', () => {
    expect(toBaseUnits(1.5, 6)).toBe(1_500_000n);
    expect(toBaseUnits('0.1', 9)).toBe(100_000_000n);
    expect(toBaseUnits(0.1 + 0.2, 6)).toBe(300_000n); // float noise is rounded away
    expect(toBaseUnits(1e-7, 9)).toBe(100n);
    expect(toBaseUnits(123, 0)).toBe(123n);
    expect(toBaseUnits('-2.5', 1)).toBe(-25n);
  });

  it('rounds half away from zero at the last decimal', () => {
    expect(toBaseUnits('0.0000005', 6)).toBe(1n);
    expect(toBaseUnits('0.0000004', 6)).toBe(0n);
    expect(toBaseUnits('-0.0000005', 6)).toBe(-1n);
  });

  it('rejects what is not an amount', () => {
    expect(() => toBaseUnits(Number.NaN, 6)).toThrow(RangeError);
    expect(() => toBaseUnits(Number.POSITIVE_INFINITY, 6)).toThrow(RangeError);
    expect(() => toBaseUnits('1e5', 6)).toThrow(RangeError);
    expect(() => toBaseUnits('.', 6)).toThrow(RangeError);
    expect(() => toBaseUnits(1, -1)).toThrow(RangeError);
  });

  it('converts base units back', () => {
    expect(fromBaseUnits(1_500_000n, 6)).toBe(1.5);
    expect(fromBaseUnits(16_930_640_000n, 6)).toBe(16_930.64);
    expect(fromBaseUnits(-25n, 1)).toBe(-2.5);
  });
});

describe('addresses and RPC URLs', () => {
  it('validates base58 addresses', () => {
    expect(isAddress('PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu')).toBe(true);
    expect(isAddress('not-an-address')).toBe(false);
    expect(isAddress('')).toBe(false);
  });

  it('never prints API keys', () => {
    expect(redactRpcUrl('https://mainnet.helius-rpc.com/?api-key=secret')).toBe(
      'https://mainnet.helius-rpc.com/?api-key=***',
    );
    expect(redactRpcUrl('https://user:pass@rpc.example.com/')).not.toContain('pass');
    expect(redactRpcUrl('nonsense')).toBe('<invalid url>');
  });
});

describe('program error decoding', () => {
  const logs = [
    'Program PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu invoke [1]',
    'Program log: AnchorError thrown in programs/perpetuals/src/instructions/increase_position4.rs:132. Error Code: InvalidKeeper. Error Number: 6034. Error Message: Invalid Keeper.',
    'Program PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu failed: custom program error: 0x1792',
  ];

  it('reads Anchor error lines and the failing program', () => {
    expect(new ProgramErrorDecoder().decode('InstructionError(2, Custom(6034))', logs, 1)).toEqual({
      programId: 'PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu',
      code: 6034,
      name: 'InvalidKeeper',
      message: 'Invalid Keeper',
      instruction: 1,
    });
  });

  it('looks codes up per program, since programs reuse numbers', () => {
    const decoder = new ProgramErrorDecoder();
    decoder.register('ProgramA111111111111111111111111111111111111', [{ code: 6009, name: 'FromA' }]);
    decoder.register('ProgramB111111111111111111111111111111111111', [{ code: 6009, name: 'FromB' }]);
    const failed = (id: string) => [`Program ${id} failed: custom program error: 0x1779`];
    expect(decoder.decode('Custom(6009)', failed('ProgramB111111111111111111111111111111111111')).name).toBe('FromB');
    expect(decoder.decode('Custom(6009)', failed('ProgramC111111111111111111111111111111111111')).name).toBeUndefined();
  });

  it('names runtime errors', () => {
    expect(
      new ProgramErrorDecoder().decode('TransactionErrorInsufficientFundsForRent { account_index: 3 }', []).name,
    ).toBe('InsufficientFundsForRent');
  });
});

describe('snapshots', () => {
  it('rejects files that are not snapshots or have another version', () => {
    expect(() => decodeSnapshot(Buffer.from('nope'))).toThrow(FutraError);
    expect(() => decodeSnapshot(gzipSync(JSON.stringify({ version: 1 })))).toThrow(/version 1/);
  });

  it('encodes deterministically', () => {
    const snapshot = {
      version: 2 as const,
      forkSlot: 7,
      clock: { slot: 7n, unixTimestamp: 1_700_000_000n },
      programs: [],
      accounts: [],
      synthetic: [{ address: 'a', kind: 'k', slot: 7n }],
      impersonations: [],
      absent: [],
      labels: { x: 'y' },
    };
    expect(encodeSnapshot(snapshot)).toEqual(encodeSnapshot(decodeSnapshot(encodeSnapshot(snapshot))));
  });
});

describe('synthetic price paths', () => {
  it('are reproducible from a seed', () => {
    const a = syntheticPath({ start: 100, bars: 50, seed: 3 });
    expect(syntheticPath({ start: 100, bars: 50, seed: 3 })).toEqual(a);
    expect(syntheticPath({ start: 100, bars: 50, seed: 4 })).not.toEqual(a);
    for (const bar of a) expect(bar.low as number).toBeLessThanOrEqual(bar.close);
  });
});

describe('maxFallUsd', () => {
  it('is the largest fall from a previous peak', () => {
    expect(maxFallUsd([0, 50, -30, 20, 10])).toBe(80);
    expect(maxFallUsd([0, -10, -40])).toBe(40);
    expect(maxFallUsd([0, 5, 10])).toBe(0);
    expect(maxFallUsd([])).toBe(0);
  });
});
