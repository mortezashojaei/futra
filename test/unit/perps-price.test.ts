import { InvalidArgumentError } from 'commander';
import { describe, expect, it } from 'vitest';
import { collectPrice } from '../../src/cli/commands/perps.js';

describe('collectPrice', () => {
  it('parses absolute prices and percentage moves', () => {
    expect(collectPrice('SOL=55')).toEqual([{ symbol: 'SOL', value: 55, relative: false }]);
    expect(collectPrice('btc=+2.5%')).toEqual([{ symbol: 'BTC', value: 0.025, relative: true }]);
    expect(collectPrice('SOL=-5%')).toEqual([{ symbol: 'SOL', value: -0.05, relative: true }]);
  });

  it('keeps the last value given for a token', () => {
    const specs = collectPrice('SOL=50', collectPrice('ETH=1000', collectPrice('SOL=-5%')));
    expect(specs).toEqual([
      { symbol: 'ETH', value: 1000, relative: false },
      { symbol: 'SOL', value: 50, relative: false },
    ]);
  });

  it('rejects prices the oracle cannot hold and malformed input', () => {
    for (const bad of ['SOL=0', 'SOL=-100%', 'SOL=-1', 'SOL', '=5', 'SOL=5x', 'SOL=1e3']) {
      expect(() => collectPrice(bad), bad).toThrow(InvalidArgumentError);
    }
  });
});
