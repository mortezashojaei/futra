import type { PublicKey } from '@solana/web3.js';
import type { Holder, Outcome, RedeemResult, World } from './index.js';

export interface SettlementReport {
  market: string;
  group: string | null;
  outcome: Outcome;
  resolved: boolean;
  resolveError?: string;
  vaultBefore: number;
  vaultAfter: number;
  /** Outstanding winning tokens held by wallets before settlement (each worth 1 CASH). */
  owedToWallets: number;
  totalPaid: number;
  paidOut: number;
  failed: { user: string; error: string }[];
  skipped: { user: string; reason: string }[];
  /** Winning tokens held by program-owned accounts (e.g. the maker), not paid out by World. */
  heldByPrograms: number;
  /** Vault collateral covers every outstanding winning token (wallets and programs). */
  solvent: boolean;
  /** Winning tokens of wallets whose payout the program refused, grouped by program error. */
  failuresByReason: Record<string, { wallets: number; amount: number }>;
  /** Wallet holders with no World user-settings account (paid to the wallet itself). */
  withoutSettings: number;
  payouts: { user: string; receiver: string; burned: number; paid: number }[];
}

/**
 * Resolve the market and push every wallet holder's payout, the way World's operator does after
 * an event ends. Answers "if this outcome happened now, does every winner get paid in full?"
 * The fork is left in the settled state; snapshot before calling to compare outcomes.
 */
export async function settleMarket(world: World, outcome: Outcome, holders?: Holder[]): Promise<SettlementReport> {
  const before = world.state();
  const res = world.resolve(outcome);
  const report: SettlementReport = {
    market: world.market.toBase58(),
    group: world.group?.toBase58() ?? null,
    outcome,
    resolved: res.ok,
    resolveError: res.ok ? undefined : res.error?.name ?? res.error?.message,
    vaultBefore: before.vaultCash,
    vaultAfter: before.vaultCash,
    owedToWallets: 0,
    totalPaid: 0,
    paidOut: 0,
    failed: [],
    skipped: [],
    heldByPrograms: 0,
    solvent: true,
    failuresByReason: {},
    withoutSettings: 0,
    payouts: [],
  };
  if (!res.ok) return report;
  const st = world.state();
  const win = st.outcomeBps === 10_000 ? 'YES' : st.outcomeBps === 0 ? 'NO' : null;
  if (!win) throw new Error('split outcomes are not supported yet');
  const list = (holders ?? (await world.holders(win))).filter((h) => h.side === win);
  const seen = new Set<string>();
  for (const h of list) {
    const key = h.owner.toBase58();
    if (seen.has(key)) continue;
    seen.add(key);
    if (!h.isWallet) {
      report.heldByPrograms += h.amount;
      report.skipped.push({ user: key, reason: 'program-owned holder' });
      continue;
    }
    report.owedToWallets += h.amount;
    const fail = (reason: string) => {
      report.failed.push({ user: key, error: reason });
      const f = (report.failuresByReason[reason] ??= { wallets: 0, amount: 0 });
      f.wallets++;
      f.amount += h.amount;
    };
    if (!world.payoutReceiver(h.owner)) report.withoutSettings++;
    let r: RedeemResult;
    try {
      r = await world.redeem(h.owner as PublicKey);
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
      continue;
    }
    if (r.skipped) report.skipped.push({ user: key, reason: r.skipped });
    else if (!r.result?.ok) fail(r.result?.error?.name ?? (r.result?.error?.message ?? 'unknown').replace(/^TransactionError(\w+).*$/, '$1'));
    else {
      report.paidOut++;
      report.totalPaid += r.paid;
      report.payouts.push({ user: key, receiver: r.receiver.toBase58(), burned: r.burned, paid: r.paid });
    }
  }
  report.vaultAfter = world.state().vaultCash;
  report.solvent = report.vaultBefore + 1e-6 >= report.owedToWallets + report.heldByPrograms;
  return report;
}
