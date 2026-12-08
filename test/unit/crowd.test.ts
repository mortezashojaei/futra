import { describe, expect, it } from 'vitest';
import { entryOpen, exitReason, pathTicks, planCrowd } from '../../src/simulation/crowd.js';

const spec = {
  name: 'late longs',
  traders: 4,
  market: 'SOL',
  side: 'long' as const,
  sizeUsd: { min: 1_000, max: 2_000 },
  leverage: 10,
};

describe('crowds', () => {
  it('draws each trader the same way on every run, within the ranges', () => {
    const plan = planCrowd(spec, 1_000);
    expect(planCrowd(spec, 1_000)).toEqual(plan);
    expect(new Set(plan.map((m) => m.sizeUsd)).size).toBe(4);
    for (const m of plan) {
      expect(m.sizeUsd).toBeGreaterThanOrEqual(1_000);
      expect(m.sizeUsd).toBeLessThanOrEqual(2_000);
      expect(m.leverage).toBe(10);
      expect(m.enterAt).toBe(1_000);
    }
    expect(planCrowd({ ...spec, name: 'other' }, 1_000).map((m) => m.sizeUsd)).not.toEqual(plan.map((m) => m.sizeUsd));
  });

  it('spreads entries evenly over a duration', () => {
    expect(planCrowd({ ...spec, enter: { over: 400 } }, 0).map((m) => m.enterAt)).toEqual([0, 100, 200, 300]);
  });

  it('refuses crowds of no one or too many', () => {
    expect(() => planCrowd({ ...spec, traders: 0 }, 0)).toThrow(RangeError);
    expect(() => planCrowd({ ...spec, traders: 1_001 }, 0)).toThrow(RangeError);
  });

  it('enters only once the price condition holds', () => {
    expect(entryOpen(undefined, 50)).toBe(true);
    expect(entryOpen({ below: 95 }, 96)).toBe(false);
    expect(entryOpen({ below: 95 }, 95)).toBe(true);
    expect(entryOpen({ above: 105 }, 104)).toBe(false);
    expect(entryOpen({ above: 105 }, 106)).toBe(true);
  });

  it('exits on a move in the trader’s favour, against them, or after a holding time', () => {
    const exit = { takeProfit: 0.05, stopLoss: 0.03, after: 3_600 };
    const long = { side: 'long' as const, entryPrice: 100, heldSeconds: 0 };
    const short = { ...long, side: 'short' as const };
    expect(exitReason(exit, long, 105)).toBe('takeProfit');
    expect(exitReason(exit, long, 97)).toBe('stopLoss');
    expect(exitReason(exit, long, 101)).toBeNull();
    expect(exitReason(exit, short, 95)).toBe('takeProfit');
    expect(exitReason(exit, short, 103)).toBe('stopLoss');
    expect(exitReason(exit, { ...long, heldSeconds: 3_600 }, 100)).toBe('time');
    expect(exitReason(undefined, long, 1)).toBeNull();
  });

  it('moves a path in a straight line on schedule', () => {
    expect(pathTicks(100, 90, 3_600, 900)).toEqual([
      { offset: 900, price: 97.5 },
      { offset: 1_800, price: 95 },
      { offset: 2_700, price: 92.5 },
      { offset: 3_600, price: 90 },
    ]);
    expect(pathTicks(100, 110, 1_000, 300).map((t) => t.offset)).toEqual([250, 500, 750, 1_000]);
    expect(() => pathTicks(100, 90, 0, 1)).toThrow(RangeError);
    expect(() => pathTicks(100, 90, 86_400, 1)).toThrow(/at most/);
  });
});
