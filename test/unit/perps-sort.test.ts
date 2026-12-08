import { describe, expect, it } from 'vitest';
import { nearLiquidation, sortRows } from '../../src/cli/commands/perps.js';

const row = (name: string, sizeUsd: number, distance: number | null, liquidatableByFeesIn: number | null) => ({
  name,
  sizeUsd,
  distance,
  liquidatableByFeesIn,
});

const rows = [
  row('big-far', 60_000, -0.2, null),
  row('short-near', 20_000, 0.011, 86_400 * 20),
  row('long-nearest', 5_000, -0.002, 86_400 * 4.7),
  row('closed', 30_000, null, null),
  row('due-now', 100, -0.05, 0),
];
const names = (key: Parameters<typeof sortRows>[1]) => sortRows(rows, key).map((r) => r.name);

describe('sortRows', () => {
  it('orders by size, largest first', () => {
    expect(names('size')).toEqual(['big-far', 'closed', 'short-near', 'long-nearest', 'due-now']);
  });

  it('orders by absolute distance to liquidation, either side, with no-price rows last', () => {
    expect(names('distance')).toEqual(['long-nearest', 'short-near', 'due-now', 'big-far', 'closed']);
  });

  it('orders by time until fees liquidate, unknown last by size', () => {
    expect(names('fees')).toEqual(['due-now', 'long-nearest', 'short-near', 'big-far', 'closed']);
  });

  it('does not modify its input', () => {
    sortRows(rows, 'distance');
    expect(rows[0]?.name).toBe('big-far');
  });
});

describe('nearLiquidation', () => {
  const at = (distance: number | null, liquidatableByFeesIn: number | null, open = true) => ({
    open,
    distance,
    liquidatableByFeesIn,
  });

  it('flags open positions within the threshold on either side', () => {
    expect(nearLiquidation(at(-0.02, null), 0.03)).toBe(true);
    expect(nearLiquidation(at(0.03, null), 0.03)).toBe(true);
    expect(nearLiquidation(at(-0.031, 86_400), 0.03)).toBe(false);
  });

  it('flags a position the program would liquidate now, and never a closed one', () => {
    expect(nearLiquidation(at(null, 0), 0.01)).toBe(true);
    expect(nearLiquidation(at(-0.5, 0), 0.01)).toBe(true);
    expect(nearLiquidation(at(0.001, 0, false), 0.01)).toBe(false);
    expect(nearLiquidation(at(null, null), 1)).toBe(false);
  });
});
