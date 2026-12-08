import { seededRandom, seedFrom } from '../core/random.js';
import type { Side } from '../protocols/jupiter-perps/index.js';

/**
 * A crowd is many traders following one simple rule: when they enter, which side, how big, and
 * when they leave. Behaviour is the assumption; everything a crowd's trades cause is executed by
 * the protocol's program. This module holds the rules, as pure functions.
 */

/** A fixed value, or a range each trader draws from uniformly (seeded, so runs repeat exactly). */
export type Range = number | { min: number; max: number };

export interface CrowdEntry {
  /** Enter only once the oracle price is at or below this. */
  below?: number;
  /** Enter only once the oracle price is at or above this. */
  above?: number;
  /** Spread entries evenly over this many seconds instead of entering together. */
  over?: number;
}

export interface CrowdExit {
  /** Close once the price has moved this fraction in the trader's favour (0.05 = 5%). */
  takeProfit?: number;
  /** Close once the price has moved this fraction against the trader. */
  stopLoss?: number;
  /** Close after holding this many seconds. */
  after?: number;
}

/** What every crowd has, whatever it trades: how many, how big, when they come and go. */
export interface CrowdRules {
  name: string;
  /** How many traders, 1 to 1,000. */
  traders: number;
  /** Size per trader, in USD (perps notional, or a prediction-market stake in CASH). */
  sizeUsd: Range;
  /** Size over collateral, for leveraged markets (default 1). */
  leverage?: Range;
  enter?: CrowdEntry;
  exit?: CrowdExit;
}

/** A crowd on a Jupiter Perps market. */
export interface CrowdSpec extends CrowdRules {
  market: string;
  side: Side;
  /** Size over collateral; the program enforces its own maximum. */
  leverage: Range;
  /** Stablecoin for short collateral (default USDC). Longs post the market's token. */
  collateralToken?: string;
}

export interface MemberPlan {
  index: number;
  sizeUsd: number;
  leverage: number;
  /** Earliest entry, unix seconds. */
  enterAt: number;
}

export const MAX_CROWD = 1_000;

/** Each trader's size, leverage and entry time. Seeded by the crowd's name. */
export function planCrowd(spec: CrowdRules, now: number): MemberPlan[] {
  if (!Number.isInteger(spec.traders) || spec.traders < 1 || spec.traders > MAX_CROWD) {
    throw new RangeError(`a crowd has 1 to ${MAX_CROWD} traders, got ${spec.traders}`);
  }
  const random = seededRandom(seedFrom(spec.name));
  const draw = (range: Range, places: number) => {
    const value = typeof range === 'number' ? range : range.min + (range.max - range.min) * random();
    return Number(value.toFixed(places));
  };
  const over = spec.enter?.over ?? 0;
  return Array.from({ length: spec.traders }, (_, index) => ({
    index,
    sizeUsd: draw(spec.sizeUsd, 2),
    leverage: draw(spec.leverage ?? 1, 2),
    enterAt: now + Math.round((over * index) / spec.traders),
  }));
}

/** Whether the price condition for entering holds. */
export function entryOpen(entry: CrowdEntry | undefined, price: number): boolean {
  if (entry?.below !== undefined && price > entry.below) return false;
  if (entry?.above !== undefined && price < entry.above) return false;
  return true;
}

export type ExitReason = 'takeProfit' | 'stopLoss' | 'time';

/** Why a trader holding a position would close it now, or null to keep holding. */
export function exitReason(
  exit: CrowdExit | undefined,
  position: { side: Side; entryPrice: number; heldSeconds: number },
  price: number,
): ExitReason | null {
  if (!exit) return null;
  const favourable = (price / position.entryPrice - 1) * (position.side === 'long' ? 1 : -1);
  if (exit.takeProfit !== undefined && favourable >= exit.takeProfit) return 'takeProfit';
  if (exit.stopLoss !== undefined && favourable <= -exit.stopLoss) return 'stopLoss';
  if (exit.after !== undefined && position.heldSeconds >= exit.after) return 'time';
  return null;
}

/** The ticks of a straight-line price move: each tick's offset from the start and its price. */
export function pathTicks(
  from: number,
  to: number,
  seconds: number,
  every: number,
): { offset: number; price: number }[] {
  if (!(seconds > 0)) throw new RangeError(`a path lasts more than 0 seconds, got ${seconds}`);
  if (!(every > 0)) throw new RangeError(`ticks are more than 0 seconds apart, got ${every}`);
  const count = Math.ceil(seconds / every);
  if (count > MAX_TICKS) throw new RangeError(`a path has at most ${MAX_TICKS} ticks; tick less often`);
  return Array.from({ length: count }, (_, i) => ({
    offset: Math.round((seconds * (i + 1)) / count),
    price: from + ((to - from) * (i + 1)) / count,
  }));
}

export const MAX_TICKS = 2_000;
