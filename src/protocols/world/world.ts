import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
  TOKEN_2022_PROGRAM_ID,
} from '@solana/spl-token';
import { type AccountMeta, LAMPORTS_PER_SOL, PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js';
import bs58 from 'bs58';
import { type AddressLike, readPublicKey, toPublicKey } from '../../core/address.js';
import { fromBaseUnits, toBaseUnits } from '../../core/amount.js';
import { FutraError, UnsupportedError } from '../../core/errors.js';
import type { Fork } from '../../core/fork.js';
import { readTokenMetadataName } from '../../core/token2022.js';
import type { TransactionResult } from '../../core/transaction.js';
import {
  ACCOUNT,
  DECIMALS,
  EVENT_AUTHORITY,
  GROUP,
  hasDiscriminator,
  INSTRUCTION,
  MARKET,
  OUTCOME_NO,
  OUTCOME_YES,
  PROGRAM_ID,
  USER_SETTINGS,
  userSettingsAddress,
} from './layout.js';

export type OutcomeSide = 'YES' | 'NO';
/** `'YES'`, `'NO'`, or a payout split in basis points of YES (0 to 10,000), as the program stores it. */
export type Outcome = OutcomeSide | number;

export interface MarketState {
  address: PublicKey;
  /** What the market is about: the YES token's name as World set it (Token-2022 metadata); null if the mint has none. */
  title: string | null;
  operator: PublicKey;
  cashMint: PublicKey;
  yesMint: PublicKey;
  noMint: PublicKey;
  /** Collateral vault that pays winners (the group's vault for group members). */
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
  side: OutcomeSide;
  amount: number;
  /** False for program-owned holders, such as World's market maker, which World does not pay out. */
  isWallet: boolean;
}

export interface Redemption {
  user: PublicKey;
  receiver: PublicKey;
  /** Winning tokens burned. */
  burned: number;
  /** CASH received by `receiver`. */
  paid: number;
  /** The program's verdict; absent when there was nothing to redeem. */
  result?: TransactionResult;
  /** Why nothing was sent. */
  skipped?: string;
}

export interface SettlementReport {
  market: string;
  group: string | null;
  outcome: OutcomeSide;
  resolved: boolean;
  /** The program's reason for refusing to resolve. */
  resolveError?: string;
  vaultBefore: number;
  vaultAfter: number;
  /** Winning tokens held by wallets before settlement; each is owed 1 CASH. */
  owedToWallets: number;
  /** Winning tokens held by program accounts (e.g. the market maker), which World does not push. */
  heldByPrograms: number;
  /** The vault covers every outstanding winning token, wallets and programs together. */
  solvent: boolean;
  walletsPaid: number;
  totalPaid: number;
  /** Winning wallets the program refused to pay, grouped by the program's error. */
  refused: { reason: string; wallets: number; amount: number }[];
  /** Each refused wallet, largest amount first. */
  refusals: { user: string; reason: string; amount: number }[];
  /** Winning wallets with no World user settings (the program pays the wallet itself). */
  walletsWithoutSettings: number;
  /** CASH token accounts created for refused payout receivers before a second attempt (`createCashAccounts`). */
  cashAccountsCreated: number;
  /** SOL locked as rent in those accounts. */
  cashAccountRent: number;
  /** Those accounts: each refused receiver and the CASH token account created for it. */
  cashAccounts: { owner: string; address: string }[];
  payouts: { user: string; receiver: string; burned: number; paid: number }[];
}

export interface MarketListing {
  market: PublicKey;
  /** The YES token's name, as in `MarketState.title`. */
  title: string | null;
  yesMint: PublicKey;
  yesSupply: number;
}

/** Whether `title` contains every whitespace-separated word of `search`, ignoring case. */
export function titleMatches(title: string | null, search: string): boolean {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const t = (title ?? '').toLowerCase();
  return words.length > 0 && words.every((w) => t.includes(w));
}

const toCash = (units: bigint) => fromBaseUnits(units, DECIMALS);
const meta = (pubkey: PublicKey, isWritable = false, isSigner = false): AccountMeta => ({
  pubkey,
  isWritable,
  isSigner,
});
const ata = (mint: PublicKey, owner: PublicKey) =>
  getAssociatedTokenAddressSync(mint, owner, true, TOKEN_2022_PROGRAM_ID);
const SUPPLY_OFFSET = 36;
const TOKEN = { mint: 0, owner: 32, amount: 64 } as const;

/**
 * A World (world.xyz) binary prediction market running from the original `prediCt` program.
 *
 * Privileged actors are impersonated, never bypassed: the operator resolves markets and pushes
 * payouts exactly as on mainnet, and the program still enforces its own rules (payout receivers,
 * group membership, winning mint, vault balance).
 */
export class World {
  private constructor(
    readonly fork: Fork,
    readonly market: PublicKey,
    readonly group: PublicKey | null,
  ) {}

  /**
   * Load the program, a market and everything needed to resolve and settle it. Group membership
   * is asked of the program itself; the group account is looked up in the fork first and only
   * searched on mainnet (`getProgramAccounts`) when missing. Runs offline on a restored snapshot.
   */
  static async load(fork: Fork, market: AddressLike, { group }: { group?: AddressLike } = {}): Promise<World> {
    const key = toPublicKey(market);
    await fork.fetchProgram(PROGRAM_ID);
    await fork.fetch([key, EVENT_AUTHORITY]);
    const data = fork.requireAccount(key, 'not found on mainnet').data;
    if (!hasDiscriminator(data, ACCOUNT.market)) throw new FutraError(`${key.toBase58()} is not a World market`);
    const operator = readPublicKey(data, MARKET.operator);
    await fork.fetch([operator]);
    let groupKey = group ? toPublicKey(group) : null;
    if (!groupKey && World.#isGroupMember(fork, key, operator)) {
      groupKey = World.#findLocalGroup(fork, key) ?? (await World.#findGroupOnMainnet(fork, key));
    }
    if (groupKey) await fork.fetch([groupKey]);
    const world = new World(fork, key, groupKey);
    const s = world.state();
    await fork.fetch([s.cashMint, s.yesMint, s.noMint, s.vault]);
    return world;
  }

  /**
   * Unresolved markets ranked by outstanding YES tokens, read from mainnet. Needs an RPC that
   * serves `getProgramAccounts`. With `search`, only markets whose title contains every word of it
   * (see `titleMatches`); titles are read 100 markets at a time until `limit` match.
   */
  static async listMarkets(
    fork: Fork,
    { limit = 15, search }: { limit?: number; search?: string } = {},
  ): Promise<MarketListing[]> {
    const accounts = await fork.query((rpc) =>
      rpc.getProgramAccounts(PROGRAM_ID, {
        dataSlice: { offset: 0, length: MARKET.resolvedAt + 8 },
        filters: [{ memcmp: { offset: 0, bytes: bs58.encode(Buffer.from(ACCOUNT.market, 'hex')) } }],
      }),
    );
    const open = accounts.filter(({ account }) => account.data.readBigUInt64LE(MARKET.resolvedAt) === 0n);
    const listings: MarketListing[] = [];
    for (let i = 0; i < open.length; i += 100) {
      const batch = open.slice(i, i + 100);
      const mints = batch.map(({ account }) => readPublicKey(account.data, MARKET.yesMint));
      const supplies = await fork.query((rpc) =>
        rpc.getMultipleAccountsInfo(mints, { dataSlice: { offset: SUPPLY_OFFSET, length: 8 } }),
      );
      batch.forEach(({ pubkey }, j) => {
        const supply = supplies[j]?.data;
        const yesMint = mints[j];
        if (!supply || supply.length < 8 || !yesMint) return;
        listings.push({ market: pubkey, title: null, yesMint, yesSupply: toCash(supply.readBigUInt64LE(0)) });
      });
    }
    listings.sort((a, b) => b.yesSupply - a.yesSupply);
    const ranked = search === undefined ? listings.slice(0, limit) : listings;
    const found: MarketListing[] = [];
    for (let i = 0; i < ranked.length && found.length < limit; i += 100) {
      const batch = ranked.slice(i, i + 100);
      const mints = await fork.query((rpc) => rpc.getMultipleAccountsInfo(batch.map((l) => l.yesMint)));
      batch.forEach((l, j) => {
        const data = mints[j]?.data;
        l.title = data ? readTokenMetadataName(data) : null;
        if (search === undefined || titleMatches(l.title, search)) found.push(l);
      });
    }
    return found.slice(0, limit);
  }

  /** A simulated standalone resolve is refused with `MarketIsGroupMember` for markets in a group. */
  static #isGroupMember(fork: Fork, market: PublicKey, operator: PublicKey): boolean {
    const result = fork.simulate([resolveInstruction(operator, market, null, OUTCOME_YES)], {
      impersonate: [operator],
    });
    return !result.ok && result.error.name === 'MarketIsGroupMember';
  }

  static #findLocalGroup(fork: Fork, market: PublicKey): PublicKey | null {
    const bytes = market.toBuffer();
    const hit = fork.findAccounts(
      (_, a) =>
        a.owner.equals(PROGRAM_ID) &&
        hasDiscriminator(a.data, ACCOUNT.group) &&
        a.data.indexOf(bytes, GROUP.firstMember) >= 0,
    );
    return hit[0]?.address ?? null;
  }

  static async #findGroupOnMainnet(fork: Fork, market: PublicKey): Promise<PublicKey> {
    const groups = await fork.query((rpc) =>
      rpc.getProgramAccounts(PROGRAM_ID, {
        filters: [{ memcmp: { offset: 0, bytes: bs58.encode(Buffer.from(ACCOUNT.group, 'hex')) } }],
      }),
    );
    const hit = groups.find((g) => g.account.data.indexOf(market.toBuffer(), GROUP.firstMember) >= 0);
    if (!hit)
      throw new FutraError(`the program says ${market.toBase58()} is in a group, but no group account lists it`);
    return hit.pubkey;
  }

  // ------------------------------------------------------------------ state

  state(): MarketState {
    const data = this.fork.requireAccount(this.market).data;
    const vault = this.group
      ? readPublicKey(this.fork.requireAccount(this.group).data, GROUP.vault)
      : readPublicKey(data, MARKET.vault);
    const yesMint = readPublicKey(data, MARKET.yesMint);
    const noMint = readPublicKey(data, MARKET.noMint);
    const yesMintAccount = this.fork.getAccount(yesMint);
    return {
      address: this.market,
      title: yesMintAccount ? readTokenMetadataName(yesMintAccount.data) : null,
      operator: readPublicKey(data, MARKET.operator),
      cashMint: readPublicKey(data, MARKET.cashMint),
      yesMint,
      noMint,
      vault,
      group: this.group,
      resolved: data.readBigUInt64LE(MARKET.resolvedAt) > 0n,
      outcomeBps: data.readUInt16LE(MARKET.outcome),
      vaultCash: toCash(this.fork.tokenBalance(vault)),
      yesSupply: this.#supply(yesMint),
      noSupply: this.#supply(noMint),
    };
  }

  mint(side: OutcomeSide): PublicKey {
    const data = this.fork.requireAccount(this.market).data;
    return readPublicKey(data, side === 'YES' ? MARKET.yesMint : MARKET.noMint);
  }

  #supply(mint: PublicKey): number {
    const account = this.fork.getAccount(mint);
    return account ? toCash(account.data.readBigUInt64LE(SUPPLY_OFFSET)) : 0;
  }

  /** Outcome-token balances of a wallet and where World would pay it. */
  position(user: AddressLike): { YES: number; NO: number; receiver: PublicKey } {
    const key = toPublicKey(user);
    return {
      YES: toCash(this.fork.tokenBalance(ata(this.mint('YES'), key))),
      NO: toCash(this.fork.tokenBalance(ata(this.mint('NO'), key))),
      receiver: this.payoutReceiver(key),
    };
  }

  /** CASH in a wallet's associated token account. */
  cash(owner: AddressLike): number {
    return toCash(this.fork.tokenBalance(ata(this.state().cashMint, toPublicKey(owner))));
  }

  /** The wallet World pays a user's winnings to: the receiver in their settings, else the user. */
  payoutReceiver(user: AddressLike): PublicKey {
    const key = toPublicKey(user);
    const settings = this.fork.getAccount(userSettingsAddress(key));
    if (!settings) return key;
    const receiver = readPublicKey(settings.data, USER_SETTINGS.payoutReceiver);
    return receiver.equals(PublicKey.default) ? key : receiver;
  }

  hasUserSettings(user: AddressLike): boolean {
    return this.fork.getAccount(userSettingsAddress(toPublicKey(user))) !== null;
  }

  /**
   * Holders of the market's outcome tokens among the accounts in the fork, largest first.
   * Call `fetchHolders` once to copy mainnet's holders in.
   */
  holders(side?: OutcomeSide): Holder[] {
    const mints = new Map<string, OutcomeSide>([
      [this.mint('YES').toBase58(), 'YES'],
      [this.mint('NO').toBase58(), 'NO'],
    ]);
    const holders: Holder[] = [];
    for (const { address, account } of this.fork.findAccounts((_, a) => a.owner.equals(TOKEN_2022_PROGRAM_ID))) {
      if (account.data.length < TOKEN.amount + 8) continue;
      const holderSide = mints.get(readPublicKey(account.data, TOKEN.mint).toBase58());
      const amount = account.data.readBigUInt64LE(TOKEN.amount);
      if (!holderSide || amount === 0n || (side && holderSide !== side)) continue;
      const owner = readPublicKey(account.data, TOKEN.owner);
      const ownerAccount = this.fork.getAccount(owner);
      holders.push({
        owner,
        tokenAccount: address,
        side: holderSide,
        amount: toCash(amount),
        isWallet: !ownerAccount || ownerAccount.owner.equals(SystemProgram.programId),
      });
    }
    return holders.sort((a, b) => b.amount - a.amount || a.owner.toBase58().localeCompare(b.owner.toBase58()));
  }

  /**
   * Copy every mainnet holder of this market into the fork, with what settlement needs: their
   * token accounts, wallets, user settings, CASH accounts and payout receivers. Needs an RPC that
   * serves `getProgramAccounts`. Returns the number of holders.
   */
  async fetchHolders(): Promise<number> {
    const tokenAccounts: PublicKey[] = [];
    for (const side of ['YES', 'NO'] as const) {
      const mint = this.mint(side);
      const found = await this.fork.query((rpc) =>
        rpc.getProgramAccounts(TOKEN_2022_PROGRAM_ID, {
          dataSlice: { offset: TOKEN.amount, length: 8 },
          filters: [{ memcmp: { offset: TOKEN.mint, bytes: mint.toBase58() } }],
        }),
      );
      for (const { pubkey, account } of found) if (account.data.readBigUInt64LE(0) > 0n) tokenAccounts.push(pubkey);
    }
    await this.fork.fetch(tokenAccounts, { refresh: true });
    const owners = tokenAccounts.flatMap((t) => {
      const account = this.fork.getAccount(t);
      return account ? [readPublicKey(account.data, TOKEN.owner)] : [];
    });
    await this.fetchUsers(owners);
    return tokenAccounts.length;
  }

  /** Copy wallets into the fork with their settings, outcome and CASH accounts, and payout receivers. */
  async fetchUsers(users: readonly AddressLike[]): Promise<void> {
    const { cashMint, yesMint, noMint } = this.state();
    const keys = users.map(toPublicKey);
    await this.fork.fetch(
      keys.flatMap((u) => [u, userSettingsAddress(u), ata(yesMint, u), ata(noMint, u), ata(cashMint, u)]),
    );
    const receivers = keys.map((u) => this.payoutReceiver(u)).filter((r, i) => !r.equals(keys[i] as PublicKey));
    await this.fork.fetch(receivers.flatMap((r) => [r, ata(cashMint, r)]));
  }

  /**
   * A position for a local wallet: outcome tokens plus the collateral that backs them, so the
   * vault stays exactly as solvent as before. On mainnet positions are bought through World's
   * market maker; here the balance, both supplies and the vault are written directly (synthetic).
   */
  createSyntheticHolder(name: string, side: OutcomeSide, amount: number): PublicKey {
    const wallet = this.fork.wallet(`world:${name}`).publicKey;
    const { cashMint, vault } = this.state();
    const units = toBaseUnits(amount, DECIMALS);
    this.fork.airdrop(wallet, 1_000_000_000n);
    this.fork.send(
      [this.mint('YES'), this.mint('NO'), cashMint].map((mint) =>
        createAssociatedTokenAccountIdempotentInstruction(
          this.fork.payer.publicKey,
          ata(mint, wallet),
          wallet,
          mint,
          TOKEN_2022_PROGRAM_ID,
          ASSOCIATED_TOKEN_PROGRAM_ID,
        ),
      ),
    );
    const tokens = ata(this.mint(side), wallet);
    this.fork.setTokenAmount(tokens, this.fork.tokenBalance(tokens) + units);
    // A complete set is minted per token: the other side's supply grows too (held by no one here).
    const other = this.mint(side === 'YES' ? 'NO' : 'YES');
    this.fork.patchAccount(other, { kind: 'mint-supply', detail: `+${units} (counterparty half of the set)` }, (d) =>
      d.writeBigUInt64LE(d.readBigUInt64LE(SUPPLY_OFFSET) + units, SUPPLY_OFFSET),
    );
    this.fork.setTokenAmount(vault, this.fork.tokenBalance(vault) + units);
    return wallet;
  }

  // ------------------------------------------------------------------ resolution and settlement

  /** Resolve the market as the operator (impersonated). Returns the program's verdict. */
  resolve(outcome: Outcome, { signer }: { signer?: AddressLike } = {}): TransactionResult {
    const bps = outcome === 'YES' ? OUTCOME_YES : outcome === 'NO' ? OUTCOME_NO : outcome;
    if (!Number.isInteger(bps) || bps < 0 || bps > 10_000) {
      throw new RangeError(`outcome must be YES, NO or 0 to 10000 basis points, got ${outcome}`);
    }
    const as = signer ? toPublicKey(signer) : this.state().operator;
    return this.fork.send([resolveInstruction(as, this.market, this.group, bps)], {
      impersonate: [as],
      allowFailure: true,
    });
  }

  /**
   * Push one user's payout as the operator, the way World does after resolution: the program
   * burns the winning tokens and pays CASH from the vault to the user's payout receiver. A user
   * with no settings account is paid without one; settings are created (impersonating the user,
   * with World's own instruction) only if the program asks for them.
   */
  redeem(user: AddressLike, { receiver, signer }: { receiver?: AddressLike; signer?: AddressLike } = {}): Redemption {
    const userKey = toPublicKey(user);
    const s = this.state();
    if (!s.resolved) throw new FutraError('the market is not resolved');
    const winner = winningSide(s.outcomeBps);
    const to = receiver ? toPublicKey(receiver) : this.payoutReceiver(userKey);
    const holding = this.position(userKey)[winner];
    if (holding === 0) return { user: userKey, receiver: to, burned: 0, paid: 0, skipped: `holds no ${winner} tokens` };

    const as = signer ? toPublicKey(signer) : s.operator;
    const winMint = this.mint(winner);
    const head = [meta(as, true, true), meta(userKey, true)];
    const marketAccounts = this.group ? [meta(this.group, true), meta(this.market)] : [meta(this.market)];
    const tail = [
      meta(s.cashMint),
      meta(winMint, true),
      meta(ata(winMint, userKey), true),
      meta(to, true),
      meta(ata(s.cashMint, to), true),
      meta(s.vault, true),
      meta(userSettingsAddress(userKey)),
      meta(TOKEN_2022_PROGRAM_ID),
      meta(TOKEN_2022_PROGRAM_ID),
      meta(ASSOCIATED_TOKEN_PROGRAM_ID),
      meta(SystemProgram.programId),
      meta(EVENT_AUTHORITY),
      meta(PROGRAM_ID),
    ];
    const ix = new TransactionInstruction({
      programId: PROGRAM_ID,
      keys: [...head, ...marketAccounts, ...tail],
      data: Buffer.from(this.group ? INSTRUCTION.redeemGroupMemberForUser : INSTRUCTION.redeemOutcomeForUser, 'hex'),
    });
    const paidBefore = this.cash(to);
    let result = this.fork.send([ix], { impersonate: [as], allowFailure: true });
    if (!result.ok && result.error.name === 'InvalidUserSettings' && !this.hasUserSettings(userKey)) {
      this.#createUserSettings(userKey);
      result = this.fork.send([ix], { impersonate: [as], allowFailure: true });
    }
    return {
      user: userKey,
      receiver: to,
      burned: result.ok ? holding - this.position(userKey)[winner] : 0,
      paid: this.cash(to) - paidBefore,
      result,
    };
  }

  /**
   * Resolve the market and push every wallet holder's payout, as World's operator does after an
   * event ends. Answers "if this outcome happened now, would every winner be paid in full?".
   * Uses the holders in the fork (see `fetchHolders`). Leaves the fork settled; wrap the call in
   * `fork.sandbox` to compare outcomes from the same state.
   *
   * With `createCashAccounts`, when the program refuses a payout and the receiver has no CASH token
   * account, one is created (rent paid by the fork's payer, synthetic) and the payout is sent again:
   * the program then does not have to fund it from the closed outcome account, which is what each
   * of its refusals is about. Only refused receivers get an account, so `cashAccountRent` is what
   * the fix costs.
   */
  settle(
    outcome: OutcomeSide,
    { createCashAccounts = false }: { createCashAccounts?: boolean } = {},
  ): SettlementReport {
    const before = this.state();
    const holders = this.holders(outcome);
    const resolution = this.resolve(outcome);
    const report: SettlementReport = {
      market: this.market.toBase58(),
      group: this.group?.toBase58() ?? null,
      outcome,
      resolved: resolution.ok,
      resolveError: resolution.ok ? undefined : (resolution.error.name ?? resolution.error.message),
      vaultBefore: before.vaultCash,
      vaultAfter: before.vaultCash,
      owedToWallets: 0,
      heldByPrograms: 0,
      solvent: true,
      walletsPaid: 0,
      totalPaid: 0,
      refused: [],
      refusals: [],
      walletsWithoutSettings: 0,
      cashAccountsCreated: 0,
      cashAccountRent: 0,
      cashAccounts: [],
      payouts: [],
    };
    // Totals are kept in base units so sums are exact.
    const units = (amount: number) => toBaseUnits(amount, DECIMALS);
    let owed = 0n;
    let programs = 0n;
    let paid = 0n;
    let rent = 0n;
    const refused = new Map<string, { wallets: number; amount: bigint }>();
    for (const holder of holders) {
      if (!holder.isWallet) {
        programs += units(holder.amount);
        continue;
      }
      owed += units(holder.amount);
      if (!this.hasUserSettings(holder.owner)) report.walletsWithoutSettings++;
      if (!resolution.ok) continue;
      let r = this.redeem(holder.owner);
      if (createCashAccounts && r.result && !r.result.ok) {
        const created = this.#createCashAccount(r.receiver, before.cashMint);
        if (created > 0n) {
          report.cashAccountsCreated++;
          report.cashAccounts.push({
            owner: r.receiver.toBase58(),
            address: ata(before.cashMint, r.receiver).toBase58(),
          });
          rent += created;
          r = this.redeem(holder.owner);
        }
      }
      if (r.result?.ok) {
        report.walletsPaid++;
        paid += units(r.paid);
        report.payouts.push({
          user: r.user.toBase58(),
          receiver: r.receiver.toBase58(),
          burned: r.burned,
          paid: r.paid,
        });
      } else if (r.result) {
        const reason = r.result.error.name ?? r.result.error.message;
        const entry = refused.get(reason) ?? { wallets: 0, amount: 0n };
        entry.wallets++;
        entry.amount += units(holder.amount);
        refused.set(reason, entry);
        report.refusals.push({ user: holder.owner.toBase58(), reason, amount: holder.amount });
      }
    }
    report.owedToWallets = toCash(owed);
    report.heldByPrograms = toCash(programs);
    report.totalPaid = toCash(paid);
    report.refused = [...refused]
      .map(([reason, v]) => ({ reason, wallets: v.wallets, amount: toCash(v.amount) }))
      .sort((a, b) => b.amount - a.amount);
    report.refusals.sort((a, b) => b.amount - a.amount);
    report.cashAccountRent = Number(rent) / LAMPORTS_PER_SOL;
    report.vaultAfter = this.state().vaultCash;
    report.solvent = units(report.vaultBefore) >= owed + programs;
    return report;
  }

  /** Create `owner`'s CASH token account if it is missing. Returns the rent it holds, 0n if it existed. */
  #createCashAccount(owner: PublicKey, cashMint: PublicKey): bigint {
    const address = ata(cashMint, owner);
    if (this.fork.getAccount(address)) return 0n;
    this.fork.send([createCashAccountInstruction(this.fork.payer.publicKey, owner, cashMint)]);
    return this.fork.getAccount(address)?.lamports ?? 0n;
  }

  #createUserSettings(user: PublicKey): void {
    this.fork.send(
      [
        new TransactionInstruction({
          programId: PROGRAM_ID,
          data: Buffer.from(INSTRUCTION.initUserSettings, 'hex'),
          keys: [
            meta(user, false, true),
            meta(this.fork.payer.publicKey, true, true),
            meta(userSettingsAddress(user), true),
            meta(SystemProgram.programId),
          ],
        }),
      ],
      { impersonate: [user] },
    );
  }
}

/** Creates `owner`'s CASH token account (Token-2022 associated account), paid by `payer`; a no-op if it exists. */
export function createCashAccountInstruction(
  payer: PublicKey,
  owner: AddressLike,
  cashMint: AddressLike,
): TransactionInstruction {
  const ownerKey = toPublicKey(owner);
  const mint = toPublicKey(cashMint);
  return createAssociatedTokenAccountIdempotentInstruction(
    payer,
    ata(mint, ownerKey),
    ownerKey,
    mint,
    TOKEN_2022_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID,
  );
}

function resolveInstruction(signer: PublicKey, market: PublicKey, group: PublicKey | null, bps: number) {
  const outcome = Buffer.alloc(2);
  outcome.writeUInt16LE(bps);
  const discriminator = group ? INSTRUCTION.determineGroupMemberOutcome : INSTRUCTION.determineOutcome;
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    data: Buffer.concat([Buffer.from(discriminator, 'hex'), outcome]),
    keys: [
      meta(signer, true, true),
      ...(group ? [meta(group, true)] : []),
      meta(market, true),
      meta(EVENT_AUTHORITY),
      meta(PROGRAM_ID),
    ],
  });
}

function winningSide(outcomeBps: number): OutcomeSide {
  if (outcomeBps === OUTCOME_YES) return 'YES';
  if (outcomeBps === OUTCOME_NO) return 'NO';
  throw new UnsupportedError(`split outcomes (${outcomeBps} bps of YES) are not supported yet`);
}
