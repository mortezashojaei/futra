/** Where the current bytes of an account came from. */
export type Provenance =
  /** Fetched from mainnet at this slot and not modified since. */
  | { kind: 'mainnet'; slot: number }
  /** Last written by a transaction executed in the fork. */
  | { kind: 'executed' }
  /** Last written directly, outside any program (a cheat). */
  | { kind: 'synthetic'; reason: string };

/** Why a direct write was made: a stable `kind` to group by, plus free-form detail. */
export interface SyntheticReason {
  /** Stable category, e.g. `token-balance`, `mint-supply`, `oracle-price`, `lamports`. */
  kind: string;
  /** Human-readable specifics, e.g. `SOL 142.10`. */
  detail?: string;
}

/** One entry of the append-only log of direct writes. */
export interface SyntheticWrite extends SyntheticReason {
  address: string;
  /** Fork slot at the time of the write. */
  slot: bigint;
}

/** A signer whose signature was impersonated, with the number of committed transactions. */
export interface Impersonation {
  address: string;
  transactions: number;
}

export function describeReason(reason: SyntheticReason): string {
  return reason.detail ? `${reason.kind}: ${reason.detail}` : reason.kind;
}
