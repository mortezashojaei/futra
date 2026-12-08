import { z } from 'zod';
import { FutraError } from '../core/errors.js';

/**
 * Scenarios are JSON documents: easy to write by hand, generate with an agent, review in a pull
 * request and run in CI. This module is their single source of truth: the TypeScript types and
 * the published JSON Schema (schema/scenario.schema.json) are both derived from it.
 */

const name = z.string().min(1);
const amount = z.number().positive();
const address = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/, 'a base58 address');

/** `90`, `"90s"`, `"15m"`, `"8h"` or `"2d"`. */
export const Duration = z
  .union([
    z.number().nonnegative(),
    z.string().regex(/^\d+(\.\d+)?\s*[smhd]?$/, 'a duration such as "90s", "15m", "8h" or "2d"'),
  ])
  .describe('Seconds, or a string such as "90s", "15m", "8h", "2d"');

/** `"+5%"`, `"-12.5%"` or an absolute delta such as `"+3"`. */
export const PriceChange = z
  .string()
  .regex(/^[+-]\d+(\.\d+)?%?$/, 'a change such as "+5%", "-12.5%" or "+3"')
  .describe('Relative ("+5%") or absolute ("-3") change');

/** `"5%"`: a size of move, without a direction. */
export const Percent = z
  .string()
  .regex(/^\d+(\.\d+)?%$/, 'a percentage such as "5%"')
  .describe('A percentage such as "5%"');

/** A fixed value, or `{ min, max }` for each trader to draw from (seeded by the crowd's name). */
const Range = z.union([
  amount,
  z
    .object({ min: amount, max: amount })
    .strict()
    .refine((r) => r.min <= r.max, { message: 'min must not exceed max' }),
]);

const Bounds = { min: z.number().optional(), max: z.number().optional() };

const common = [
  z
    .object({ do: z.literal('advance'), by: Duration })
    .strict()
    .describe('Move the clock forward (interest and fees accrue inside the programs)'),
  z
    .object({ do: z.literal('snapshot'), name })
    .strict()
    .describe('Remember the current state under a name'),
  z
    .object({ do: z.literal('restore'), name })
    .strict()
    .describe('Return to a state saved with snapshot'),
] as const;

export const PerpsStep = z.discriminatedUnion('do', [
  ...common,
  z
    .object({
      do: z.literal('open'),
      trader: name,
      market: name,
      side: z.enum(['long', 'short']),
      sizeUsd: amount,
      collateral: amount.describe('In tokens: the market asset for longs, a stablecoin for shorts'),
      collateralToken: name.optional().describe('Stablecoin for short collateral (default USDC)'),
      slippage: z.number().positive().max(1).optional(),
      as: name.optional().describe('Name to refer to the position later (default "<trader>:<market>:<side>")'),
    })
    .strict()
    .describe('Open or increase a position through request + keeper fill'),
  z
    .object({ do: z.literal('close'), position: name, sizeUsd: amount.optional().describe('Partial close') })
    .strict()
    .describe('Close or reduce a position'),
  z
    .object({
      do: z.literal('price'),
      market: name,
      set: amount.optional(),
      change: PriceChange.optional(),
      toLiquidation: name.optional().describe("Move to this position's liquidation price"),
      beyond: PriceChange.optional().describe('With toLiquidation: offset from the threshold (default 0.01% past it)'),
    })
    .strict()
    .refine((s) => [s.set, s.change, s.toLiquidation].filter((v) => v !== undefined).length === 1, {
      message: 'price needs exactly one of set, change, toLiquidation',
    })
    .refine((s) => s.beyond === undefined || s.toLiquidation !== undefined, {
      message: 'beyond is only valid with toLiquidation',
    })
    .describe('Publish an oracle price'),
  z
    .object({ do: z.literal('liquidate'), position: name, expect: z.enum(['success', 'refused']).default('success') })
    .strict()
    .describe('Ask the program to liquidate, as the keeper'),
  z
    .object({ do: z.literal('liquidationPrice'), position: name, as: name.optional() })
    .strict()
    .describe("Record the program's liquidation price for a position"),
  z
    .object({ do: z.literal('expect'), position: name, open: z.boolean() })
    .strict()
    .describe('Assert a position is open or closed'),
  z
    .object({ do: z.literal('expectBalance'), trader: name, token: name, ...Bounds })
    .strict()
    .describe("Assert a trader's token balance"),
  z
    .object({
      do: z.literal('crowd'),
      name,
      traders: z.number().int().min(1).max(1_000),
      market: name,
      side: z.enum(['long', 'short']),
      sizeUsd: Range.describe('Position size per trader, in USD: a number or { min, max }'),
      leverage: Range.describe('Size over collateral: a number or { min, max }; the program enforces its maximum'),
      collateralToken: name.optional().describe('Stablecoin for short collateral (default USDC)'),
      enter: z
        .object({
          when: PriceChange.optional().describe(
            'Enter once the price has moved this far from now: "-5%" waits for a 5% fall, "+3%" for a 3% rise',
          ),
          over: Duration.optional().describe('Spread entries evenly over this long'),
        })
        .strict()
        .optional()
        .describe('Default: everyone enters now'),
      exit: z
        .object({
          takeProfit: Percent.optional().describe("Close once the price has moved this far in the trader's favour"),
          stopLoss: Percent.optional().describe('Close once the price has moved this far against the trader'),
          after: Duration.optional().describe('Close after holding this long'),
        })
        .strict()
        .optional()
        .describe('Default: hold until liquidated or the scenario ends'),
    })
    .strict()
    .describe('Add traders who follow one rule. They act on the ticks of path steps; the program executes every trade'),
  z
    .object({
      do: z.literal('path'),
      market: name,
      to: amount.optional().describe('Oracle price at the end'),
      change: PriceChange.optional().describe('Or the move from the current price, e.g. "-15%"'),
      over: Duration,
      every: Duration.optional().describe('Time between ticks (default: 24 ticks over the path)'),
      as: name.optional().describe('Name to record the path report under (default "path:1", "path:2", ...)'),
    })
    .strict()
    .refine((s) => (s.to === undefined) !== (s.change === undefined), {
      message: 'path needs exactly one of to, change',
    })
    .describe(
      'Move the price in a straight line, tick by tick. At each tick the keeper liquidates what the program accepts, then crowds exit and enter',
    ),
  z
    .object({
      do: z.literal('expectCrowd'),
      crowd: name,
      metric: z.enum(['entered', 'open', 'liquidated', 'closed', 'refused', 'pnlUsd']),
      ...Bounds,
    })
    .strict()
    .describe(
      'Assert a number about a crowd: how many entered, are open, were liquidated, closed or refused, or its PnL',
    ),
]);

export const WorldStep = z.discriminatedUnion('do', [
  ...common,
  z
    .object({ do: z.literal('holder'), name, side: z.enum(['YES', 'NO']), amount })
    .strict()
    .describe('Create a local holder with a synthetic, fully collateralised position'),
  z
    .object({
      do: z.literal('resolve'),
      outcome: z.union([z.enum(['YES', 'NO']), z.number().int().min(0).max(10_000)]),
      signer: address.optional().describe('Resolve as this signer instead of the operator'),
      expect: z.enum(['success', 'refused']).default('success'),
    })
    .strict()
    .describe('Resolve the market (as the operator unless signer is given)'),
  z
    .object({ do: z.literal('redeem'), holder: name.describe('A holder name or wallet address') })
    .strict()
    .describe("Push a holder's payout as the operator"),
  z
    .object({ do: z.literal('settle'), outcome: z.enum(['YES', 'NO']), as: name.optional() })
    .strict()
    .describe('Resolve and push every payout; records the settlement report'),
  z
    .object({ do: z.literal('expectCash'), holder: name, ...Bounds })
    .strict()
    .describe("Assert a holder's CASH balance"),
  z
    .object({ do: z.literal('expectSolvent'), outcome: z.enum(['YES', 'NO']), solvent: z.boolean().default(true) })
    .strict()
    .describe('Assert whether the vault covers every winning token for an outcome (changes nothing)'),
  z
    .object({
      do: z.literal('crowd'),
      name,
      traders: z.number().int().min(1).max(1_000),
      side: z.enum(['YES', 'NO']),
      stake: Range.describe('CASH each trader spends buying from the market maker: a number or { min, max }'),
      enter: z
        .object({
          when: PriceChange.optional().describe(
            'Buy once the price of their side has moved this far from now: "-20%" waits for a 20% fall, "+0.1" for a rise of 0.10',
          ),
          over: Duration.optional().describe('Spread entries evenly over this long'),
        })
        .strict()
        .optional()
        .describe('Default: everyone buys now'),
      exit: z
        .object({
          takeProfit: Percent.optional().describe(
            'Sell once the price of their side has risen this far from what they paid',
          ),
          stopLoss: Percent.optional().describe('Sell once it has fallen this far'),
          after: Duration.optional().describe('Sell after holding this long'),
        })
        .strict()
        .optional()
        .describe('Default: hold to resolution'),
    })
    .strict()
    .describe(
      "Add traders who buy one side from World's market maker. They act on the ticks of path steps; the maker's program fills or refuses every trade",
    ),
  z
    .object({
      do: z.literal('path'),
      to: z.number().gt(0).lt(1).optional().describe("The maker's fair price of YES at the end, between 0 and 1"),
      change: PriceChange.optional().describe('Or the move from the current fair price: "+0.2" or "+50%"'),
      over: Duration,
      every: Duration.optional().describe('Time between ticks (default: 24 ticks over the path)'),
      as: name.optional().describe('Name to record the path report under (default "path:1", "path:2", ...)'),
    })
    .strict()
    .refine((s) => (s.to === undefined) !== (s.change === undefined), {
      message: 'path needs exactly one of to, change',
    })
    .describe(
      "Move the maker's fair price of YES in a straight line, tick by tick; at each tick crowds sell, then buy",
    ),
  z
    .object({
      do: z.literal('expectCrowd'),
      crowd: name,
      metric: z.enum(['entered', 'holding', 'sold', 'refused', 'pnlUsd']),
      ...Bounds,
    })
    .strict()
    .describe('Assert a number about a crowd: how many entered, hold, sold or were refused, or its PnL'),
  z
    .object({ do: z.literal('expectMaker'), metric: z.enum(['pnlIfYes', 'pnlIfNo', 'cashChange']), ...Bounds })
    .strict()
    .describe("Assert the market maker's result in this market: its PnL if YES or NO wins, or its CASH change"),
]);

const header = {
  $schema: z.string().optional(),
  name,
  description: z.string().optional(),
};

export const PerpsScenario = z
  .object({
    ...header,
    protocol: z.literal('jupiter-perps'),
    traders: z.record(name, z.record(name, z.number().nonnegative())).optional().describe('Starting balances'),
    positions: z
      .union([
        z.array(address).min(1).describe('Position accounts'),
        z
          .object({ recent: z.number().int().min(1).max(1_000) })
          .strict()
          .describe('Positions touched by this many recent pool transactions'),
      ])
      .optional()
      .describe(
        'Real mainnet positions to copy in; the keeper liquidates them when the program accepts during path steps',
      ),
    steps: z.array(PerpsStep).min(1),
  })
  .strict();

export const WorldScenario = z
  .object({
    ...header,
    protocol: z.literal('world'),
    market: address,
    holders: z
      .enum(['fork', 'mainnet'])
      .default('fork')
      .describe('"mainnet" fetches every holder first (needs getProgramAccounts); "fork" uses those in the fork'),
    steps: z.array(WorldStep).min(1),
  })
  .strict();

export const Scenario = z.discriminatedUnion('protocol', [PerpsScenario, WorldScenario]);

export type PerpsStep = z.infer<typeof PerpsStep>;
export type WorldStep = z.infer<typeof WorldStep>;
export type PerpsScenario = z.infer<typeof PerpsScenario>;
export type WorldScenario = z.infer<typeof WorldScenario>;
/** A validated scenario (defaults applied). */
export type Scenario = z.infer<typeof Scenario>;
/** A scenario as written (defaults optional). */
export type ScenarioInput = z.input<typeof Scenario>;

export class ScenarioValidationError extends FutraError {
  override name = 'ScenarioValidationError';
  constructor(readonly issues: string[]) {
    super(`invalid scenario:\n${issues.map((i) => `  - ${i}`).join('\n')}`);
  }
}

/** Validate untrusted input (parsed JSON) into a `Scenario`, with readable errors. */
export function parseScenario(input: unknown): Scenario {
  const result = Scenario.safeParse(input);
  if (result.success) return result.data;
  throw new ScenarioValidationError(
    result.error.issues.map((issue) => `${issue.path.length ? `${issue.path.join('.')}: ` : ''}${issue.message}`),
  );
}

/** JSON Schema for editors and agents (published as schema/scenario.schema.json). */
export function scenarioJsonSchema(): Record<string, unknown> {
  return {
    ...z.toJSONSchema(Scenario, { io: 'input', unrepresentable: 'any' }),
    $id: 'https://unpkg.com/futra/schema/scenario.schema.json',
    title: 'Futra scenario',
  };
}

/** Parse "90s", "15m", "8h", "2d" or a number of seconds. */
export function parseDuration(value: string | number): number {
  if (typeof value === 'number') return value;
  const m = /^(\d+(?:\.\d+)?)\s*([smhd])?$/.exec(value.trim());
  if (!m) throw new RangeError(`not a duration: "${value}"`);
  const unit = { s: 1, m: 60, h: 3_600, d: 86_400 }[(m[2] ?? 's') as 's' | 'm' | 'h' | 'd'];
  return Number(m[1]) * unit;
}

/** Apply "+5%", "-12.5%" or an absolute delta such as "+3" to a price. */
export function applyChange(price: number, change: string): number {
  const m = /^([+-])(\d+(?:\.\d+)?)(%?)$/.exec(change.trim());
  if (!m) throw new RangeError(`not a price change: "${change}" (expected e.g. "+5%" or "-3")`);
  const value = Number(m[2]) * (m[1] === '-' ? -1 : 1);
  return m[3] ? price * (1 + value / 100) : price + value;
}

/** Parse "5%" into 0.05. */
export function parsePercent(value: string): number {
  const m = /^(\d+(?:\.\d+)?)%$/.exec(value.trim());
  if (!m) throw new RangeError(`not a percentage: "${value}" (expected e.g. "5%")`);
  return Number(m[1]) / 100;
}
