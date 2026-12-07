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
