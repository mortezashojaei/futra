/**
 * World (prediCt) on-chain layout, reverse-engineered from mainnet in December 2026.
 * World publishes no IDL; every offset and discriminator here was confirmed against live
 * accounts and by executing the production program (see docs/RESEARCH.md §6).
 */
import { PublicKey } from '@solana/web3.js';

export const PROGRAM_ID = new PublicKey('prediCtPZCttYMvm2W3PtxmMxLmT1dtN7riU6Cxh6tM');
export const EVENT_AUTHORITY = PublicKey.findProgramAddressSync([Buffer.from('__event_authority')], PROGRAM_ID)[0];

export const ACCOUNT_DISC = {
  market: 'dbbed53700e3c69a',
  group: 'd1f9d03fb659bafe',
  userSettings: '93e578389e564dd1',
} as const;

export const IX = {
  initializeMarket: '2323bdc19b30aacb',
  split: '7cbd1b2bd8289342',
  merge: '948dec2fae7e456f',
  determineOutcome: '1871166631956d52', // + u16 outcome (0..10000), standalone markets
  determineGroupMemberOutcome: '03aa5c6e9b8f21cc', // + u16 outcome, markets inside a group
  redeemOutcomeForUser: '0011a762e91c6b34', // standalone markets, operator pushes payout
  redeemGroupMemberForUser: 'e52225fe5bf890fe', // group members, operator pushes payout
  closeMarket: '589af8ba300e7bf4',
  initUserSettings: '8e643ffecb324361',
  setUserSettings: '1ccbdc6777985d72',
} as const;

/** Market account (320 bytes). */
export const MARKET = {
  operator: 8,
  cashMint: 40,
  yesMint: 72,
  noMint: 104,
  vault: 136, // standalone collateral vault; group members use the group's vault
  resolvedAt: 176, // u64, zero until resolved
  outcome: 184, // u16, 10000 = YES, 0 = NO
  // u64 at 192 is non-zero on many markets but is NOT a group flag (verified); membership is
  // decided by asking the program (see World.fork).
  unknown192: 192,
} as const;

/** Group account: header, then members as 36-byte slots (32-byte market + 4 bytes). */
export const GROUP = {
  vault: 72,
  firstMember: 123,
  memberStride: 36,
} as const;

/** User settings PDA `["user_settings", user]` (113 bytes). */
export const USER_SETTINGS = {
  owner: 8,
  payoutReceiver: 41,
} as const;

export const OUTCOME_YES = 10_000;
export const OUTCOME_NO = 0;

export const pubkeyAt = (data: Buffer, offset: number) => new PublicKey(data.subarray(offset, offset + 32));

export function userSettingsAddress(user: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from('user_settings'), user.toBuffer()], PROGRAM_ID)[0];
}

export function groupMembers(groupData: Buffer): PublicKey[] {
  const out: PublicKey[] = [];
  for (let o = GROUP.firstMember; o + 32 <= groupData.length; o += GROUP.memberStride) {
    const k = pubkeyAt(groupData, o);
    if (!k.equals(PublicKey.default)) out.push(k);
  }
  return out;
}
