import { PublicKey, TransactionMessage, VersionedTransaction } from '@solana/web3.js';
import { type Command, InvalidArgumentError } from 'commander';
import type { Fork } from '../../core/fork.js';
import {
  createCashAccountInstruction,
  type MarketListing,
  type SettlementReport,
  World,
} from '../../protocols/world/index.js';
import { type CliContext, parseAddress } from '../context.js';
import { formatNumber, table } from '../output.js';
import { ALERT_EXIT_CODE } from './perps.js';

const ALERT_HELP =
  'exit 3 if the program would leave a winner unpaid (resolve refused, vault short, or a payout refused)';

export function registerWorld(program: Command, cli: CliContext): void {
  const world = program.command('world').description('World (world.xyz) prediction markets, original program');

  const markets = world
    .command('markets')
    .description('live markets with the most outstanding YES tokens (needs getProgramAccounts)')
    .option('-n, --limit <count>', 'how many', parseCount, 15)
    .option('-s, --search <words>', 'only markets whose title contains every word (any case)', parseSearch)
    .option('--settle', 'also settle each market both ways on the fork and report refused payouts')
    .option(
      '--create-cash-accounts',
      'with --settle: create the missing CASH account of each refused winner and pay again',
    )
    .option('--alert', `with --settle: ${ALERT_HELP}, or a market could not be settled`);
  markets.action(async (options: MarketsOptions) => {
    if (options.createCashAccounts && !options.settle) {
      markets.error('error: --create-cash-accounts needs --settle');
    }
    if (options.alert && !options.settle) {
      markets.error('error: --alert needs --settle');
    }
    const createCashAccounts = options.createCashAccounts === true;
    const fork = await cli.fork();
    const listings = await World.listMarkets(fork, { limit: options.limit, search: options.search });
    if (listings.length === 0 && options.search !== undefined) {
      cli.note(`no open market's title contains every word of "${options.search}"`);
    }
    if (!options.settle) {
      cli.output(listings, () => {
        if (listings.length === 0) return;
        cli.print(
          table(listings, [
            { header: 'MARKET', value: (l) => l.market.toBase58() },
            { header: 'YES SUPPLY', value: (l) => formatNumber(l.yesSupply), align: 'right' },
            { header: 'TITLE', value: (l) => l.title ?? '' },
          ]),
        );
      });
      return;
    }
    const rows: SettledListing[] = [];
    for (const [i, l] of listings.entries()) {
      const address = l.market.toBase58();
      cli.note(`settling ${address} (${i + 1}/${listings.length})…`);
      try {
        const market = await World.load(fork, l.market);
        await market.fetchHolders();
        const settle = (outcome: 'YES' | 'NO') =>
          summarizeSettlement(fork.sandbox(() => market.settle(outcome, { createCashAccounts })));
        rows.push({ ...l, group: market.group, yes: settle('YES'), no: settle('NO') });
      } catch (error) {
        rows.push({ ...l, error: error instanceof Error ? error.message : String(error) });
      }
    }
    const alert = options.alert
      ? {
          markets: rows
            .filter((r) => r.error !== undefined || [r.yes, r.no].some((s) => s && leavesWinnersUnpaid(s)))
            .map((r) => r.market.toBase58()),
        }
      : undefined;
    if (alert && alert.markets.length > 0) cli.exitCode = ALERT_EXIT_CODE;
    cli.output({ slot: fork.forkSlot, markets: rows, ...(alert ? { alert } : {}) }, () => {
      if (rows.length === 0) return;
      cli.print(
        table(rows, [
          { header: 'MARKET', value: (r) => r.market.toBase58() },
          { header: 'YES SUPPLY', value: (r) => formatNumber(r.yesSupply), align: 'right' },
          { header: 'IF YES WINS', value: (r) => (r.error ? `failed: ${r.error}` : outcomeCell(cli, r.yes)) },
          { header: 'IF NO WINS', value: (r) => (r.error ? '' : outcomeCell(cli, r.no)) },
          { header: 'TITLE', value: (r) => r.title ?? '' },
        ]),
      );
      const settled = rows.filter((r) => !r.error);
      cli.print('');
      for (const side of ['yes', 'no'] as const) {
        const refusing = settled.flatMap((r) => (r[side] && r[side].refusedWallets > 0 ? [r[side]] : []));
        const wallets = refusing.reduce((n, s) => n + s.refusedWallets, 0);
        const amount = refusing.reduce((n, s) => n + s.refusedAmount, 0);
        const summaries = settled.flatMap((r) => (r[side] ? [r[side]] : []));
        const accounts = summaries.reduce((n, s) => n + s.cashAccountsCreated, 0);
        const rent = summaries.reduce((n, s) => n + s.cashAccountRent, 0);
        cli.print(
          `if ${side.toUpperCase()} wins: the program refuses winners in ${refusing.length} of ${settled.length} markets${
            wallets > 0 ? `, ${plural(wallets, 'wallet')} and ${formatNumber(amount)} CASH in all` : ''
          }${
            createCashAccounts
              ? `, after creating ${plural(accounts, 'missing CASH account')} (${formatNumber(rent, 8)} SOL rent)`
              : ''
          }`,
        );
      }
      cli.print(cli.style('dim', `slot ${fork.forkSlot}`));
      cli.print(
        cli.style(
          'dim',
          'each market resolved and paid out on the local fork only; `world settle <market> --refused` names the wallets',
        ),
      );
    });
    if (alert && !cli.options.json) {
      const n = alert.markets.length;
      if (n === 0) cli.note('\nno market leaves a winner unpaid');
      else
        cli.io.stderr(
          `\nalert: ${plural(n, 'market')} would leave winners unpaid or could not be settled: ${alert.markets.join(', ')}`,
        );
    }
  });

  world
    .command('market')
    .description("a market's state and its largest holders")
    .argument('<address>', 'market account', parseAddress)
    .option('-n, --top <count>', 'holders to show', parseCount, 20)
    .action(async (address: string, options: { top: number }) => {
      const market = await loadWithHolders(cli, address);
      const s = market.state();
      const holders = market.holders();
      cli.output({ slot: market.fork.forkSlot, ...s, holders }, () => {
        const status = s.resolved ? `resolved, ${s.outcomeBps / 100}% YES` : 'unresolved';
        if (s.title) cli.print(cli.style('bold', s.title));
        cli.print(
          `${cli.style('bold', address)} · ${s.group ? `group ${s.group.toBase58()}` : 'standalone'} · ${status}`,
        );
        cli.print(
          `vault ${formatNumber(s.vaultCash)} CASH · YES supply ${formatNumber(s.yesSupply)} · NO supply ${formatNumber(s.noSupply)}`,
        );
        cli.print(`operator ${s.operator.toBase58()} · slot ${market.fork.forkSlot}\n`);
        cli.print(
          table(holders.slice(0, options.top), [
            { header: 'SIDE', value: (h) => h.side },
            { header: 'AMOUNT', value: (h) => formatNumber(h.amount, 6), align: 'right' },
            { header: 'HOLDER', value: (h) => h.owner.toBase58() },
            { header: '', value: (h) => (h.isWallet ? '' : cli.style('dim', 'program-owned')) },
          ]),
        );
        if (holders.length > options.top) cli.print(cli.style('dim', `  … ${holders.length - options.top} more`));
      });
    });

  const settle = world
    .command('settle')
    .description('resolve as the operator and push every payout; reports whether each winner is paid in full')
    .argument('<address>', 'market account', parseAddress)
    .option('--outcome <outcome>', 'YES, NO or both', parseOutcome, 'both')
    .option('--refused', 'list each wallet the program refuses to pay')
    .option('--create-cash-accounts', 'create the missing CASH account of each refused winner and pay again')
    .option('--alert', ALERT_HELP)
    .option(
      '--fix-transactions <payer>',
      'with --create-cash-accounts: print unsigned mainnet transactions that create those accounts, paid by <payer>, simulated on mainnet first',
      parseAddress,
    )
    .action(
      async (
        address: string,
        options: {
          outcome: 'YES' | 'NO' | 'both';
          refused?: boolean;
          createCashAccounts?: boolean;
          alert?: boolean;
          fixTransactions?: string;
        },
      ) => {
        if (options.fixTransactions && !options.createCashAccounts) {
          settle.error('error: --fix-transactions needs --create-cash-accounts');
        }
        const market = await loadWithHolders(cli, address);
        const outcomes = options.outcome === 'both' ? (['YES', 'NO'] as const) : [options.outcome];
        const createCashAccounts = options.createCashAccounts === true;
        const reports = outcomes.map((outcome) =>
          market.fork.sandbox(() => market.settle(outcome, { createCashAccounts })),
        );
        const { title } = market.state();
        const alert = options.alert
          ? { outcomes: reports.filter((r) => leavesWinnersUnpaid(summarizeSettlement(r))).map((r) => r.outcome) }
          : undefined;
        if (alert && alert.outcomes.length > 0) cli.exitCode = ALERT_EXIT_CODE;
        const fix = options.fixTransactions
          ? await fixTransactions(market.fork, new PublicKey(options.fixTransactions), market.state().cashMint, reports)
          : undefined;
        if (fix?.simulations.some((s) => s.error)) cli.exitCode = 1;
        const data = {
          slot: market.fork.forkSlot,
          title,
          reports,
          ...(alert ? { alert } : {}),
          ...(fix ? { fix } : {}),
        };
        cli.output(data, () => {
          const group = market.group ? ` (group ${market.group.toBase58()})` : '';
          if (title) cli.print(cli.style('bold', title));
          cli.print(`${cli.style('bold', address)}${group} · slot ${market.fork.forkSlot}`);
          for (const r of reports) {
            cli.print(`\n${describeSettlement(cli, r)}`);
            if (options.refused && r.refusals.length > 0) cli.print(`\n${refusalTable(r)}`);
          }
          cli.print(
            cli.style(
              'dim',
              `\nimpersonated only the operator ${market.state().operator.toBase58()}; nothing was written to the market`,
            ),
          );
          if (fix) cli.print(`\n${describeFix(cli, fix)}`);
        });
        if (alert && !cli.options.json) {
          if (alert.outcomes.length === 0) cli.note('\nevery winner is paid in full');
          else cli.io.stderr(`\nalert: winners would go unpaid if ${alert.outcomes.join(' or ')} wins`);
        }
      },
    );
}

/** Unsigned mainnet transactions that create the CASH accounts a settlement created on the fork. */
export interface FixTransactions {
  payer: string;
  /** Each account once, across all settled outcomes. */
  accounts: { owner: string; address: string }[];
  blockhash: string;
  /** Base64 wire transactions (v0), signatures left empty for the payer to sign. */
  transactions: string[];
  /** Mainnet `simulateTransaction` of each, without signature checks. */
  simulations: { slot: number; error: string | null; unitsConsumed: number | null }[];
}

/** Associated-account creations per transaction; 10 keeps a v0 transaction under 1,232 bytes. */
export const CASH_ACCOUNTS_PER_TRANSACTION = 10;

/** Build the instructions into transactions of at most `CASH_ACCOUNTS_PER_TRANSACTION` creations each. */
export function cashAccountTransactions(
  payer: PublicKey,
  cashMint: PublicKey,
  owners: string[],
  blockhash: string,
): VersionedTransaction[] {
  const transactions: VersionedTransaction[] = [];
  for (let i = 0; i < owners.length; i += CASH_ACCOUNTS_PER_TRANSACTION) {
    const instructions = owners
      .slice(i, i + CASH_ACCOUNTS_PER_TRANSACTION)
      .map((owner) => createCashAccountInstruction(payer, owner, cashMint));
    const message = new TransactionMessage({ payerKey: payer, recentBlockhash: blockhash, instructions });
    transactions.push(new VersionedTransaction(message.compileToV0Message()));
  }
  return transactions;
}

async function fixTransactions(
  fork: Fork,
  payer: PublicKey,
  cashMint: PublicKey,
  reports: SettlementReport[],
): Promise<FixTransactions> {
  const accounts = [...new Map(reports.flatMap((r) => r.cashAccounts).map((a) => [a.address, a])).values()];
  const { blockhash } = await fork.query((rpc) => rpc.getLatestBlockhash());
  const transactions = cashAccountTransactions(
    payer,
    cashMint,
    accounts.map((a) => a.owner),
    blockhash,
  );
  const simulations: FixTransactions['simulations'] = [];
  for (const tx of transactions) {
    const { context, value } = await fork.query((rpc) =>
      rpc.simulateTransaction(tx, { sigVerify: false, replaceRecentBlockhash: true }),
    );
    simulations.push({
      slot: context.slot,
      error: value.err === null ? null : typeof value.err === 'string' ? value.err : JSON.stringify(value.err),
      unitsConsumed: value.unitsConsumed ?? null,
    });
  }
  return {
    payer: payer.toBase58(),
    accounts,
    blockhash,
    transactions: transactions.map((tx) => Buffer.from(tx.serialize()).toString('base64')),
    simulations,
  };
}

function describeFix(cli: CliContext, fix: FixTransactions): string {
  if (fix.accounts.length === 0) return 'no CASH account is missing for a refused winner; nothing to send';
  const failed = fix.simulations.filter((s) => s.error);
  const slots = [...new Set(fix.simulations.map((s) => s.slot))].join(', ');
  const verdict =
    failed.length === 0
      ? `all ${plural(fix.transactions.length, 'transaction')} succeed in a mainnet simulation (slot ${slots})`
      : cli.style(
          'red',
          `${failed.length} of ${fix.transactions.length} fail in a mainnet simulation (slot ${slots}): ${failed[0]?.error}`,
        );
  return [
    cli.style(
      'bold',
      `${plural(fix.transactions.length, 'unsigned transaction')} to create the ${plural(fix.accounts.length, 'CASH account')} on mainnet, fee and rent paid by ${fix.payer}`,
    ),
    `  ${verdict}`,
    cli.style('dim', `  blockhash ${fix.blockhash} expires in about a minute; sign with the payer and send, or rerun`),
    '',
    ...fix.transactions,
  ].join('\n');
}

async function loadWithHolders(cli: CliContext, address: string): Promise<World> {
  const market = await World.load(await cli.fork(), address);
  if (market.holders().length === 0) {
    cli.note('fetching holders from mainnet…');
    await market.fetchHolders();
  }
  return market;
}

function describeSettlement(cli: CliContext, r: SettlementReport): string {
  const owed = r.owedToWallets + r.heldByPrograms;
  const lines = [`${cli.style('bold', `if ${r.outcome} wins`)}`];
  if (!r.resolved) return [...lines, `  the program refused to resolve: ${r.resolveError}`].join('\n');
  lines.push(
    `  collateral  vault ${formatNumber(r.vaultBefore)} CASH for ${formatNumber(owed)} winning tokens → ${
      r.solvent ? cli.style('green', 'solvent') : cli.style('red', 'UNDERCOLLATERALISED')
    }`,
    `  payouts     ${r.walletsPaid} wallets paid ${formatNumber(r.totalPaid)} of ${formatNumber(r.owedToWallets)} CASH owed`,
  );
  if (r.cashAccountsCreated > 0) {
    lines.push(
      `  accounts    created ${plural(r.cashAccountsCreated, 'missing CASH account')} for refused winners, ${formatNumber(r.cashAccountRent, 8)} SOL rent`,
    );
  }
  for (const f of r.refused) {
    lines.push(
      `  ${cli.style('yellow', 'refused')}     ${f.wallets} wallets, ${formatNumber(f.amount)} CASH: ${f.reason}`,
    );
  }
  if (r.heldByPrograms > 0) {
    lines.push(
      `  programs    ${formatNumber(r.heldByPrograms)} tokens held by program accounts (World does not push these)`,
    );
  }
  return lines.join('\n');
}

export interface SettlementSummary {
  resolved: boolean;
  resolveError?: string;
  solvent: boolean;
  owedToWallets: number;
  walletsPaid: number;
  totalPaid: number;
  refusedWallets: number;
  refusedAmount: number;
  refused: SettlementReport['refused'];
  cashAccountsCreated: number;
  cashAccountRent: number;
}

interface SettledListing extends MarketListing {
  group?: PublicKey | null;
  yes?: SettlementSummary;
  no?: SettlementSummary;
  /** Why the market could not be loaded or settled. */
  error?: string;
}

/** A settlement report without the per-wallet lists, for one row per market. */
export function summarizeSettlement(r: SettlementReport): SettlementSummary {
  return {
    resolved: r.resolved,
    ...(r.resolveError ? { resolveError: r.resolveError } : {}),
    solvent: r.solvent,
    owedToWallets: r.owedToWallets,
    walletsPaid: r.walletsPaid,
    totalPaid: r.totalPaid,
    refusedWallets: r.refused.reduce((n, f) => n + f.wallets, 0),
    refusedAmount: r.refused.reduce((n, f) => n + f.amount, 0),
    refused: r.refused,
    cashAccountsCreated: r.cashAccountsCreated,
    cashAccountRent: r.cashAccountRent,
  };
}

/** Whether settling leaves a wallet winner unpaid: resolve refused, vault short, or a payout refused. */
export function leavesWinnersUnpaid(s: Pick<SettlementSummary, 'resolved' | 'solvent' | 'refusedWallets'>): boolean {
  return !s.resolved || !s.solvent || s.refusedWallets > 0;
}

export function describeOutcome(s: SettlementSummary): string {
  if (!s.resolved) return `resolve refused: ${s.resolveError ?? 'unknown error'}`;
  const parts = [];
  if (!s.solvent) parts.push('UNDERCOLLATERALISED');
  if (s.owedToWallets === 0) parts.push('no wallet winners');
  else if (s.refusedWallets === 0) parts.push(`all ${plural(s.walletsPaid, 'wallet')} paid`);
  else parts.push(`${plural(s.refusedWallets, 'wallet')} refused ${formatNumber(s.refusedAmount)} CASH`);
  if (s.cashAccountsCreated > 0) parts.push(`${plural(s.cashAccountsCreated, 'account')} created`);
  return parts.join(' · ');
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function outcomeCell(cli: CliContext, s: SettlementSummary | undefined): string {
  if (!s) return '';
  const text = describeOutcome(s);
  return !s.resolved || !s.solvent ? cli.style('red', text) : s.refusedWallets > 0 ? cli.style('yellow', text) : text;
}

function refusalTable(r: SettlementReport): string {
  return table(r.refusals, [
    { header: 'WALLET', value: (f) => f.user },
    { header: `${r.outcome} TOKENS`, value: (f) => formatNumber(f.amount, 6), align: 'right' },
    { header: 'PROGRAM ERROR', value: (f) => f.reason },
  ]);
}

interface MarketsOptions {
  limit: number;
  search?: string;
  settle?: boolean;
  createCashAccounts?: boolean;
  alert?: boolean;
}

function parseSearch(value: string): string {
  if (!/\S/.test(value)) throw new InvalidArgumentError('expected at least one word');
  return value;
}

function parseCount(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0)
    throw new InvalidArgumentError(`expected a positive whole number, got "${value}"`);
  return n;
}

function parseOutcome(value: string): 'YES' | 'NO' | 'both' {
  const v = value.toUpperCase();
  if (v === 'YES' || v === 'NO') return v;
  if (v === 'BOTH') return 'both';
  throw new InvalidArgumentError(`expected YES, NO or both, got "${value}"`);
}
