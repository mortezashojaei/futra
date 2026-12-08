import { type Command, InvalidArgumentError } from 'commander';
import { type SettlementReport, World } from '../../protocols/world/index.js';
import type { CliContext } from '../context.js';
import { formatNumber, table } from '../output.js';

export function registerWorld(program: Command, cli: CliContext): void {
  const world = program.command('world').description('World (world.xyz) prediction markets, original program');

  world
    .command('markets')
    .description('live markets with the most outstanding YES tokens (needs getProgramAccounts)')
    .option('-n, --limit <count>', 'how many', parseCount, 15)
    .action(async (options: { limit: number }) => {
      const listings = await World.listMarkets(await cli.fork(), { limit: options.limit });
      cli.output(listings, () => {
        cli.print(
          table(listings, [
            { header: 'MARKET', value: (l) => l.market.toBase58() },
            { header: 'YES SUPPLY', value: (l) => formatNumber(l.yesSupply), align: 'right' },
          ]),
        );
      });
    });

  world
    .command('market')
    .description("a market's state and its largest holders")
    .argument('<address>', 'market account')
    .option('-n, --top <count>', 'holders to show', parseCount, 20)
    .action(async (address: string, options: { top: number }) => {
      const market = await loadWithHolders(cli, address);
      const s = market.state();
      const holders = market.holders();
      cli.output({ slot: market.fork.forkSlot, ...s, holders }, () => {
        const status = s.resolved ? `resolved, ${s.outcomeBps / 100}% YES` : 'unresolved';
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

  world
    .command('settle')
    .description('resolve as the operator and push every payout; reports whether each winner is paid in full')
    .argument('<address>', 'market account')
    .option('--outcome <outcome>', 'YES, NO or both', parseOutcome, 'both')
    .option('--refused', 'list each wallet the program refuses to pay')
    .option('--create-cash-accounts', "create each payout receiver's missing CASH account before its payout")
    .action(
      async (
        address: string,
        options: { outcome: 'YES' | 'NO' | 'both'; refused?: boolean; createCashAccounts?: boolean },
      ) => {
        const market = await loadWithHolders(cli, address);
        const outcomes = options.outcome === 'both' ? (['YES', 'NO'] as const) : [options.outcome];
        const createCashAccounts = options.createCashAccounts === true;
        const reports = outcomes.map((outcome) =>
          market.fork.sandbox(() => market.settle(outcome, { createCashAccounts })),
        );
        cli.output({ slot: market.fork.forkSlot, reports }, () => {
          const group = market.group ? ` (group ${market.group.toBase58()})` : '';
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
        });
      },
    );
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
      `  accounts    created ${r.cashAccountsCreated} missing CASH accounts first, ${formatNumber(r.cashAccountRent, 8)} SOL rent`,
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

function refusalTable(r: SettlementReport): string {
  return table(r.refusals, [
    { header: 'WALLET', value: (f) => f.user },
    { header: `${r.outcome} TOKENS`, value: (f) => formatNumber(f.amount, 6), align: 'right' },
    { header: 'PROGRAM ERROR', value: (f) => f.reason },
  ]);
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
