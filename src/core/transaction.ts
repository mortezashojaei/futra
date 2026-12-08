import type { Keypair } from '@solana/web3.js';
import type { AddressLike } from './address.js';
import type { ProgramError } from './errors.js';

export interface SendOptions {
  /** Keypairs that sign for real. The fork's fee payer always signs. */
  signers?: readonly Keypair[];
  /**
   * Accounts that must appear as signers without their private key, such as a protocol keeper
   * or market operator. The fork runs with signature verification off, so the program sees
   * `is_signer = true` and still runs every authority check it has. Each use is recorded.
   */
  impersonate?: readonly AddressLike[];
  /** Compute-unit limit for the transaction. Default 1,400,000 (the maximum). */
  computeUnitLimit?: number;
}

interface TransactionOutcome {
  signature: string;
  logs: string[];
  computeUnits: number;
}

export interface SuccessfulTransaction extends TransactionOutcome {
  ok: true;
  /** Bytes the last instruction returned with `set_return_data` (empty when none). */
  returnData: Uint8Array;
}

export interface FailedTransaction extends TransactionOutcome {
  ok: false;
  error: ProgramError;
}

export type TransactionResult = SuccessfulTransaction | FailedTransaction;
