import { PublicKey } from '@solana/web3.js';

/** Anything that names an account: a `PublicKey` or its base58 string. */
export type AddressLike = PublicKey | string;

export function toPublicKey(address: AddressLike): PublicKey {
  return typeof address === 'string' ? new PublicKey(address) : address;
}

export function toBase58(address: AddressLike): string {
  return typeof address === 'string' ? new PublicKey(address).toBase58() : address.toBase58();
}

/** True when `value` is a valid base58-encoded 32-byte address. */
export function isAddress(value: string): boolean {
  try {
    return new PublicKey(value).toBase58() === value;
  } catch {
    return false;
  }
}

/** Read a 32-byte public key at `offset`. */
export function readPublicKey(data: Uint8Array, offset: number): PublicKey {
  if (offset + 32 > data.length) throw new RangeError(`no public key at offset ${offset} (length ${data.length})`);
  return new PublicKey(data.subarray(offset, offset + 32));
}
