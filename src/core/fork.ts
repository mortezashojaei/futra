import { createHash } from 'node:crypto';
import { address, getTransactionDecoder, lamports as kitLamports } from '@solana/kit';
import {
  ACCOUNT_SIZE,
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
  NATIVE_MINT,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from '@solana/spl-token';
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  type TransactionInstruction,
} from '@solana/web3.js';
import bs58 from 'bs58';
import { Clock, FailedTransactionMetadata, LiteSVM, type TransactionMetadata } from 'litesvm';
import { type AddressLike, readPublicKey, toBase58, toPublicKey } from './address.js';
import { AccountNotFoundError, FutraError, ProgramErrorDecoder, TransactionFailedError } from './errors.js';
import {
  describeReason,
  type Impersonation,
  type Provenance,
  type SyntheticReason,
  type SyntheticWrite,
} from './provenance.js';
import { redactRpcUrl, resolveRpcUrl, withRetry } from './rpc.js';
import { readSnapshot, SNAPSHOT_VERSION, type Snapshot, type SnapshotAccount, writeSnapshot } from './snapshot.js';
import type { FailedTransaction, SendOptions, SuccessfulTransaction, TransactionResult } from './transaction.js';

const BPF_LOADER_UPGRADEABLE = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');
const BPF_LOADER_2 = new PublicKey('BPFLoader2111111111111111111111111111111111');
/** UpgradeableLoaderState::ProgramData header: tag u32, slot u64, Option<Pubkey> authority. */
const PROGRAM_DATA_HEADER = 4 + 8 + 1 + 32;
/** Mainnet targets 400 ms slots; used to keep slot and unix time moving together. */
const SLOTS_PER_SECOND = 2.5;
const FETCH_BATCH = 100;
const MAX_COMPUTE_UNITS = 1_400_000;
const PAYER_BALANCE = 1_000_000n * 1_000_000_000n;

/** SPL token account layout offsets shared by Token and Token-2022. */
const TOKEN_ACCOUNT = { mint: 0, owner: 32, amount: 64 } as const;
const MINT = { supply: 36, decimals: 44 } as const;

/** An account as the fork stores it. */
export interface Account {
  lamports: bigint;
  data: Buffer;
  owner: PublicKey;
  executable: boolean;
}

export interface ForkOptions {
  /** Mainnet RPC used to fetch accounts. Default: `FUTRA_RPC_URL`, then the public endpoint. */
  rpcUrl?: string;
}

interface UndoEntry {
  account: Account | null;
  provenance: Provenance | undefined;
  absent: boolean;
}

interface UndoFrame {
  accounts: Map<string, UndoEntry>;
  clock: { slot: bigint; unixTimestamp: bigint };
  syntheticLength: number;
  impersonations: Map<string, number>;
  forkSlot: number;
}

/**
 * A local copy of mainnet that executes original program bytes in an in-process SVM (LiteSVM).
 *
 * Every account carries provenance, and every direct write and impersonated signature is
 * logged, so a run can always say which of its inputs were real mainnet state, which were
 * produced by programs, and which were made up.
 *
 * Network access happens only in `fetch` and `fetchProgram`. Everything else is synchronous,
 * local and deterministic.
 */
export class Fork {
  /** Program errors are decoded through this registry; adapters register their IDLs here. */
  readonly errors = new ProgramErrorDecoder();
  /** Fee payer for every transaction. Funded synthetically; never seen by protocol logic. */
  readonly payer: Keypair = Keypair.fromSeed(seed('payer'));
  readonly rpcUrl: string;

  #vm: LiteSVM = Fork.#newVm();
  #rpc: Connection | undefined;
  #forkSlot = 0;
  readonly #programs = new Map<string, Buffer>();
  readonly #provenance = new Map<string, Provenance>();
  readonly #absent = new Set<string>();
  #synthetic: SyntheticWrite[] = [];
  #impersonations = new Map<string, number>();
  readonly #labels = new Map<string, string>();
  readonly #undo: UndoFrame[] = [];

  constructor(options: ForkOptions = {}) {
    this.rpcUrl = resolveRpcUrl(options.rpcUrl);
    this.#fundPayer();
  }

  /** A fork holding exactly the state of `snapshot`. */
  static fromSnapshot(snapshot: Snapshot, options: ForkOptions = {}): Fork {
    const fork = new Fork(options);
    fork.restore(snapshot);
    return fork;
  }

  /** Read a snapshot file written by `save`. */
  static async open(path: string, options: ForkOptions = {}): Promise<Fork> {
    return Fork.fromSnapshot(await readSnapshot(path), options);
  }

  static #newVm(): LiteSVM {
    return new LiteSVM().withSigverify(false).withBlockhashCheck(false).withTransactionHistory(0n);
  }

  /** Mainnet connection, created on first use. */
  get rpc(): Connection {
    // Rate limits are retried by `query`, quietly, instead of by web3.js on stderr.
    this.#rpc ??= new Connection(this.rpcUrl, { commitment: 'confirmed', disableRetryOnRateLimit: true });
    return this.#rpc;
  }

  /**
   * Call mainnet with retries on transient failures (rate limits, 5xx). Failures are rethrown as
   * `FutraError` naming the endpoint with its API key redacted.
   */
  async query<T>(request: (rpc: Connection) => Promise<T>): Promise<T> {
    try {
      return await withRetry(() => request(this.rpc));
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      const hint = /getProgramAccounts|secondary indexes|-32010|410/i.test(message)
        ? ' (this needs an RPC that serves getProgramAccounts: set FUTRA_RPC_URL or --rpc)'
        : '';
      throw new FutraError(`mainnet RPC ${redactRpcUrl(this.rpcUrl)} failed: ${message}${hint}`, { cause });
    }
  }

  /** Slot of the first mainnet fetch, 0 until something is fetched. */
  get forkSlot(): number {
    return this.#forkSlot;
  }

  /** The underlying LiteSVM instance. Writes made through it bypass provenance tracking. */
  get vm(): LiteSVM {
    return this.#vm;
  }

  // ------------------------------------------------------------------ mainnet

  /**
   * Copy accounts from mainnet. Each batch of 100 comes from one RPC call, so accounts in a batch
   * share a slot. Accounts already in the fork, or known not to exist, are skipped unless
   * `refresh` is set. The first fetch also sets the fork's clock to that slot's block time.
   */
  async fetch(addresses: readonly AddressLike[], { refresh = false } = {}): Promise<void> {
    const wanted = unique(addresses.map(toBase58)).filter(
      (key) => refresh || (!this.#provenance.has(key) && !this.#absent.has(key)),
    );
    for (let i = 0; i < wanted.length; i += FETCH_BATCH) {
      const batch = wanted.slice(i, i + FETCH_BATCH);
      const { context, value } = await this.query((rpc) =>
        rpc.getMultipleAccountsInfoAndContext(batch.map((key) => new PublicKey(key))),
      );
      batch.forEach((key, j) => {
        this.#touch(key);
        const info = value[j];
        if (!info) {
          this.#absent.add(key);
          return;
        }
        this.#absent.delete(key);
        this.#write(key, {
          lamports: BigInt(info.lamports),
          data: Buffer.from(info.data),
          owner: info.owner,
          executable: info.executable,
        });
        this.#provenance.set(key, { kind: 'mainnet', slot: context.slot });
      });
      if (this.#forkSlot === 0) await this.#startClockAt(context.slot);
    }
  }

  /** Load a deployed program's current executable from mainnet (upgradeable or BPF loader 2). */
  async fetchProgram(programId: AddressLike): Promise<void> {
    const id = toPublicKey(programId);
    if (this.hasProgram(id)) return;
    const account = await this.query((rpc) => rpc.getAccountInfo(id));
    if (!account) throw new FutraError(`program ${id.toBase58()} does not exist on mainnet`);
    if (account.owner.equals(BPF_LOADER_2)) {
      this.addProgram(id, account.data);
      return;
    }
    if (!account.owner.equals(BPF_LOADER_UPGRADEABLE)) {
      throw new FutraError(`${id.toBase58()} is not a BPF program (owner ${account.owner.toBase58()})`);
    }
    const programData = readPublicKey(account.data, 4);
    const data = await this.query((rpc) => rpc.getAccountInfo(programData));
    if (!data) throw new FutraError(`program data ${programData.toBase58()} for ${id.toBase58()} does not exist`);
    this.addProgram(id, data.data.subarray(PROGRAM_DATA_HEADER));
  }

  /** Deploy program bytes at `programId`. */
  addProgram(programId: AddressLike, elf: Uint8Array): void {
    const key = toBase58(programId);
    const bytes = Buffer.from(elf);
    this.#vm.addProgram(address(key), bytes);
    this.#programs.set(key, bytes);
  }

  hasProgram(programId: AddressLike): boolean {
    return this.#programs.has(toBase58(programId));
  }

  async #startClockAt(slot: number): Promise<void> {
    this.#forkSlot = slot;
    const blockTime = await this.query((rpc) => rpc.getBlockTime(slot)).catch(() => null);
    this.setClock({ slot: BigInt(slot), unixTimestamp: BigInt(blockTime ?? Math.floor(Date.now() / 1000)) });
  }

  // ------------------------------------------------------------------ accounts

  getAccount(target: AddressLike): Account | null {
    const a = this.#vm.getAccount(address(toBase58(target)));
    // An account with no lamports does not exist on Solana.
    if (!a.exists || BigInt(a.lamports) === 0n) return null;
    return {
      lamports: BigInt(a.lamports),
      data: Buffer.from(a.data),
      owner: new PublicKey(a.programAddress),
      executable: a.executable,
    };
  }

  /** Like `getAccount`, but throws `AccountNotFoundError` when the account is missing. */
  requireAccount(target: AddressLike, hint?: string): Account {
    const account = this.getAccount(target);
    if (!account) throw new AccountNotFoundError(toBase58(target), hint);
    return account;
  }

  provenanceOf(target: AddressLike): Provenance | undefined {
    return this.#provenance.get(toBase58(target));
  }

  /** True when a fetch found that the account does not exist on mainnet. */
  isKnownAbsent(target: AddressLike): boolean {
    return this.#absent.has(toBase58(target));
  }

  /** Every account the fork tracks (fetched, written or created) that matches `predicate`. */
  findAccounts(
    predicate: (address: PublicKey, account: Account) => boolean,
  ): { address: PublicKey; account: Account }[] {
    const found: { address: PublicKey; account: Account }[] = [];
    for (const key of [...this.#provenance.keys()].sort()) {
      const account = this.getAccount(key);
      const addressKey = new PublicKey(key);
      if (account && predicate(addressKey, account)) found.push({ address: addressKey, account });
    }
    return found;
  }

  /** Write an account directly. Recorded as a synthetic input. */
  setAccount(target: AddressLike, account: Partial<Account> & { data: Uint8Array }, reason: SyntheticReason): void {
    const key = toBase58(target);
    const previous = this.getAccount(key);
    this.#touch(key);
    this.#write(key, {
      lamports: account.lamports ?? previous?.lamports ?? this.rentExempt(account.data.length),
      data: Buffer.from(account.data),
      owner: account.owner ?? previous?.owner ?? SystemProgram.programId,
      executable: account.executable ?? previous?.executable ?? false,
    });
    this.#recordSynthetic(key, reason);
  }

  /** Change bytes of an existing account in place. Recorded as a synthetic input. */
  patchAccount(target: AddressLike, reason: SyntheticReason, mutate: (data: Buffer) => void): void {
    const account = this.requireAccount(target);
    mutate(account.data);
    this.setAccount(target, account, reason);
  }

  /** Add lamports to an account, creating it as a system account when missing. Synthetic. */
  airdrop(target: AddressLike, lamports: bigint): void {
    const previous = this.getAccount(target);
    this.setAccount(
      target,
      {
        lamports: (previous?.lamports ?? 0n) + lamports,
        data: previous?.data ?? Buffer.alloc(0),
        owner: previous?.owner ?? SystemProgram.programId,
      },
      { kind: 'lamports', detail: `+${lamports}` },
    );
  }

  rentExempt(dataLength: number): bigint {
    return this.#vm.minimumBalanceForRentExemption(BigInt(dataLength));
  }

  /** A keypair derived from a label: the same label always gives the same address. */
  wallet(label: string): Keypair {
    return Keypair.fromSeed(seed(label));
  }

  // ------------------------------------------------------------------ tokens (base units)

  /** Amount held by an SPL Token or Token-2022 account, 0 when the account does not exist. */
  tokenBalance(tokenAccount: AddressLike): bigint {
    const account = this.getAccount(tokenAccount);
    if (!account || !isTokenProgram(account.owner) || account.data.length < ACCOUNT_SIZE) return 0n;
    return account.data.readBigUInt64LE(TOKEN_ACCOUNT.amount);
  }

  /**
   * Set the amount held by an existing token account, out of thin air. The mint's supply moves by
   * the same delta (wrapped SOL moves lamports instead), so the token stays internally consistent.
   * Both writes are recorded as synthetic inputs.
   */
  setTokenAmount(tokenAccount: AddressLike, amount: bigint): void {
    if (amount < 0n) throw new RangeError('token amount cannot be negative');
    const account = this.requireAccount(tokenAccount);
    if (!isTokenProgram(account.owner)) throw new FutraError(`${toBase58(tokenAccount)} is not a token account`);
    const mint = readPublicKey(account.data, TOKEN_ACCOUNT.mint);
    const delta = amount - account.data.readBigUInt64LE(TOKEN_ACCOUNT.amount);
    if (delta === 0n) return;
    const detail = `${delta > 0n ? '+' : ''}${delta} of ${mint.toBase58()}`;
    account.data.writeBigUInt64LE(amount, TOKEN_ACCOUNT.amount);
    if (mint.equals(NATIVE_MINT)) {
      this.setAccount(
        tokenAccount,
        { ...account, lamports: account.lamports + delta },
        { kind: 'token-balance', detail },
      );
      return;
    }
    this.setAccount(tokenAccount, account, { kind: 'token-balance', detail });
    this.patchAccount(mint, { kind: 'mint-supply', detail }, (data) => {
      data.writeBigUInt64LE(data.readBigUInt64LE(MINT.supply) + delta, MINT.supply);
    });
  }

  /**
   * Give `owner` exactly `amount` base units of `mint` in its associated token account. The
   * account is created by the real Associated Token Account program when missing; the balance
   * itself is synthetic (see `setTokenAmount`). Works for SPL Token and Token-2022 mints.
   */
  setTokenBalance(owner: AddressLike, mint: AddressLike, amount: bigint): PublicKey {
    const mintKey = toPublicKey(mint);
    const ownerKey = toPublicKey(owner);
    const tokenProgram = this.requireAccount(mintKey, 'fetch the mint first').owner;
    if (!isTokenProgram(tokenProgram)) throw new FutraError(`${mintKey.toBase58()} is not a token mint`);
    const ata = getAssociatedTokenAddressSync(mintKey, ownerKey, true, tokenProgram);
    if (!this.getAccount(ata)) {
      this.send([
        createAssociatedTokenAccountIdempotentInstruction(this.payer.publicKey, ata, ownerKey, mintKey, tokenProgram),
      ]);
    }
    this.setTokenAmount(ata, amount);
    return ata;
  }

  /** Decimals of a token mint in the fork. */
  mintDecimals(mint: AddressLike): number {
    return this.requireAccount(mint).data.readUInt8(MINT.decimals);
  }

  // ------------------------------------------------------------------ time

  /** Current unix timestamp of the fork's clock. */
  now(): bigint {
    return this.#vm.getClock().unixTimestamp;
  }

  slot(): bigint {
    return this.#vm.getClock().slot;
  }

  setClock({ unixTimestamp, slot }: { unixTimestamp?: bigint; slot?: bigint }): void {
    const c = this.#vm.getClock();
    this.#vm.setClock(
      new Clock(
        slot ?? c.slot,
        c.epochStartTimestamp,
        c.epoch,
        c.leaderScheduleEpoch,
        unixTimestamp ?? c.unixTimestamp,
      ),
    );
  }

  /** Move time forward by `seconds`; the slot advances with it at mainnet's 400 ms pace. */
  advance(seconds: number): void {
    if (!Number.isFinite(seconds) || seconds < 0) throw new RangeError(`cannot advance by ${seconds} seconds`);
    const c = this.#vm.getClock();
    this.setClock({
      unixTimestamp: c.unixTimestamp + BigInt(Math.round(seconds)),
      slot: c.slot + BigInt(Math.max(1, Math.round(seconds * SLOTS_PER_SECOND))),
    });
  }

  // ------------------------------------------------------------------ execution

  /**
   * Execute instructions in one transaction and commit the result.
   * Throws `TransactionFailedError` on failure unless `allowFailure` is set.
   */
  send(
    instructions: readonly TransactionInstruction[],
    options?: SendOptions & { allowFailure?: false },
  ): SuccessfulTransaction;
  send(
    instructions: readonly TransactionInstruction[],
    options: SendOptions & { allowFailure: boolean },
  ): TransactionResult;
  send(
    instructions: readonly TransactionInstruction[],
    options: SendOptions & { allowFailure?: boolean } = {},
  ): TransactionResult {
    const { tx, wire, writable } = this.#build(instructions, options);
    for (const key of writable) this.#touch(key);
    const raw = this.#vm.sendTransaction(wire as never);
    this.#vm.expireBlockhash();
    const result = this.#result(raw, tx);
    if (result.ok) {
      for (const key of writable) {
        if (this.getAccount(key)) this.#provenance.set(key, { kind: 'executed' });
        else this.#provenance.delete(key);
      }
      for (const signer of options.impersonate ?? []) {
        const key = toBase58(signer);
        this.#impersonations.set(key, (this.#impersonations.get(key) ?? 0) + 1);
      }
    } else if (!options.allowFailure) {
      throw new TransactionFailedError(result);
    }
    return result;
  }

  /** Execute instructions without committing anything. */
  simulate(instructions: readonly TransactionInstruction[], options: SendOptions = {}): TransactionResult {
    const { tx, wire } = this.#build(instructions, options);
    const raw = this.#vm.simulateTransaction(wire as never);
    return this.#result(raw instanceof FailedTransactionMetadata ? raw : raw.meta(), tx);
  }

  #build(instructions: readonly TransactionInstruction[], options: SendOptions) {
    const tx = new Transaction();
    tx.feePayer = this.payer.publicKey;
    tx.recentBlockhash = this.#vm.latestBlockhash();
    tx.add(
      ComputeBudgetProgram.setComputeUnitLimit({ units: options.computeUnitLimit ?? MAX_COMPUTE_UNITS }),
      ...instructions,
    );
    tx.partialSign(this.payer, ...(options.signers ?? []));
    const signed = new Set(tx.signatures.filter((s) => s.signature).map((s) => s.publicKey.toBase58()));
    for (const signer of options.impersonate ?? []) {
      if (!signed.has(toBase58(signer))) tx.addSignature(toPublicKey(signer), Buffer.alloc(64));
    }
    const message = tx.compileMessage();
    const writable = message.accountKeys.filter((_, i) => message.isAccountWritable(i)).map((k) => k.toBase58());
    const bytes = tx.serialize({ requireAllSignatures: false, verifySignatures: false });
    return { tx, wire: getTransactionDecoder().decode(bytes), writable };
  }

  #result(raw: TransactionMetadata | FailedTransactionMetadata, tx: Transaction): TransactionResult {
    const first = tx.signatures[0]?.signature;
    const signature = first ? bs58.encode(first) : '';
    if (raw instanceof FailedTransactionMetadata) {
      const meta = raw.meta();
      const logs = meta.logs();
      const failed: FailedTransaction = {
        ok: false,
        signature,
        logs,
        computeUnits: Number(meta.computeUnitsConsumed()),
        error: this.errors.decode(raw.err(), logs, 1),
      };
      return failed;
    }
    return {
      ok: true,
      signature,
      logs: raw.logs(),
      computeUnits: Number(raw.computeUnitsConsumed()),
      returnData: raw.returnData().data(),
    };
  }

  // ------------------------------------------------------------------ what-if

  /**
   * Run `fn`, then undo every change it made: accounts, provenance, clock and audit logs.
   * For questions such as "would the program liquidate at this price?". Works with async `fn`
   * as long as nothing else uses the fork until it settles.
   */
  sandbox<T>(fn: () => T): T {
    return this.#frame(fn, 'always');
  }

  /** Run `fn`; if it throws, undo every change it made, then rethrow. */
  atomic<T>(fn: () => T): T {
    return this.#frame(fn, 'on-error');
  }

  #frame<T>(fn: () => T, rollback: 'always' | 'on-error'): T {
    const frame: UndoFrame = {
      accounts: new Map(),
      clock: { slot: this.slot(), unixTimestamp: this.now() },
      syntheticLength: this.#synthetic.length,
      impersonations: new Map(this.#impersonations),
      forkSlot: this.#forkSlot,
    };
    this.#undo.push(frame);
    const close = (failed: boolean) => {
      if (this.#undo.at(-1) !== frame)
        throw new FutraError('sandbox/atomic scopes overlapped; await each one before starting another');
      this.#undo.pop();
      if (failed || rollback === 'always') this.#rollback(frame);
      else this.#mergeIntoParent(frame);
    };
    let result: T;
    try {
      result = fn();
    } catch (error) {
      close(true);
      throw error;
    }
    if (result instanceof Promise) {
      return result.then(
        (value) => {
          close(false);
          return value;
        },
        (error: unknown) => {
          close(true);
          throw error;
        },
      ) as T;
    }
    close(false);
    return result;
  }

  #touch(key: string): void {
    const frame = this.#undo.at(-1);
    if (!frame || frame.accounts.has(key)) return;
    frame.accounts.set(key, {
      account: this.getAccount(key),
      provenance: this.#provenance.get(key),
      absent: this.#absent.has(key),
    });
  }

  #rollback(frame: UndoFrame): void {
    for (const [key, entry] of frame.accounts) {
      this.#write(
        key,
        entry.account ?? { lamports: 0n, data: Buffer.alloc(0), owner: SystemProgram.programId, executable: false },
      );
      if (entry.provenance) this.#provenance.set(key, entry.provenance);
      else this.#provenance.delete(key);
      if (entry.absent) this.#absent.add(key);
      else this.#absent.delete(key);
    }
    this.setClock(frame.clock);
    this.#synthetic.length = frame.syntheticLength;
    this.#impersonations = frame.impersonations;
    this.#forkSlot = frame.forkSlot;
  }

  #mergeIntoParent(frame: UndoFrame): void {
    const parent = this.#undo.at(-1);
    if (!parent) return;
    for (const [key, entry] of frame.accounts) if (!parent.accounts.has(key)) parent.accounts.set(key, entry);
  }

  // ------------------------------------------------------------------ snapshots

  snapshot(): Snapshot {
    const accounts: SnapshotAccount[] = [];
    for (const key of [...this.#provenance.keys()].sort()) {
      const account = this.getAccount(key);
      const provenance = this.#provenance.get(key);
      if (!account || !provenance) continue;
      accounts.push({
        address: key,
        lamports: account.lamports,
        data: account.data,
        owner: account.owner.toBase58(),
        executable: account.executable,
        provenance,
      });
    }
    const clock = this.#vm.getClock();
    return {
      version: SNAPSHOT_VERSION,
      forkSlot: this.#forkSlot,
      clock: { slot: clock.slot, unixTimestamp: clock.unixTimestamp },
      programs: [...this.#programs].sort(([a], [b]) => a.localeCompare(b)).map(([key, elf]) => ({ address: key, elf })),
      accounts,
      synthetic: this.syntheticWrites(),
      impersonations: this.impersonations(),
      absent: [...this.#absent].sort(),
      labels: Object.fromEntries([...this.#labels].sort(([a], [b]) => a.localeCompare(b))),
    };
  }

  /** Replace all state (programs, accounts, clock, logs, labels) with `snapshot`. */
  restore(snapshot: Snapshot): void {
    if (this.#undo.length > 0) throw new FutraError('cannot restore a snapshot inside sandbox() or atomic()');
    this.#vm = Fork.#newVm();
    this.#programs.clear();
    this.#provenance.clear();
    this.#absent.clear();
    this.#labels.clear();
    for (const p of snapshot.programs) this.addProgram(p.address, p.elf);
    for (const a of snapshot.accounts) {
      this.#write(a.address, {
        lamports: a.lamports,
        data: Buffer.from(a.data),
        owner: new PublicKey(a.owner),
        executable: a.executable,
      });
      this.#provenance.set(a.address, a.provenance);
    }
    for (const key of snapshot.absent) this.#absent.add(key);
    for (const [key, value] of Object.entries(snapshot.labels)) this.#labels.set(key, value);
    this.#synthetic = snapshot.synthetic.map((s) => ({ ...s }));
    this.#impersonations = new Map(snapshot.impersonations.map((i) => [i.address, i.transactions]));
    this.#forkSlot = snapshot.forkSlot;
    if (!this.getAccount(this.payer.publicKey)) this.#fundPayer();
    this.setClock(snapshot.clock);
  }

  /** Write a snapshot file that `Fork.open` can restore offline. */
  async save(path: string): Promise<void> {
    await writeSnapshot(path, this.snapshot());
  }

  /** SHA-256 over the clock and every tracked account. Equal hashes mean equal state. */
  stateHash(): string {
    const hash = createHash('sha256');
    const clock = this.#vm.getClock();
    hash.update(`${clock.slot}:${clock.unixTimestamp}`);
    for (const key of [...this.#provenance.keys()].sort()) {
      const account = this.getAccount(key);
      if (!account) continue;
      hash.update(key).update(account.owner.toBase58()).update(account.lamports.toString()).update(account.data);
    }
    return hash.digest('hex');
  }

  // ------------------------------------------------------------------ audit

  /** Append-only log of direct writes. Entries stay after a program later rewrites the account. */
  syntheticWrites(): SyntheticWrite[] {
    return this.#synthetic.map((s) => ({ ...s }));
  }

  /** Signers impersonated in committed transactions, with how many transactions each signed. */
  impersonations(): Impersonation[] {
    return [...this.#impersonations]
      .map(([key, transactions]) => ({ address: key, transactions }))
      .sort((a, b) => a.address.localeCompare(b.address));
  }

  /** Attach metadata to the fork; labels are saved in snapshots. */
  setLabel(key: string, value: string): void {
    this.#labels.set(key, value);
  }

  label(key: string): string | undefined {
    return this.#labels.get(key);
  }

  // ------------------------------------------------------------------ internals

  #write(key: string, account: Account): void {
    this.#vm.setAccount({
      address: address(key),
      lamports: kitLamports(account.lamports),
      data: new Uint8Array(account.data),
      programAddress: address(account.owner.toBase58()),
      executable: account.executable,
      space: BigInt(account.data.length),
    } as never);
  }

  #recordSynthetic(key: string, reason: SyntheticReason): void {
    this.#provenance.set(key, { kind: 'synthetic', reason: describeReason(reason) });
    this.#synthetic.push({ address: key, kind: reason.kind, detail: reason.detail, slot: this.slot() });
  }

  #fundPayer(): void {
    const key = this.payer.publicKey.toBase58();
    this.#write(key, {
      lamports: PAYER_BALANCE,
      data: Buffer.alloc(0),
      owner: SystemProgram.programId,
      executable: false,
    });
    this.#provenance.set(key, { kind: 'synthetic', reason: 'fee payer' });
  }
}

function isTokenProgram(owner: PublicKey): boolean {
  return owner.equals(TOKEN_PROGRAM_ID) || owner.equals(TOKEN_2022_PROGRAM_ID);
}

function seed(label: string): Uint8Array {
  return createHash('sha256').update(`futra:${label}`).digest();
}

function unique(keys: string[]): string[] {
  return [...new Set(keys)];
}
