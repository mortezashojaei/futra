import { LiteSVM, Clock, FailedTransactionMetadata, TransactionMetadata } from 'litesvm';
import { address, getTransactionDecoder, lamports as toLamports } from '@solana/kit';
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  TransactionInstruction,
} from '@solana/web3.js';
import {
  ACCOUNT_SIZE,
  AccountLayout,
  NATIVE_MINT,
  TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
} from '@solana/spl-token';
import { createHash } from 'node:crypto';
import { ErrorRegistry, type DecodedError } from './errors.js';
import { readSnapshot, writeSnapshot, type Snapshot } from './snapshot.js';

export const DEFAULT_RPC = 'https://api.mainnet-beta.solana.com';
const BPF_UPGRADEABLE_LOADER = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');
/** Mainnet targets ~400ms slots. Used only to keep slot and unix time moving together. */
const SLOTS_PER_SECOND = 2.5;

/** Where the current bytes of an account came from. */
export type Provenance =
  | { kind: 'mainnet'; slot: number }
  | { kind: 'program' } // written by a transaction executed locally
  | { kind: 'synthetic'; reason: string }; // written directly by a cheat (not a protocol transition)

export interface LocalAccount {
  lamports: bigint;
  data: Buffer;
  owner: PublicKey;
  executable: boolean;
}

export interface SendOptions {
  /** Real keypairs that sign. */
  signers?: Keypair[];
  /**
   * Accounts that must appear as signers without their private key (e.g. a protocol keeper).
   * Works because the local VM runs with signature verification disabled; the program still
   * sees `is_signer = true` and runs all of its own authority checks.
   */
  impersonate?: PublicKey[];
  computeUnits?: number;
}

export interface TxResult {
  ok: boolean;
  signature: string;
  logs: string[];
  computeUnits: bigint;
  error?: DecodedError;
}

export class TxError extends Error {
  constructor(public result: TxResult) {
    super(`transaction failed: ${result.error?.name ?? result.error?.message ?? 'unknown error'}`);
  }
}

export interface ForkOptions {
  rpcUrl?: string;
}

/**
 * A local, in-process copy of mainnet state executing original program bytes in LiteSVM.
 *
 * Every account carries provenance, so a run can always say which inputs were real mainnet state,
 * which were produced by executing programs, and which were written synthetically.
 */
export class Fork {
  svm: LiteSVM;
  readonly rpc: Connection;
  readonly errors = new ErrorRegistry();
  readonly provenance = new Map<string, Provenance>();
  private syntheticLog: { key: string; reason: string; slot: string }[] = [];
  private impersonationLog = new Map<string, number>();
  /** Accounts confirmed not to exist on mainnet when fetched, so they are never fetched again. */
  private absent = new Set<string>();
  /** Program id -> ELF bytes (kept so snapshots can be restored without network access). */
  readonly programs = new Map<string, Buffer>();
  /** Slot of the first mainnet fetch. */
  forkSlot = 0;
  readonly payer: Keypair;
  private payerSeed = 0;

  private constructor(rpcUrl: string, payer?: Keypair) {
    this.rpc = new Connection(rpcUrl, 'confirmed');
    this.svm = Fork.newVm();
    this.payer = payer ?? Keypair.fromSeed(seed32('marketforge:payer'));
    this.fundPayer();
  }

  static async create(opts: ForkOptions = {}): Promise<Fork> {
    return new Fork(opts.rpcUrl || process.env.MARKETFORGE_RPC_URL || DEFAULT_RPC);
  }

  private static newVm(): LiteSVM {
    return new LiteSVM().withSigverify(false).withBlockhashCheck(false).withTransactionHistory(0n);
  }

  private fundPayer() {
    this.setAccountRaw(this.payer.publicKey, {
      lamports: 1_000_000n * 10n ** 9n,
      data: Buffer.alloc(0),
      owner: PublicKey.default,
      executable: false,
    });
    this.provenance.set(this.payer.publicKey.toBase58(), { kind: 'synthetic', reason: 'fee payer' });
  }

  // ---------------------------------------------------------------- loading mainnet state

  /**
   * Fetch accounts from mainnet in batches of 100. Each batch comes from one RPC call, so all
   * accounts in it reflect the same slot. Accounts already present locally are skipped unless
   * `refresh` is set.
   */
  async load(keys: PublicKey[], { refresh = false } = {}): Promise<number> {
    const want = dedupe(keys).filter((k) => refresh || (!this.provenance.has(k.toBase58()) && !this.absent.has(k.toBase58())));
    let slot = 0;
    for (let i = 0; i < want.length; i += 100) {
      const batch = want.slice(i, i + 100);
      const res = await withRetry(() => this.rpc.getMultipleAccountsInfoAndContext(batch));
      slot = res.context.slot;
      res.value.forEach((acc, j) => {
        const key = batch[j];
        if (!acc) {
          this.absent.add(key.toBase58());
          return;
        }
        this.absent.delete(key.toBase58());
        this.setAccountRaw(key, { lamports: BigInt(acc.lamports), data: acc.data, owner: acc.owner, executable: acc.executable });
        this.provenance.set(key.toBase58(), { kind: 'mainnet', slot: res.context.slot });
      });
    }
    if (!this.forkSlot && slot) {
      this.forkSlot = slot;
      const blockTime = await this.rpc.getBlockTime(slot).catch(() => null);
      this.setClock({ slot: BigInt(slot), unixTimestamp: BigInt(blockTime ?? Math.floor(Date.now() / 1000)) });
    }
    return slot;
  }

  /** Load an upgradeable program's current executable bytes from mainnet. */
  async loadProgram(programId: PublicKey): Promise<void> {
    if (this.programs.has(programId.toBase58())) return;
    const prog = await withRetry(() => this.rpc.getAccountInfo(programId));
    if (!prog) throw new Error(`program ${programId.toBase58()} not found on mainnet`);
    if (!prog.owner.equals(BPF_UPGRADEABLE_LOADER)) throw new Error(`program ${programId.toBase58()} is not upgradeable-loader owned`);
    const programData = new PublicKey(prog.data.subarray(4, 36));
    const pd = await withRetry(() => this.rpc.getAccountInfo(programData));
    if (!pd) throw new Error(`program data for ${programId.toBase58()} not found`);
    // UpgradeableLoaderState::ProgramData header: 4 (tag) + 8 (slot) + 1 + 32 (authority option)
    this.addProgram(programId, pd.data.subarray(45));
  }

  addProgram(programId: PublicKey, elf: Uint8Array) {
    const bytes = Buffer.from(elf);
    this.svm.addProgram(address(programId.toBase58()), bytes);
    this.programs.set(programId.toBase58(), bytes);
  }

  // ---------------------------------------------------------------- accounts

  getAccount(key: PublicKey): LocalAccount | null {
    const a = this.svm.getAccount(address(key.toBase58()));
    if (!a.exists) return null;
    return { lamports: BigInt(a.lamports), data: Buffer.from(a.data), owner: new PublicKey(a.programAddress), executable: a.executable };
  }

  mustGetAccount(key: PublicKey): LocalAccount {
    const a = this.getAccount(key);
    if (!a) throw new Error(`account ${key.toBase58()} is not in the fork`);
    return a;
  }

  /** Overwrite an account directly. Recorded as a synthetic input. */
  setAccount(key: PublicKey, account: Partial<LocalAccount> & { data: Uint8Array }, reason: string) {
    const prev = this.getAccount(key);
    this.setAccountRaw(key, {
      lamports: account.lamports ?? prev?.lamports ?? this.rentExempt(account.data.length),
      data: Buffer.from(account.data),
      owner: account.owner ?? prev?.owner ?? PublicKey.default,
      executable: account.executable ?? prev?.executable ?? false,
    });
    this.provenance.set(key.toBase58(), { kind: 'synthetic', reason });
    this.syntheticLog.push({ key: key.toBase58(), reason, slot: this.slot().toString() });
  }

  /** Patch bytes of an existing account in place. Recorded as a synthetic input. */
  patchAccount(key: PublicKey, reason: string, mutate: (data: Buffer) => void) {
    const acc = this.mustGetAccount(key);
    mutate(acc.data);
    this.setAccount(key, acc, reason);
  }

  private setAccountRaw(key: PublicKey, a: LocalAccount) {
    this.svm.setAccount({
      address: address(key.toBase58()),
      lamports: toLamports(a.lamports),
      data: new Uint8Array(a.data),
      programAddress: address(a.owner.toBase58()),
      executable: a.executable,
      space: BigInt(a.data.length),
    } as never);
  }

  /**
   * Run `fn`, then put the listed accounts (bytes and provenance) back as they were.
   * Used for what-if probes such as searching for a liquidation price.
   */
  withRollback<T>(keys: PublicKey[], fn: () => T): T {
    const saved = keys.map((k) => [k, this.getAccount(k), this.provenance.get(k.toBase58())] as const);
    try {
      return fn();
    } finally {
      for (const [k, acc, prov] of saved) {
        if (acc) this.setAccountRaw(k, acc);
        if (prov) this.provenance.set(k.toBase58(), prov);
      }
    }
  }

  rentExempt(len: number): bigint {
    return this.svm.minimumBalanceForRentExemption(BigInt(len));
  }

  // ---------------------------------------------------------------- funding cheats

  airdrop(key: PublicKey, sol: number) {
    const prev = this.getAccount(key);
    const add = BigInt(Math.round(sol * 1e9));
    this.setAccount(key, { lamports: (prev?.lamports ?? 0n) + add, data: prev?.data ?? Buffer.alloc(0), owner: prev?.owner ?? PublicKey.default }, `airdrop ${sol} SOL`);
  }

  /**
   * Give `owner` an associated token account holding `amount` base units of `mint`.
   * This mints tokens out of thin air: it is a synthetic input and is recorded as such.
   */
  setTokenBalance(owner: PublicKey, mint: PublicKey, amount: bigint): PublicKey {
    const ata = getAssociatedTokenAddressSync(mint, owner, true);
    const data = Buffer.alloc(ACCOUNT_SIZE);
    const native = mint.equals(NATIVE_MINT);
    const rent = this.rentExempt(ACCOUNT_SIZE);
    AccountLayout.encode(
      {
        mint,
        owner,
        amount,
        delegateOption: 0,
        delegate: PublicKey.default,
        state: 1,
        isNativeOption: native ? 1 : 0,
        isNative: native ? rent : 0n,
        delegatedAmount: 0n,
        closeAuthorityOption: 0,
        closeAuthority: PublicKey.default,
      },
      data,
    );
    this.setAccount(ata, { lamports: native ? rent + amount : rent, data, owner: TOKEN_PROGRAM_ID }, `token balance ${amount} of ${mint.toBase58()}`);
    return ata;
  }

  tokenBalance(tokenAccount: PublicKey): bigint {
    const a = this.getAccount(tokenAccount);
    if (!a || a.data.length < ACCOUNT_SIZE) return 0n;
    return AccountLayout.decode(a.data).amount;
  }

  /** Deterministic keypair from a label, so scenario addresses (and PDAs) are reproducible. */
  keypair(label: string): Keypair {
    return Keypair.fromSeed(seed32(`marketforge:${label}`));
  }

  // ---------------------------------------------------------------- time

  now(): bigint {
    return this.svm.getClock().unixTimestamp;
  }

  slot(): bigint {
    return this.svm.getClock().slot;
  }

  setClock({ unixTimestamp, slot }: { unixTimestamp?: bigint; slot?: bigint }) {
    const c = this.svm.getClock();
    this.svm.setClock(new Clock(slot ?? c.slot, c.epochStartTimestamp, c.epoch, c.leaderScheduleEpoch, unixTimestamp ?? c.unixTimestamp));
  }

  /** Move time forward; the slot advances proportionally (~400ms per slot). */
  advance(seconds: number) {
    if (seconds < 0) throw new Error('cannot move time backwards');
    const c = this.svm.getClock();
    this.setClock({
      unixTimestamp: c.unixTimestamp + BigInt(Math.round(seconds)),
      slot: c.slot + BigInt(Math.max(1, Math.round(seconds * SLOTS_PER_SECOND))),
    });
  }

  // ---------------------------------------------------------------- execution

  private buildTx(ixs: TransactionInstruction[], opts: SendOptions) {
    const tx = new Transaction();
    tx.feePayer = this.payer.publicKey;
    tx.recentBlockhash = this.svm.latestBlockhash();
    tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: opts.computeUnits ?? 1_400_000 }), ...ixs);
    tx.partialSign(this.payer, ...(opts.signers ?? []));
    for (const k of opts.impersonate ?? []) tx.addSignature(k, Buffer.alloc(64));
    const wire = tx.serialize({ requireAllSignatures: false, verifySignatures: false });
    return { tx, kitTx: getTransactionDecoder().decode(wire) };
  }

  private writableKeys(tx: Transaction): string[] {
    return tx.compileMessage().accountKeys.filter((_, i) => tx.compileMessage().isAccountWritable(i)).map((k) => k.toBase58());
  }

  /** Execute instructions. Throws `TxError` on failure unless `allowFailure` is set. */
  send(ixs: TransactionInstruction[], opts: SendOptions & { allowFailure?: boolean } = {}): TxResult {
    const { tx, kitTx } = this.buildTx(ixs, opts);
    const r = this.svm.sendTransaction(kitTx as never);
    this.svm.expireBlockhash();
    const result = this.toResult(r, tx);
    if (result.ok) {
      for (const k of this.writableKeys(tx)) {
        if (this.getAccount(new PublicKey(k))) this.provenance.set(k, { kind: 'program' });
      }
      for (const k of opts.impersonate ?? []) {
        const key = k.toBase58();
        this.impersonationLog.set(key, (this.impersonationLog.get(key) ?? 0) + 1);
      }
    }
    if (!result.ok && !opts.allowFailure) throw new TxError(result);
    return result;
  }

  /** Execute without committing any state change. */
  simulate(ixs: TransactionInstruction[], opts: SendOptions = {}): TxResult {
    const { tx, kitTx } = this.buildTx(ixs, opts);
    const r = this.svm.simulateTransaction(kitTx as never);
    if (r instanceof FailedTransactionMetadata) return this.toResult(r, tx);
    return this.toResult(r.meta(), tx);
  }

  private toResult(r: TransactionMetadata | FailedTransactionMetadata, tx: Transaction): TxResult {
    const sig = tx.signatures[0]?.signature;
    const signature = sig ? toBase58(sig) : '';
    if (r instanceof FailedTransactionMetadata) {
      const meta = r.meta();
      const logs = meta.logs();
      return { ok: false, signature, logs, computeUnits: meta.computeUnitsConsumed(), error: this.errors.decode(r.err(), logs) };
    }
    return { ok: true, signature, logs: r.logs(), computeUnits: r.computeUnitsConsumed() };
  }

  // ---------------------------------------------------------------- snapshots

  snapshot(): Snapshot {
    const accounts: Snapshot['accounts'] = [];
    for (const [key, provenance] of this.provenance) {
      const a = this.getAccount(new PublicKey(key));
      if (!a) continue;
      accounts.push({ key, lamports: a.lamports, data: a.data, owner: a.owner.toBase58(), executable: a.executable, provenance });
    }
    accounts.sort((x, y) => (x.key < y.key ? -1 : 1));
    const c = this.svm.getClock();
    return {
      version: 1,
      forkSlot: this.forkSlot,
      clock: { slot: c.slot, unixTimestamp: c.unixTimestamp },
      programs: [...this.programs].map(([id, elf]) => ({ id, elf })),
      accounts,
      synthetic: [...this.syntheticLog],
      absent: [...this.absent].sort(),
    };
  }

  /** Replace all local state (programs, accounts, clock, synthetic-input log) with a snapshot. */
  restore(snap: Snapshot) {
    this.svm = Fork.newVm();
    this.provenance.clear();
    this.syntheticLog = [...(snap.synthetic ?? [])];
    this.absent = new Set(snap.absent ?? []);
    for (const { id, elf } of snap.programs) this.addProgram(new PublicKey(id), elf);
    for (const a of snap.accounts) {
      this.setAccountRaw(new PublicKey(a.key), { lamports: a.lamports, data: Buffer.from(a.data), owner: new PublicKey(a.owner), executable: a.executable });
      this.provenance.set(a.key, a.provenance);
    }
    if (!this.provenance.has(this.payer.publicKey.toBase58())) this.fundPayer();
    this.forkSlot = snap.forkSlot;
    this.setClock(snap.clock);
  }

  /** Content hash over all tracked accounts and the clock: equal hashes mean equal state. */
  stateHash(): string {
    const h = createHash('sha256');
    const snap = this.snapshot();
    h.update(`${snap.clock.slot}:${snap.clock.unixTimestamp}`);
    for (const a of snap.accounts) h.update(a.key).update(a.owner).update(String(a.lamports)).update(a.data);
    return h.digest('hex');
  }

  async save(path: string) {
    await writeSnapshot(path, this.snapshot());
  }

  static async fromSnapshot(path: string, opts: ForkOptions = {}): Promise<Fork> {
    const f = await Fork.create(opts);
    f.restore(await readSnapshot(path));
    return f;
  }

  /**
   * Every direct write made to the fork since it was created (or since the restored snapshot was
   * taken, which carries its own log). Unlike `provenance`, which describes each account's current
   * bytes, this log is append-only: funding a trader stays recorded after a program spends it.
   */
  syntheticInputs(): { key: string; reason: string; slot: string }[] {
    return [...this.syntheticLog];
  }

  /** Signers whose signature was impersonated in committed transactions, with counts. */
  impersonations(): { key: string; transactions: number }[] {
    return [...this.impersonationLog].map(([key, transactions]) => ({ key, transactions }));
  }
}

function seed32(label: string): Uint8Array {
  return createHash('sha256').update(label).digest();
}

function dedupe(keys: PublicKey[]): PublicKey[] {
  const seen = new Set<string>();
  return keys.filter((k) => (seen.has(k.toBase58()) ? false : (seen.add(k.toBase58()), true)));
}

async function withRetry<T>(fn: () => Promise<T>, attempts = 5): Promise<T> {
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      await new Promise((r) => setTimeout(r, 500 * 2 ** i));
    }
  }
  throw last;
}

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function toBase58(bytes: Uint8Array): string {
  let n = BigInt('0x' + (Buffer.from(bytes).toString('hex') || '0'));
  let s = '';
  while (n > 0n) {
    s = B58[Number(n % 58n)] + s;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    s = '1' + s;
  }
  return s;
}
