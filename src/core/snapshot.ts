import { readFile, writeFile } from 'node:fs/promises';
import { gunzipSync, gzipSync } from 'node:zlib';
import { FutraError } from './errors.js';
import type { Impersonation, Provenance, SyntheticWrite } from './provenance.js';

export const SNAPSHOT_VERSION = 2;

export interface SnapshotAccount {
  address: string;
  lamports: bigint;
  data: Uint8Array;
  owner: string;
  executable: boolean;
  provenance: Provenance;
}

/**
 * A complete, portable copy of a fork: program bytes, every tracked account with its provenance,
 * the clock, and the audit logs. Restoring one needs no network access, so runs started from the
 * same snapshot are reproducible bit for bit.
 */
export interface Snapshot {
  version: typeof SNAPSHOT_VERSION;
  /** Slot of the first mainnet fetch (0 for a fork that never fetched). */
  forkSlot: number;
  clock: { slot: bigint; unixTimestamp: bigint };
  programs: { address: string; elf: Uint8Array }[];
  /** Sorted by address. */
  accounts: SnapshotAccount[];
  synthetic: SyntheticWrite[];
  impersonations: Impersonation[];
  /** Addresses confirmed not to exist on mainnet, so restored forks never fetch them again. */
  absent: string[];
  /** Free-form metadata saved with the fork, e.g. which market a snapshot was taken for. */
  labels: Record<string, string>;
}

/** Serialise to gzipped JSON. The output is deterministic for a given snapshot. */
export function encodeSnapshot(snapshot: Snapshot): Buffer {
  const json = JSON.stringify({
    version: snapshot.version,
    forkSlot: snapshot.forkSlot,
    clock: { slot: snapshot.clock.slot.toString(), unixTimestamp: snapshot.clock.unixTimestamp.toString() },
    programs: snapshot.programs.map((p) => ({ address: p.address, elf: base64(p.elf) })),
    accounts: snapshot.accounts.map((a) => ({
      address: a.address,
      lamports: a.lamports.toString(),
      data: base64(a.data),
      owner: a.owner,
      executable: a.executable,
      provenance: a.provenance,
    })),
    synthetic: snapshot.synthetic.map((s) => ({ ...s, slot: s.slot.toString() })),
    impersonations: snapshot.impersonations,
    absent: snapshot.absent,
    labels: snapshot.labels,
  });
  return gzipSync(json, { level: 6 });
}

export function decodeSnapshot(bytes: Uint8Array): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(gunzipSync(bytes).toString('utf8'));
  } catch (cause) {
    throw new FutraError('not a Futra snapshot (expected gzipped JSON)', { cause });
  }
  const j = raw as Encoded<Snapshot>;
  if (j.version !== SNAPSHOT_VERSION) {
    throw new FutraError(
      `unsupported snapshot version ${String(j.version)} (this Futra reads version ${SNAPSHOT_VERSION})`,
    );
  }
  return {
    version: SNAPSHOT_VERSION,
    forkSlot: j.forkSlot,
    clock: { slot: BigInt(j.clock.slot), unixTimestamp: BigInt(j.clock.unixTimestamp) },
    programs: j.programs.map((p) => ({ address: p.address, elf: Buffer.from(p.elf, 'base64') })),
    accounts: j.accounts.map((a) => ({ ...a, lamports: BigInt(a.lamports), data: Buffer.from(a.data, 'base64') })),
    synthetic: j.synthetic.map((s) => ({ ...s, slot: BigInt(s.slot) })),
    impersonations: j.impersonations,
    absent: j.absent,
    labels: j.labels,
  };
}

export async function writeSnapshot(path: string, snapshot: Snapshot): Promise<void> {
  await writeFile(path, encodeSnapshot(snapshot));
}

export async function readSnapshot(path: string): Promise<Snapshot> {
  return decodeSnapshot(await readFile(path));
}

/** The JSON form of `T`: bigints and byte arrays become strings. */
type Encoded<T> = T extends bigint | Uint8Array
  ? string
  : T extends (infer U)[]
    ? Encoded<U>[]
    : T extends object
      ? { [K in keyof T]: Encoded<T[K]> }
      : T;

function base64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
}
