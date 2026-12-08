import { SystemProgram } from '@solana/web3.js';
import { type Command, InvalidArgumentError } from 'commander';
import { FutraError, TransactionFailedError } from '../../core/errors.js';
import { type CloseQuote, JupiterPerps, MAX_FEE_HORIZON, type Position } from '../../protocols/jupiter-perps/index.js';
import { parseDuration } from '../../scenario/schema.js';
import { type CliContext, parseAddress } from '../context.js';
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
    .argument('<address>', 'position account (for a wallet, use perps positions)', parseAddress)
    .option(
      '--after <duration>',
      'also price liquidation after this much borrow-fee accrual, up to 30d (e.g. "7d", "12h")',
      parseAfter,
    )
    .action(async (address: string, options: { after?: number }) => {
      const jup = await JupiterPerps.load(await cli.fork());
      await jup.fork.fetch([address]);
      if (jup.fork.getAccount(address)?.owner.equals(SystemProgram.programId)) {
        throw new FutraError(`${address} is a wallet, not a position; run: futra perps positions ${address}`);
      }
      const position = await jup.fetchPosition(address);
      await jup.fetchOwnerAccounts([address]);
      const row = analyse(jup, position);
      const outlook = position.open && options.after !== undefined ? afterFees(jup, position, options.after) : {};
      cli.output({ slot: jup.fork.forkSlot, ...row, ...outlook }, () => {
        cli.print(describe(cli, row, outlook));
      });
    });

  perps
    .command('positions')
    .description("a wallet's open positions with their liquidation prices (needs getProgramAccounts)")
    .argument('<owner>', 'wallet address', parseAddress)
    .option('--all', 'include closed position accounts')
    .option(
      '--sort <key>',
      'order rows by size (largest first), distance (closest to liquidation first) or fees (soonest fee liquidation first)',
      parseSort,
      'size',
    )
    .action(async (owner: string, options: { all?: boolean; sort: SortKey }) => {
      const jup = await JupiterPerps.load(await cli.fork());
      const positions = (await jup.fetchPositions(owner)).filter((p) => options.all || p.open);
      await jup.fetchOwnerAccounts(positions.map((p) => p.address));
      const rows = sortRows(
        positions.map((p) => analyse(jup, p)),
        options.sort,
      );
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
    .option(
      '--sort <key>',
      'order rows by size (largest first), distance (closest to liquidation first) or fees (soonest fee liquidation first)',
      parseSort,
      'size',
    )
    .action(async (options: { transactions: number; all?: boolean; sort: SortKey }) => {
      const { transactions } = options;
      const jup = await JupiterPerps.load(await cli.fork());
      const recent = await jup.fetchRecentPositions({ transactions });
      const positions = recent.positions.filter((p) => options.all || p.open);
      await jup.fetchOwnerAccounts(positions.map((p) => p.address));
      const rows = sortRows(
        positions.map((p) => analyse(jup, p)),
        options.sort,
      );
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

const SORT_KEYS = ['size', 'distance', 'fees'] as const;
export type SortKey = (typeof SORT_KEYS)[number];

/**
 * Orders rows for a risk view. `distance` is the absolute oracle move to the liquidation price; rows
 * with no value (closed, or not liquidatable within the search) go last, largest first among them.
 */
export function sortRows<T extends Pick<PositionRow, 'sizeUsd' | 'distance' | 'liquidatableByFeesIn'>>(
  rows: T[],
  key: SortKey,
): T[] {
  const metric = (r: T): number | null =>
    key === 'distance'
      ? r.distance === null
        ? null
        : Math.abs(r.distance)
      : key === 'fees'
        ? r.liquidatableByFeesIn
        : -r.sizeUsd;
  return [...rows].sort((a, b) => {
    const ma = metric(a);
    const mb = metric(b);
    if (ma === null || mb === null) return ma === mb ? b.sizeUsd - a.sizeUsd : ma === null ? 1 : -1;
    return ma - mb || b.sizeUsd - a.sizeUsd;
  });
}

function parseSort(value: string): SortKey {
  if (!(SORT_KEYS as readonly string[]).includes(value))
    throw new InvalidArgumentError(`expected one of ${SORT_KEYS.join(', ')}, got "${value}"`);
  return value as SortKey;
}

export function positionTable(rows: PositionRow[]): string {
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
    {
      header: 'FEES LIQUIDATE IN',
      value: (r) =>
        !r.open
          ? '—'
          : r.liquidatableByFeesIn === null
            ? `> ${formatSeconds(MAX_FEE_HORIZON)}`
            : r.liquidatableByFeesIn === 0
              ? 'now'
              : formatSeconds(r.liquidatableByFeesIn),
      align: 'right',
    },
    {
      header: 'PNL IF CLOSED',
      value: (r) =>
        r.closeNow === null
          ? '—'
          : 'error' in r.closeNow
            ? 'refused'
            : formatSignedUsd(r.closeNow.receivedUsd - r.collateralUsd),
      align: 'right',
    },
    { header: 'ADDRESS', value: (r) => r.address },
  ]);
}

export interface PositionRow {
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
  /**
   * Seconds until borrow fees alone make the program accept liquidation at today's prices; null if
   * closed or not within MAX_FEE_HORIZON.
   */
  liquidatableByFeesIn: number | null;
  /**
   * What closing the entire position now pays the owner, or the program's error if it refuses; null
   * if closed.
   */
  closeNow: CloseQuote | { error: string } | null;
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
    liquidatableByFeesIn: p.open ? jup.secondsToLiquidation(p.address) : null,
    closeNow: p.open ? closeNow(jup, p) : null,
  };
}

/** The liquidation price after `seconds` of borrow fees, at today's prices. */
interface AfterFees {
  after?: { seconds: number; liquidationPrice: number | null; distance: number | null };
}

function afterFees(jup: JupiterPerps, p: Position, seconds: number): AfterFees {
  const liquidationPrice = jup.fork.sandbox(() => {
    jup.advance(seconds);
    jup.refreshOracles();
    return jup.liquidationPrice(p.address);
  });
  const oraclePrice = jup.price(p.market);
  return {
    after: {
      seconds,
      liquidationPrice,
      distance: liquidationPrice === null ? null : liquidationPrice / oraclePrice - 1,
    },
  };
}

/** What closing the entire position now pays, or why the program refuses to close it. */
function closeNow(jup: JupiterPerps, p: Position): CloseQuote | { error: string } {
  try {
    return jup.closeQuote(p.address);
  } catch (error) {
    if (!(error instanceof TransactionFailedError)) throw error;
    return { error: error.result.error.name ?? error.result.error.message };
  }
}

function formatSeconds(seconds: number): string {
  const [value, unit] =
    seconds >= 2 * 86_400
      ? [seconds / 86_400, 'days']
      : seconds >= 3_600
        ? [seconds / 3_600, 'hours']
        : [Math.ceil(seconds / 60), 'minutes'];
  return `${Number(value.toFixed(1))} ${unit}`;
}

function describe(cli: CliContext, r: PositionRow, { after }: AfterFees = {}): string {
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
  const feesIn = r.liquidatableByFeesIn;
  lines.push(
    feesIn === null
      ? `at today’s prices, borrow fees do not make it liquidatable within ${formatSeconds(MAX_FEE_HORIZON)}`
      : feesIn === 0
        ? 'the program would liquidate it at today’s prices'
        : `at today’s prices, borrow fees make it liquidatable in ${formatSeconds(feesIn)}`,
  );
  if (after) {
    lines.push(
      after.liquidationPrice === null
        ? `after ${formatSeconds(after.seconds)} of borrow fees, no price liquidates it`
        : `after ${formatSeconds(after.seconds)} of borrow fees, the program liquidates at ${formatPrice(after.liquidationPrice)} (${formatPercent(after.distance ?? 0)} from today’s oracle)`,
    );
  }
  const { closeNow } = r;
  if (closeNow) {
    lines.push(
      'error' in closeNow
        ? `the program refuses to close it now (${closeNow.error})`
        : `closing it now pays ${formatPrice(closeNow.received)} ${closeNow.receivedToken} (${formatUsd(closeNow.receivedUsd)}, ${formatSignedUsd(closeNow.receivedUsd - r.collateralUsd)} against the collateral) after the program’s fees`,
    );
  }
  return lines.join('\n');
}

function formatSignedUsd(value: number): string {
  return value < 0 ? formatUsd(value) : `+${formatUsd(value)}`;
}

function parseAfter(value: string): number {
  let seconds: number;
  try {
    seconds = parseDuration(value);
  } catch {
    throw new InvalidArgumentError(`expected a duration such as "12h" or "7d", got "${value}"`);
  }
  if (seconds <= 0) throw new InvalidArgumentError(`expected a positive duration, got "${value}"`);
  if (seconds > MAX_FEE_HORIZON)
    throw new InvalidArgumentError(
      `at most ${formatSeconds(MAX_FEE_HORIZON)}: the fork accrues borrow interest in one step, and the program overflows on longer gaps`,
    );
  return seconds;
}

function parseTransactions(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 1000)
    throw new InvalidArgumentError(`expected a whole number from 1 to 1000, got "${value}"`);
  return n;
}
