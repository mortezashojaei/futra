import { describe, expect, it } from 'vitest';
import { readTokenMetadataName } from '../../src/core/token2022.js';

const tlv = (type: number, value: Buffer) => {
  const header = Buffer.alloc(4);
  header.writeUInt16LE(type, 0);
  header.writeUInt16LE(value.length, 2);
  return Buffer.concat([header, value]);
};
const str = (s: string) => {
  const len = Buffer.alloc(4);
  len.writeUInt32LE(Buffer.byteLength(s), 0);
  return Buffer.concat([len, Buffer.from(s)]);
};
/** A Token-2022 mint: 165 bytes (base mint, zero padded), the mint account type, then extensions. */
const mint = (...extensions: Buffer[]) => Buffer.concat([Buffer.alloc(165), Buffer.from([1]), ...extensions]);
const metadata = (name: string) =>
  tlv(
    19,
    Buffer.concat([Buffer.alloc(64, 7), str(name), str('ALB-DC26-Y'), str('https://example.com'), Buffer.alloc(4)]),
  );

describe('readTokenMetadataName', () => {
  it('reads the name after other extensions', () => {
    const pointer = tlv(18, Buffer.alloc(64, 1));
    expect(readTokenMetadataName(mint(tlv(3, Buffer.alloc(32)), pointer, metadata('Alexander Albon wins DC26')))).toBe(
      'Alexander Albon wins DC26',
    );
  });

  it('returns null without a metadata extension, for a classic mint, or for a truncated one', () => {
    expect(readTokenMetadataName(mint(tlv(18, Buffer.alloc(64))))).toBeNull();
    expect(readTokenMetadataName(Buffer.alloc(82))).toBeNull();
    expect(readTokenMetadataName(mint(metadata('a name')).subarray(0, 166 + 4 + 66))).toBeNull();
  });
});
