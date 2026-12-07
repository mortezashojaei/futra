import { gzipSync, gunzipSync } from 'node:zlib';
import { readFile, writeFile } from 'node:fs/promises';
import type { Provenance } from './fork.js';

/**
 * A complete, portable copy of a fork: program bytes, every tracked account with its provenance,
 * and the clock. Restoring it needs no network access, which makes scenarios reproducible in CI.
 */
export interface Snapshot {
  version: 1;
  forkSlot: number;
  clock: { slot: bigint; unixTimestamp: bigint };
  programs: { id: string; elf: Buffer }[];
  accounts: {
    key: string;
    lamports: bigint;
    data: Buffer;
    owner: string;
    executable: boolean;
    provenance: Provenance;
  }[];
  /** Append-only log of direct writes made before the snapshot was taken. */
  synthetic?: { key: string; reason: string; slot: string }[];
  /** Accounts confirmed absent on mainnet at fork time (lets restored forks run fully offline). */
  absent?: string[];
}

export function encodeSnapshot(s: Snapshot): Buffer {
  const json = JSON.stringify({
    version: s.version,
    forkSlot: s.forkSlot,
    clock: { slot: s.clock.slot.toString(), unixTimestamp: s.clock.unixTimestamp.toString() },
    programs: s.programs.map((p) => ({ id: p.id, elf: p.elf.toString('base64') })),
    accounts: s.accounts.map((a) => ({ ...a, lamports: a.lamports.toString(), data: a.data.toString('base64') })),
    synthetic: s.synthetic ?? [],
    absent: s.absent ?? [],
  });
  return gzipSync(json, { level: 6 });
}

export function decodeSnapshot(buf: Buffer): Snapshot {
  const j = JSON.parse(gunzipSync(buf).toString('utf8'));
  if (j.version !== 1) throw new Error(`unsupported snapshot version ${j.version}`);
  return {
    version: 1,
    forkSlot: j.forkSlot,
    clock: { slot: BigInt(j.clock.slot), unixTimestamp: BigInt(j.clock.unixTimestamp) },
    programs: j.programs.map((p: { id: string; elf: string }) => ({ id: p.id, elf: Buffer.from(p.elf, 'base64') })),
    accounts: j.accounts.map((a: Record<string, unknown>) => ({
      ...a,
      lamports: BigInt(a.lamports as string),
      data: Buffer.from(a.data as string, 'base64'),
    })),
    synthetic: j.synthetic ?? [],
    absent: j.absent ?? [],
  };
}

export async function writeSnapshot(path: string, s: Snapshot) {
  await writeFile(path, encodeSnapshot(s));
}

export async function readSnapshot(path: string): Promise<Snapshot> {
  return decodeSnapshot(await readFile(path));
}
