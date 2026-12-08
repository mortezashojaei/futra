import { describe, expect, it } from 'vitest';
import { type PositionRow, positionTable } from '../../src/cli/commands/perps.js';

const row = (address: string, open: boolean, closeNow: PositionRow['closeNow']): PositionRow => ({
  address,
  owner: 'owner',
  market: 'SOL',
  side: 'long',
  open,
  sizeUsd: 1_000,
  collateralUsd: 100,
  entryPrice: 60,
  oraclePrice: 61,
  liquidationPrice: open ? 55 : null,
  distance: open ? 55 / 61 - 1 : null,
  liquidatableByFeesIn: null,
  closeNow,
});

const pnl = (table: string, address: string) =>
  table
    .split('\n')
    .find((line) => line.endsWith(address))
    ?.trim()
    .split(/\s+/)
    .at(-2);

describe('positionTable', () => {
  const table = positionTable([
    row('gain', true, { received: 2, receivedToken: 'SOL', receivedUsd: 122 }),
    row('loss', true, { received: 80, receivedToken: 'USDC', receivedUsd: 80 }),
    row('refused', true, { error: 'MaxPriceSlippage' }),
    row('closed', false, null),
  ]);

  it('shows what closing now pays less the collateral', () => {
    expect(table.split('\n')[0]).toContain('PNL IF CLOSED');
    expect(pnl(table, 'gain')).toBe('+$22.00');
    expect(pnl(table, 'loss')).toBe('-$20.00');
  });

  it('marks refused closes and closed positions', () => {
    expect(pnl(table, 'refused')).toBe('refused');
    expect(pnl(table, 'closed')).toBe('—');
  });
});
