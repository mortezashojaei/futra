import { type Command, InvalidArgumentError } from 'commander';
import { JupiterPerps, type Position } from '../../protocols/jupiter-perps/index.js';
import type { CliContext } from '../context.js';
import { formatPercent, formatPrice, formatUsd, table } from '../output.js';

export function registerPerps(program: Command, cli: CliContext): void {
  const perps = program.command('perps').description('Jupiter Perpetuals (JLP pool), original program');

  perps
    .command('markets')
    .description('list the pool’s tokens and oracle prices')
    .action(async () => {
      const jup = await JupiterPerps.load(await cli.fork());
      const markets = jup.markets();
      cli.output({ slot: jup.fork.forkSlot, markets }, () => {
        cli.print(`Jupiter Perps · slot ${jup.fork.forkSlot}\n`);
        cli.print(
          table(markets, [
            { header: 'TOKEN', value: (m) => m.symbol },
            { header: 'ORACLE PRICE', value: (m) => formatPrice(m.price), align: 'right' },
            {
              header: 'ROLE',
              value: (m) => (m.tradable ? 'perp market' : m.isStable ? 'stable collateral' : 'closed'),
            },
          ]),
        );
      });
    });

  perps
    .command('position')
    .description('a live position and the price at which the program would liquidate it')
    .argument('<address>', 'position account')
    .action(async (address: string) => {
      const jup = await JupiterPerps.load(await cli.fork());
      const position = await jup.fetchPosition(address);
      const row = analyse(jup, position);
      cli.output({ slot: jup.fork.forkSlot, ...row }, () => {
        cli.print(describe(cli, row));
      });
    });

  perps
    .command('positions')
    .description("a wallet's open positions with their liquidation prices (needs getProgramAccounts)")
    .argument('<owner>', 'wallet address')
    .option('--all', 'include closed position accounts')
    .action(async (owner: string, options: { all?: boolean }) => {
      const jup = await JupiterPerps.load(await cli.fork());
      const positions = (await jup.fetchPositions(owner)).filter((p) => options.all || p.open);
      const rows = positions.map((p) => analyse(jup, p));
      cli.output({ slot: jup.fork.forkSlot, owner, positions: rows }, () => {
        if (rows.length === 0) {
          cli.print(`no ${options.all ? '' : 'open '}positions for ${owner}`);
          return;
        }
        cli.print(`${rows.length} position${rows.length === 1 ? '' : 's'} · slot ${jup.fork.forkSlot}\n`);
        cli.print(positionTable(rows));
      });
    });

  perps
    .command('recent')
    .description('open positions touched by the latest Jupiter Perps transactions, with liquidation prices')
    .option('-t, --transactions <count>', 'recent pool transactions to scan (1-1000)', parseTransactions, 20)
    .option('--all', 'include closed position accounts')
    .action(async (options: { transactions: number; all?: boolean }) => {
      const { transactions } = options;
      const jup = await JupiterPerps.load(await cli.fork());
      const recent = await jup.fetchRecentPositions({ transactions });
      const rows = recent.positions.filter((p) => options.all || p.open).map((p) => analyse(jup, p));
      const { read, unread } = recent;
      cli.output({ slot: jup.fork.forkSlot, transactions, read, unread, positions: rows }, () => {
        const scanned = `last ${transactions} pool transactions: ${read + unread} succeeded${unread ? `, ${unread} not served by the RPC` : ''}`;
        if (rows.length === 0) {
          cli.print(`no ${options.all ? '' : 'open '}positions · ${scanned}`);
          return;
        }
        cli.print(`${rows.length} position${rows.length === 1 ? '' : 's'} · ${scanned} · slot ${jup.fork.forkSlot}\n`);
        cli.print(positionTable(rows));
      });
    });
}

function positionTable(rows: PositionRow[]): string {
  return table(rows, [
    { header: 'MARKET', value: (r) => `${r.side.toUpperCase()} ${r.market}` },
    { header: 'SIZE', value: (r) => formatUsd(r.sizeUsd), align: 'right' },
    { header: 'COLLATERAL', value: (r) => formatUsd(r.collateralUsd), align: 'right' },
    { header: 'ENTRY', value: (r) => formatPrice(r.entryPrice), align: 'right' },
    { header: 'ORACLE', value: (r) => formatPrice(r.oraclePrice), align: 'right' },
    {
      header: 'LIQUIDATES AT',
      value: (r) => (r.liquidationPrice === null ? '—' : formatPrice(r.liquidationPrice)),
      align: 'right',
    },
    {
      header: 'DISTANCE',
      value: (r) => (r.distance === null ? '—' : formatPercent(r.distance)),
      align: 'right',
    },
    { header: 'ADDRESS', value: (r) => r.address },
  ]);
}

interface PositionRow {
  address: string;
  owner: string;
  market: string;
  side: Position['side'];
  open: boolean;
  sizeUsd: number;
  collateralUsd: number;
  entryPrice: number;
  oraclePrice: number;
  liquidationPrice: number | null;
  /** Oracle move to the liquidation price, as a fraction. */
  distance: number | null;
}

function analyse(jup: JupiterPerps, p: Position): PositionRow {
  const oraclePrice = jup.price(p.market);
  const liquidationPrice = p.open ? jup.liquidationPrice(p.address) : null;
  return {
    address: p.address.toBase58(),
    owner: p.owner.toBase58(),
    market: p.market,
    side: p.side,
    open: p.open,
    sizeUsd: p.sizeUsd,
    collateralUsd: p.collateralUsd,
    entryPrice: p.entryPrice,
    oraclePrice,
    liquidationPrice,
    distance: liquidationPrice === null ? null : liquidationPrice / oraclePrice - 1,
  };
}

function describe(cli: CliContext, r: PositionRow): string {
  if (!r.open) return `${r.address} is closed`;
  const lines = [
    `${cli.style('bold', `${r.side.toUpperCase()} ${r.market}`)}  ${formatUsd(r.sizeUsd)} notional · ${formatUsd(r.collateralUsd)} collateral · ${(r.sizeUsd / r.collateralUsd).toFixed(1)}x`,
    `entry ${formatPrice(r.entryPrice)} · oracle ${formatPrice(r.oraclePrice)}`,
  ];
  lines.push(
    r.liquidationPrice === null
      ? 'the program would not liquidate this position at any price'
      : `the program liquidates at ${cli.style('bold', formatPrice(r.liquidationPrice))} (${formatPercent(r.distance ?? 0)} from the oracle)`,
  );
  return lines.join('\n');
}

function parseTransactions(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 1000)
    throw new InvalidArgumentError(`expected a whole number from 1 to 1000, got "${value}"`);
  return n;
}
