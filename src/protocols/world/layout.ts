/**
 * On-chain layout of World's `prediCt` program, reverse-engineered from mainnet in December 2026.
 * World publishes no IDL; every offset and discriminator here was confirmed against live accounts
 * and by executing the production program (docs/RESEARCH.md, section 6).
 */
import { PublicKey } from '@solana/web3.js';

export const PROGRAM_ID = new PublicKey('prediCtPZCttYMvm2W3PtxmMxLmT1dtN7riU6Cxh6tM');
export const EVENT_AUTHORITY = PublicKey.findProgramAddressSync([Buffer.from('__event_authority')], PROGRAM_ID)[0];

/** Collateral (CASH) and outcome tokens are Token-2022 with 6 decimals. */
export const DECIMALS = 6;

/** Account discriminators (first 8 bytes), hex. */
export const ACCOUNT = {
  market: 'dbbed53700e3c69a',
  group: 'd1f9d03fb659bafe',
  userSettings: '93e578389e564dd1',
} as const;

/** Instruction discriminators, hex. */
export const INSTRUCTION = {
  /** + u16 outcome in basis points of YES. Standalone markets. */
  determineOutcome: '1871166631956d52',
  /** + u16 outcome. Markets inside a group. */
  determineGroupMemberOutcome: '03aa5c6e9b8f21cc',
  /** Operator pushes a user's payout. Standalone markets. */
  redeemOutcomeForUser: '0011a762e91c6b34',
  /** Operator pushes a user's payout. Markets inside a group. */
  redeemGroupMemberForUser: 'e52225fe5bf890fe',
  initUserSettings: '8e643ffecb324361',
} as const;

/** Market account (320 bytes). */
export const MARKET = {
  operator: 8,
  cashMint: 40,
  yesMint: 72,
  noMint: 104,
  /** Collateral vault of a standalone market. Group members use the group's vault. */
  vault: 136,
  /** u64, zero until resolved. */
  resolvedAt: 176,
  /** u16 outcome in basis points of YES. */
  outcome: 184,
} as const;

/** Group account. Members are listed after `firstMember`, but not at a fixed stride in every version. */
export const GROUP = {
  vault: 72,
  firstMember: 123,
} as const;

/** User settings, PDA `["user_settings", user]` (113 bytes). */
export const USER_SETTINGS = {
  payoutReceiver: 41,
} as const;

export const OUTCOME_YES = 10_000;
export const OUTCOME_NO = 0;

export function userSettingsAddress(user: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from('user_settings'), user.toBuffer()], PROGRAM_ID)[0];
}

export function hasDiscriminator(data: Uint8Array, discriminator: string): boolean {
  return Buffer.from(data.subarray(0, 8)).toString('hex') === discriminator;
}

/**
 * World's market maker for event markets (JanusFI, program `JanusXpm…`), reverse-engineered from
 * mainnet trades in December 2026 (docs/RESEARCH.md, section 7). Users reach it through DFlow, whose
 * router authority signs the maker's trade instruction alongside the trader.
 */
export const MAKER = {
  program: new PublicKey('JanusXpm3gsW3c9ErNoUgHppL8dGLvZKB7uekkJEYFP'),
  /** DFlow's router authority: a required second signer of every trade (impersonated). */
  routerAuthority: new PublicKey('8xeaWCsJYxRoudEZGJWURdfrtFhLYZz9b4iHJnW5tb3d'),
  /** A CASH account of DFlow's that every trade passes. */
  routerCash: new PublicKey('HWaTfEwD1wq6bwNxGxTRHSkP7gHcnbUujnya3299woKC'),
  /** Per-market maker state (451 bytes): the maker's config, the market and its price oracle. */
  state: { size: 451, config: 1, market: 65, oracle: 97 },
  /**
   * Per-market price oracle (owned by `orafZ4Bd…`, 112 bytes), written by the maker's quoter.
   * The maker quotes around `fairPrice` (YES, in millionths of CASH) and refuses, or quotes 1.00,
   * when `slot` and `timestamp` are stale.
   */
  oracle: { slot: 8, timestampNs: 16, fairPrice: 56 },
  /** `[7, side (0 YES, 1 NO), direction (0 buy, 1 sell), u64 amount, 0]`: CASH in for a buy, tokens for a sell. */
  tradeInstruction: 7,
} as const;

export function makerTradeData(side: 'YES' | 'NO', direction: 'buy' | 'sell', amount: bigint): Buffer {
  const data = Buffer.alloc(12);
  data[0] = MAKER.tradeInstruction;
  data[1] = side === 'YES' ? 0 : 1;
  data[2] = direction === 'buy' ? 0 : 1;
  data.writeBigUInt64LE(amount, 3);
  return data;
}
