import { PublicKey, SystemProgram, TransactionInstruction, type AccountMeta } from '@solana/web3.js';
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
} from '@solana/spl-token';
import bs58 from 'bs58';
import type { Fork, TxResult } from '../../core/fork.js';
import {
  ACCOUNT_DISC,
  EVENT_AUTHORITY,
  GROUP,
  IX,
  MARKET,
  OUTCOME_NO,
  OUTCOME_YES,
  PROGRAM_ID,
  USER_SETTINGS,
  pubkeyAt,
  userSettingsAddress,
} from './layout.js';

export { PROGRAM_ID as WORLD_PROGRAM_ID } from './layout.js';

export type Side = 'YES' | 'NO';
/** `'YES'`, `'NO'`, or a payout split in basis points of YES (0..10000), as the program stores it. */
export type Outcome = Side | number;

export interface MarketState {
  address: PublicKey;
  operator: PublicKey;
  cashMint: PublicKey;
  yesMint: PublicKey;
  noMint: PublicKey;
  /** Collateral vault actually used for payouts (the group's vault for group members). */
  vault: PublicKey;
  group: PublicKey | null;
  resolved: boolean;
  /** Outcome in basis points of YES; meaningful only when `resolved`. */
  outcomeBps: number;
  vaultCash: number;
  yesSupply: number;
  noSupply: number;
}

export interface Holder {
  owner: PublicKey;
  tokenAccount: PublicKey;
  side: Side;
  amount: number;
  /** False for program-owned holders (e.g. the JanusFI market maker), which World does not pay out. */
  isWallet: boolean;
}

export interface RedeemResult {
  user: PublicKey;
  receiver: PublicKey;
  burned: number;
  paid: number;
  result?: TxResult;
  skipped?: string;
}

const CASH_DECIMALS = 6;
const ui = (raw: bigint) => Number(raw) / 10 ** CASH_DECIMALS;
const u16 = (n: number) => {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n);
  return b;
};
const m = (pubkey: PublicKey, isWritable = false, isSigner = false): AccountMeta => ({ pubkey, isWritable, isSigner });
const t22ata = (mint: PublicKey, owner: PublicKey) => getAssociatedTokenAddressSync(mint, owner, true, TOKEN_2022_PROGRAM_ID);

/**
 * A World (world.xyz) binary prediction market running from the original `prediCt` program.
 *
 * Privileged actors are impersonated, never bypassed: the operator resolves markets and pushes
 * payouts exactly as it does on mainnet, and the program still enforces its own rules (payout
 * receivers, group membership, winning mint, vault balances).
 */
export class World {
  private constructor(
    readonly fork: Fork,
    readonly market: PublicKey,
    readonly group: PublicKey | null,
  ) {}

  /**
   * Fork a market and everything needed to resolve and settle it. Group membership is discovered
   * with one `getProgramAccounts` call unless `group` is given (needs an RPC that allows gPA).
   */
  static async fork(fork: Fork, market: PublicKey, { group }: { group?: PublicKey } = {}): Promise<World> {
    await fork.loadProgram(PROGRAM_ID);
    await fork.load([market]);
    const data = fork.mustGetAccount(market).data;
    if (data.subarray(0, 8).toString('hex') !== ACCOUNT_DISC.market) throw new Error(`${market.toBase58()} is not a World market`);
    const operator = pubkeyAt(data, MARKET.operator);
    await fork.load([operator, EVENT_AUTHORITY]);
    let g: PublicKey | null = group ?? null;
    // Group membership is not visible in the market bytes we know, so ask the program: a
    // simulated standalone resolve answers MarketIsGroupMember for markets inside a group.
    if (!g && World.probeIsGroupMember(fork, market, operator)) g = await World.findGroup(fork, market);
    if (g) await fork.load([g]);
    const w = new World(fork, market, g);
    const s = w.rawRefs();
    await fork.load([s.cashMint, s.yesMint, s.noMint, s.vault]);
    return w;
  }

  /** Attach to a fork restored from a snapshot that already contains the market. */
  static attach(fork: Fork, market: PublicKey, group: PublicKey | null = null): World {
    if (!fork.programs.has(PROGRAM_ID.toBase58())) throw new Error('snapshot does not contain the World program');
    return new World(fork, market, group);
  }

  static probeIsGroupMember(fork: Fork, market: PublicKey, operator: PublicKey): boolean {
    const r = fork.simulate(
      [new TransactionInstruction({ programId: PROGRAM_ID, data: Buffer.concat([Buffer.from(IX.determineOutcome, 'hex'), u16(OUTCOME_YES)]), keys: [m(operator, true, true), m(market, true), m(EVENT_AUTHORITY), m(PROGRAM_ID)] })],
      { impersonate: [operator] },
    );
    return r.error?.name === 'MarketIsGroupMember';
  }

  static async findGroup(fork: Fork, market: PublicKey): Promise<PublicKey> {
    const groups = await fork.rpc.getProgramAccounts(PROGRAM_ID, {
      filters: [{ memcmp: { offset: 0, bytes: bs58.encode(Buffer.from(ACCOUNT_DISC.group, 'hex')) } }],
    });
    // Member slots are not at a fixed stride in every group version, so match the raw address.
    const hit = groups.find((g) => g.account.data.indexOf(market.toBuffer(), GROUP.firstMember) >= 0);
    if (!hit) throw new Error(`market ${market.toBase58()} is a group member (per the program) but no group account lists it`);
    return hit.pubkey;
  }

  private rawRefs() {
    const d = this.fork.mustGetAccount(this.market).data;
    const vault = this.group ? pubkeyAt(this.fork.mustGetAccount(this.group).data, GROUP.vault) : pubkeyAt(d, MARKET.vault);
    return {
      operator: pubkeyAt(d, MARKET.operator),
      cashMint: pubkeyAt(d, MARKET.cashMint),
      yesMint: pubkeyAt(d, MARKET.yesMint),
      noMint: pubkeyAt(d, MARKET.noMint),
      vault,
    };
  }

  private supply(mint: PublicKey): number {
    const a = this.fork.getAccount(mint);
    return a ? ui(a.data.readBigUInt64LE(36)) : 0;
  }

  state(): MarketState {
    const d = this.fork.mustGetAccount(this.market).data;
    const r = this.rawRefs();
    return {
      address: this.market,
      ...r,
      group: this.group,
      resolved: d.readBigUInt64LE(MARKET.resolvedAt) > 0n,
      outcomeBps: d.readUInt16LE(MARKET.outcome),
      vaultCash: ui(this.fork.tokenBalance(r.vault)),
      yesSupply: this.supply(r.yesMint),
      noSupply: this.supply(r.noMint),
    };
  }

  mint(side: Side): PublicKey {
    const r = this.rawRefs();
    return side === 'YES' ? r.yesMint : r.noMint;
  }

  // ---------------------------------------------------------------- users

  /** Load a user's wallet, settings, outcome and CASH token accounts, and their payout receiver. */
  async loadUser(user: PublicKey): Promise<void> {
    const r = this.rawRefs();
    const settings = userSettingsAddress(user);
    await this.fork.load([user, settings, t22ata(r.yesMint, user), t22ata(r.noMint, user), t22ata(r.cashMint, user)]);
    const receiver = this.payoutReceiver(user);
    if (receiver && !receiver.equals(user)) await this.fork.load([receiver, t22ata(r.cashMint, receiver)]);
  }

  /** Batch version of `loadUser` (100 accounts per RPC call, consistent per batch). */
  async loadUsers(users: PublicKey[]): Promise<void> {
    const r = this.rawRefs();
    await this.fork.load(users.flatMap((u) => [u, userSettingsAddress(u), t22ata(r.yesMint, u), t22ata(r.noMint, u), t22ata(r.cashMint, u)]));
    const receivers = users.map((u) => this.payoutReceiver(u)).filter((x, i): x is PublicKey => !!x && !x.equals(users[i]));
    await this.fork.load(receivers.flatMap((x) => [x, t22ata(r.cashMint, x)]));
  }

  /** The wallet World pays this user's winnings to, as configured in their user settings. */
  payoutReceiver(user: PublicKey): PublicKey | null {
    const s = this.fork.getAccount(userSettingsAddress(user));
    if (!s) return null;
    const k = pubkeyAt(s.data, USER_SETTINGS.payoutReceiver);
    return k.equals(PublicKey.default) ? user : k;
  }

  position(user: PublicKey): { YES: number; NO: number; receiver: PublicKey | null } {
    return {
      YES: ui(this.fork.tokenBalance(t22ata(this.mint('YES'), user))),
      NO: ui(this.fork.tokenBalance(t22ata(this.mint('NO'), user))),
      receiver: this.payoutReceiver(user),
    };
  }

  /** Current CASH balance of a wallet (its Token-2022 associated account). */
  cash(owner: PublicKey): number {
    return ui(this.fork.tokenBalance(t22ata(this.rawRefs().cashMint, owner)));
  }

  /**
   * Every holder of a side, from mainnet (one `getProgramAccounts` call on Token-2022), largest
   * first. Program-owned holders (the market maker) are flagged; World never pays them out.
   */
  async holders(side: Side, { min = 0 }: { min?: number } = {}): Promise<Holder[]> {
    const mint = this.mint(side);
    const accts = await this.fork.rpc.getProgramAccounts(TOKEN_2022_PROGRAM_ID, { filters: [{ memcmp: { offset: 0, bytes: mint.toBase58() } }] });
    const rows = accts
      .map((a) => ({ tokenAccount: a.pubkey, owner: new PublicKey(a.account.data.subarray(32, 64)), amount: ui(a.account.data.readBigUInt64LE(64)) }))
      .filter((h) => h.amount > min)
      .sort((x, y) => y.amount - x.amount);
    const owners: (Awaited<ReturnType<Fork['rpc']['getAccountInfo']>>)[] = [];
    for (let i = 0; i < rows.length; i += 100) owners.push(...(await this.fork.rpc.getMultipleAccountsInfo(rows.slice(i, i + 100).map((r) => r.owner))));
    // A wallet is system-owned (or not yet funded); anything else is a program-controlled account.
    return rows.map((h, i) => ({ ...h, side, isWallet: !owners[i] || owners[i]!.owner.equals(SystemProgram.programId) }));
  }

  /**
   * A synthetic position for a local wallet: outcome tokens plus matching collateral, so the
   * vault stays as solvent as before. Mint supply, the user's tokens and the vault are all
   * written directly and logged as synthetic inputs. (On mainnet positions come from JanusFI.)
   */
  createSyntheticHolder(name: string, side: Side, amount: number): PublicKey {
    const wallet = this.fork.keypair(`world:${name}`);
    const r = this.rawRefs();
    this.fork.airdrop(wallet.publicKey, 1);
    const ixs = [r.yesMint, r.noMint, r.cashMint].map((mint) =>
      createAssociatedTokenAccountIdempotentInstruction(wallet.publicKey, t22ata(mint, wallet.publicKey), wallet.publicKey, mint, TOKEN_2022_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID),
    );
    this.fork.send(ixs, { signers: [wallet] });
    const raw = BigInt(Math.round(amount * 10 ** CASH_DECIMALS));
    const add = (key: PublicKey, offset: number, what: string) =>
      this.fork.patchAccount(key, `${what} +${amount}`, (d) => d.writeBigUInt64LE(d.readBigUInt64LE(offset) + raw, offset));
    add(t22ata(this.mint(side), wallet.publicKey), 64, `${side} balance`);
    add(this.mint(side), 36, `${side} supply`);
    add(this.mint(side === 'YES' ? 'NO' : 'YES'), 36, `${side === 'YES' ? 'NO' : 'YES'} supply (counterparty half of the set)`);
    add(r.vault, 64, 'vault collateral');
    this.ensureUserSettings(wallet.publicKey);
    return wallet.publicKey;
  }

  /** Create the user's settings account with World's own instruction if it does not exist (user impersonated). */
  ensureUserSettings(user: PublicKey): TxResult | null {
    const settings = userSettingsAddress(user);
    if (this.fork.getAccount(settings)) return null;
    return this.fork.send(
      [new TransactionInstruction({ programId: PROGRAM_ID, data: Buffer.from(IX.initUserSettings, 'hex'), keys: [m(user, false, true), m(this.fork.payer.publicKey, true, true), m(settings, true), m(SystemProgram.programId)] })],
      { impersonate: [user] },
    );
  }

  // ---------------------------------------------------------------- resolution and settlement

  /** Resolve the market as the operator (impersonated). Returns the program's verdict. */
  resolve(outcome: Outcome, { as }: { as?: PublicKey } = {}): TxResult {
    const bps = outcome === 'YES' ? OUTCOME_YES : outcome === 'NO' ? OUTCOME_NO : outcome;
    if (!Number.isInteger(bps) || bps < 0 || bps > 10_000) throw new Error(`outcome must be YES, NO or 0..10000 bps, got ${outcome}`);
    const signer = as ?? this.rawRefs().operator;
    const keys = this.group
      ? [m(signer, true, true), m(this.group, true), m(this.market, true), m(EVENT_AUTHORITY), m(PROGRAM_ID)]
      : [m(signer, true, true), m(this.market, true), m(EVENT_AUTHORITY), m(PROGRAM_ID)];
    const disc = this.group ? IX.determineGroupMemberOutcome : IX.determineOutcome;
    return this.fork.send([new TransactionInstruction({ programId: PROGRAM_ID, data: Buffer.concat([Buffer.from(disc, 'hex'), u16(bps)]), keys })], { impersonate: [signer], allowFailure: true });
  }

  /**
   * Push a user's payout as the operator, exactly as World does after resolution: the program
   * burns the user's winning tokens and pays CASH from the vault to their configured receiver.
   */
  async redeem(user: PublicKey, { receiver, as }: { receiver?: PublicKey; as?: PublicKey } = {}): Promise<RedeemResult> {
    const st = this.state();
    if (!st.resolved) throw new Error('market is not resolved');
    if (st.outcomeBps !== OUTCOME_YES && st.outcomeBps !== OUTCOME_NO) throw new Error(`split outcomes (${st.outcomeBps} bps) are not supported yet`);
    await this.loadUser(user);
    const win: Side = st.outcomeBps === OUTCOME_YES ? 'YES' : 'NO';
    const to = receiver ?? this.payoutReceiver(user) ?? user;
    const burned = this.position(user)[win];
    if (burned === 0) return { user, receiver: to, burned: 0, paid: 0, skipped: `holds no ${win} tokens` };
    const signer = as ?? st.operator;
    const winMint = this.mint(win);
    const head = [m(signer, true, true), m(user, true)];
    const tail = [
      m(st.cashMint), m(winMint, true), m(t22ata(winMint, user), true), m(to, true), m(t22ata(st.cashMint, to), true), m(st.vault, true), m(userSettingsAddress(user)),
      m(TOKEN_2022_PROGRAM_ID), m(TOKEN_2022_PROGRAM_ID), m(ASSOCIATED_TOKEN_PROGRAM_ID), m(SystemProgram.programId), m(EVENT_AUTHORITY), m(PROGRAM_ID),
    ];
    const keys = this.group ? [...head, m(this.group, true), m(this.market), ...tail] : [...head, m(this.market), ...tail];
    const disc = this.group ? IX.redeemGroupMemberForUser : IX.redeemOutcomeForUser;
    const before = this.cash(to);
    const ix = new TransactionInstruction({ programId: PROGRAM_ID, data: Buffer.from(disc, 'hex'), keys });
    let result = this.fork.send([ix], { impersonate: [signer], allowFailure: true });
    // Users who never opened World's app have no settings account; the program accepts that in
    // most versions. Only when it explicitly asks for one, create it (impersonating the user).
    if (!result.ok && result.error?.name === 'InvalidUserSettings' && this.ensureUserSettings(user)) {
      result = this.fork.send([ix], { impersonate: [signer], allowFailure: true });
    }
    return { user, receiver: to, burned: result.ok ? burned - this.position(user)[win] : 0, paid: this.cash(to) - before, result };
  }
}
