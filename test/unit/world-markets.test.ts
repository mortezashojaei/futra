import { describe, expect, it } from 'vitest';
import { describeOutcome, leavesWinnersUnpaid, summarizeSettlement } from '../../src/cli/commands/world.js';
import { type SettlementReport, titleMatches } from '../../src/index.js';

const report = (overrides: Partial<SettlementReport>): SettlementReport => ({
  market: 'm',
  group: null,
  outcome: 'YES',
  resolved: true,
  vaultBefore: 100,
  vaultAfter: 0,
  owedToWallets: 100,
  heldByPrograms: 0,
  solvent: true,
  walletsPaid: 3,
  totalPaid: 70,
  refused: [
    { reason: 'InsufficientLamportsForSettlementAta', wallets: 2, amount: 20 },
    { reason: 'InsufficientFundsForRent', wallets: 1, amount: 10 },
  ],
  refusals: [],
  walletsWithoutSettings: 0,
  cashAccountsCreated: 0,
  cashAccountRent: 0,
  payouts: [{ user: 'u', receiver: 'r', burned: 70, paid: 70 }],
  ...overrides,
});

describe('world markets --settle rows', () => {
  it('totals refusals across program errors and drops the per-wallet lists', () => {
    const s = summarizeSettlement(report({}));
    expect(s).toMatchObject({ refusedWallets: 3, refusedAmount: 30, walletsPaid: 3, totalPaid: 70 });
    expect(s).not.toHaveProperty('payouts');
    expect(s).not.toHaveProperty('refusals');
    expect(describeOutcome(s)).toBe('3 wallets refused 30.00 CASH');
  });

  it('describes markets where everyone is paid, nobody wins, the vault is short, or resolve fails', () => {
    const paid = summarizeSettlement(report({ refused: [], walletsPaid: 1 }));
    expect(describeOutcome(paid)).toBe('all 1 wallet paid');
    expect(describeOutcome(summarizeSettlement(report({ refused: [], owedToWallets: 0, walletsPaid: 0 })))).toBe(
      'no wallet winners',
    );
    expect(describeOutcome(summarizeSettlement(report({ solvent: false })))).toBe(
      'UNDERCOLLATERALISED · 3 wallets refused 30.00 CASH',
    );
    const created = summarizeSettlement(
      report({ refused: [], walletsPaid: 6, cashAccountsCreated: 4, cashAccountRent: 0.00615696 }),
    );
    expect(created).toMatchObject({ cashAccountsCreated: 4, cashAccountRent: 0.00615696 });
    expect(describeOutcome(created)).toBe('all 6 wallets paid · 4 accounts created');
    expect(describeOutcome(summarizeSettlement(report({ resolved: false, resolveError: 'MarketIsGroupMember' })))).toBe(
      'resolve refused: MarketIsGroupMember',
    );
  });
});

describe('leavesWinnersUnpaid', () => {
  it('flags refused payouts, a short vault and a refused resolve, not a market where every winner is paid', () => {
    expect(leavesWinnersUnpaid(summarizeSettlement(report({})))).toBe(true);
    expect(leavesWinnersUnpaid(summarizeSettlement(report({ refused: [], solvent: false })))).toBe(true);
    expect(leavesWinnersUnpaid(summarizeSettlement(report({ refused: [], resolved: false })))).toBe(true);
    expect(leavesWinnersUnpaid(summarizeSettlement(report({ refused: [] })))).toBe(false);
    expect(leavesWinnersUnpaid(summarizeSettlement(report({ refused: [], owedToWallets: 0 })))).toBe(false);
  });
});

describe('titleMatches', () => {
  it('needs every word of the search somewhere in the title, ignoring case', () => {
    expect(titleMatches('Max Verstappen wins DC26', 'verstappen')).toBe(true);
    expect(titleMatches('Max Verstappen wins DC26', '  dc26   MAX ')).toBe(true);
    expect(titleMatches('Max Verstappen wins DC26', 'verstappen albon')).toBe(false);
    expect(titleMatches(null, 'btc')).toBe(false);
    expect(titleMatches('BTC Up', '   ')).toBe(false);
  });
});
