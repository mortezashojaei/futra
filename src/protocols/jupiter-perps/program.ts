import anchor, { type Idl } from '@coral-xyz/anchor';
import { type AccountMeta, type PublicKey, TransactionInstruction } from '@solana/web3.js';
import { FutraError } from '../../core/errors.js';
import { PROGRAM_ID, type Side } from './constants.js';
import idlJson from './idl.json' with { type: 'json' };

const { BN, BorshCoder, BorshAccountsCoder } = anchor;
export type BN = InstanceType<typeof BN>;

interface IdlInstruction {
  name: string;
  accounts: { name: string; isMut: boolean; isSigner: boolean; isOptional?: boolean }[];
}

/**
 * Community IDL (legacy Anchor format) plus `closePositionRequest3`, which Futra reconstructed
 * from mainnet transactions. See NOTICE for its origin.
 */
export const IDL = idlJson as unknown as {
  instructions: IdlInstruction[];
  errors: { code: number; name: string; msg: string }[];
};

const coder = new BorshCoder(idlJson as unknown as Idl);

/**
 * Build an instruction from the IDL: accounts are placed in IDL order with the IDL's signer and
 * writable flags, so a misspelled or missing account fails loudly here instead of on chain.
 */
export function instruction(
  name: string,
  accounts: Record<string, PublicKey>,
  args: Record<string, unknown> = {},
): TransactionInstruction {
  const definition = IDL.instructions.find((i) => i.name === name);
  if (!definition) throw new FutraError(`Jupiter Perps IDL has no instruction ${name}`);
  const expected = new Set(definition.accounts.map((a) => a.name));
  const unknown = Object.keys(accounts).filter((k) => !expected.has(k));
  if (unknown.length) throw new FutraError(`${name}: unexpected accounts ${unknown.join(', ')}`);
  const keys: AccountMeta[] = definition.accounts.map((a) => {
    const pubkey = accounts[a.name];
    if (pubkey) return { pubkey, isWritable: a.isMut, isSigner: a.isSigner };
    // Anchor encodes an absent optional account as the program id.
    if (a.isOptional) return { pubkey: PROGRAM_ID, isWritable: false, isSigner: false };
    throw new FutraError(`${name}: missing account ${a.name}`);
  });
  return new TransactionInstruction({ programId: PROGRAM_ID, keys, data: coder.instruction.encode(name, args) });
}

export function decodeAccount<T>(name: 'Pool' | 'Custody' | 'Position', data: Buffer): T {
  return coder.accounts.decode<T>(name, data);
}

export function accountDiscriminator(name: 'Position'): Buffer {
  return BorshAccountsCoder.accountDiscriminator(name);
}

export const u64 = (value: bigint): BN => new BN(value.toString());
export const toBigInt = (value: BN): bigint => BigInt(value.toString());
export const sideArg = (side: Side) => (side === 'long' ? { long: {} } : { short: {} });

/** Fields of the program's accounts that Futra reads. */
export interface PoolAccount {
  custodies: PublicKey[];
}

export interface CustodyAccount {
  mint: PublicKey;
  tokenAccount: PublicKey;
  decimals: number;
  isStable: boolean;
  dovesAgOracle: PublicKey;
  oracle: { oracleAccount: PublicKey };
  permissions: { allowIncreasePosition: boolean };
  decreasePositionBps: BN;
  pricing: { tradeImpactFeeScalar: BN; maxLeverage: BN };
  assets: { owned: BN; locked: BN };
}

export interface PositionAccount {
  owner: PublicKey;
  pool: PublicKey;
  custody: PublicKey;
  collateralCustody: PublicKey;
  openTime: BN;
  updateTime: BN;
  side: { long?: object; short?: object };
  price: BN;
  sizeUsd: BN;
  collateralUsd: BN;
  realisedPnlUsd: BN;
}
