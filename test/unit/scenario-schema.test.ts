import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  applyChange,
  parseDuration,
  parsePercent,
  parseScenario,
  ScenarioValidationError,
  scenarioJsonSchema,
} from '../../src/index.js';

const perps = (steps: unknown[]) => ({ name: 't', protocol: 'jupiter-perps', steps });

function issues(input: unknown): string[] {
  try {
    parseScenario(input);
  } catch (error) {
    if (error instanceof ScenarioValidationError) return error.issues;
    throw error;
  }
  return [];
}

describe('scenario schema', () => {
  it('accepts every example scenario', () => {
    for (const file of readdirSync('examples/scenarios')) {
      expect(() => parseScenario(JSON.parse(readFileSync(`examples/scenarios/${file}`, 'utf8'))), file).not.toThrow();
    }
  });

  it('applies defaults', () => {
    const s = parseScenario(perps([{ do: 'liquidate', position: 'p' }]));
    expect(s.steps[0]).toEqual({ do: 'liquidate', position: 'p', expect: 'success' });
  });

  it('explains what is wrong, with the path', () => {
    expect(issues({ name: 't', steps: [] })[0]).toMatch(/^protocol: /);
    expect(
      issues(perps([{ do: 'open', trader: 'a', market: 'SOL', side: 'up', sizeUsd: 1, collateral: 1 }]))[0],
    ).toMatch(/^steps\.0\.side: /);
    expect(issues(perps([{ do: 'price', market: 'SOL' }]))).toContain(
      'steps.0: price needs exactly one of set, change, toLiquidation',
    );
    expect(issues(perps([{ do: 'price', market: 'SOL', set: 1, change: '+1%' }]))).toHaveLength(1);
    expect(issues(perps([{ do: 'advance', by: 'soon' }]))[0]).toMatch(/duration/);
    expect(issues(perps([{ do: 'teleport' }]))[0]).toMatch(/^steps\.0\.do: /);
  });

  it('rejects unknown keys, so typos do not pass silently', () => {
    expect(issues(perps([{ do: 'expect', position: 'p', open: true, opne: false }]))[0]).toMatch(/opne/);
  });

  it('rejects steps of another protocol', () => {
    expect(issues(perps([{ do: 'resolve', outcome: 'YES' }])).length).toBeGreaterThan(0);
  });

  it('publishes a JSON Schema that matches the committed file', () => {
    const schema = scenarioJsonSchema();
    expect(schema.$id).toBe('https://unpkg.com/futra/schema/scenario.schema.json');
    expect(JSON.parse(readFileSync('schema/scenario.schema.json', 'utf8'))).toEqual(schema);
  });
});

describe('durations and price changes', () => {
  it('parses durations', () => {
    expect(parseDuration('90s')).toBe(90);
    expect(parseDuration('15m')).toBe(900);
    expect(parseDuration('1.5h')).toBe(5400);
    expect(parseDuration('2d')).toBe(172_800);
    expect(parseDuration(42)).toBe(42);
    expect(() => parseDuration('2 weeks')).toThrow(RangeError);
  });

  it('applies relative and absolute changes', () => {
    expect(applyChange(100, '+5%')).toBeCloseTo(105);
    expect(applyChange(100, '-12.5%')).toBeCloseTo(87.5);
    expect(applyChange(100, '+3')).toBe(103);
    expect(() => applyChange(100, '5%')).toThrow(RangeError);
  });

  it('reads crowds, paths and mainnet positions', () => {
    const s = parseScenario({
      ...perps([
        {
          do: 'crowd',
          name: 'longs',
          traders: 10,
          market: 'SOL',
          side: 'long',
          sizeUsd: { min: 100, max: 200 },
          leverage: 20,
          enter: { when: '-5%', over: '1h' },
          exit: { takeProfit: '3%', stopLoss: '2%', after: '12h' },
        },
        { do: 'path', market: 'SOL', change: '-10%', over: '6h' },
        { do: 'expectCrowd', crowd: 'longs', metric: 'liquidated', min: 1 },
      ]),
      positions: { recent: 50 },
    });
    expect(s.steps.map((step) => step.do)).toEqual(['crowd', 'path', 'expectCrowd']);
    expect(issues(perps([{ do: 'path', market: 'SOL', over: '1h' }]))).toContain(
      'steps.0: path needs exactly one of to, change',
    );
    expect(issues(perps([{ do: 'path', market: 'SOL', to: 1, change: '+1%', over: '1h' }]))).toContain(
      'steps.0: path needs exactly one of to, change',
    );
    expect(
      issues(
        perps([
          { do: 'crowd', name: 'c', traders: 1, market: 'SOL', side: 'long', sizeUsd: { min: 2, max: 1 }, leverage: 2 },
        ]),
      )[0],
    ).toMatch(/^steps\.0\.sizeUsd/);
    expect(issues({ ...perps([{ do: 'advance', by: 1 }]), positions: [] })[0]).toMatch(/^positions/);
  });

  it('parses percentages', () => {
    expect(parsePercent('5%')).toBe(0.05);
    expect(parsePercent('12.5%')).toBe(0.125);
    expect(() => parsePercent('-5%')).toThrow(RangeError);
    expect(() => parsePercent('5')).toThrow(RangeError);
  });

  it('reads World crowds, paths and maker expectations', () => {
    const world = (steps: unknown[]) => ({
      name: 't',
      protocol: 'world',
      market: 'HcibqECNR5kGAJefwtQjdv2fPdPTq68HSxLqxiXyB4vz',
      steps,
    });
    const s = parseScenario(
      world([
        {
          do: 'crowd',
          name: 'c',
          traders: 3,
          side: 'YES',
          stake: { min: 1, max: 5 },
          enter: { when: '+0.1' },
          exit: { takeProfit: '50%' },
        },
        { do: 'path', to: 0.4, over: '7d' },
        { do: 'expectCrowd', crowd: 'c', metric: 'holding', min: 1 },
        { do: 'expectMaker', metric: 'pnlIfYes', max: 0 },
      ]),
    );
    expect(s.steps.map((step) => step.do)).toEqual(['crowd', 'path', 'expectCrowd', 'expectMaker']);
    expect(issues(world([{ do: 'path', to: 1.2, over: '1d' }]))[0]).toMatch(/^steps\.0\.to/);
    expect(issues(world([{ do: 'crowd', name: 'c', traders: 1, side: 'MAYBE', stake: 1 }]))[0]).toMatch(
      /^steps\.0\.side/,
    );
    // Perps-only steps and fields stay out of World scenarios.
    expect(issues(world([{ do: 'crowd', name: 'c', traders: 1, side: 'YES', stake: 1, leverage: 2 }]))).not.toEqual([]);
  });
});
