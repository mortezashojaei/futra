import type { PublicKey } from '@solana/web3.js';
import { FutraError } from '../core/errors.js';
import type { JupiterPerps, OpenPositionParams, Position, Trader } from '../protocols/jupiter-perps/index.js';

/** One price observation. When `high`/`low` are given, liquidation is tested at the adverse one. */
export interface Bar {
  /** Unix seconds. */
  t: number;
  close: number;
  high?: number;
  low?: number;
}

export interface StrategyContext {
  bar: Bar;
  index: number;
  /** Oracle price for this bar (its close). */
  price: number;
  /** The strategy's open position, if any. */
  position: Position | null;
  trader: Trader;
  perps: JupiterPerps;
  open(params: Omit<OpenPositionParams, 'market'>): void;
  close(): void;
}

export type Strategy = (context: StrategyContext) => void | Promise<void>;

export interface BacktestOptions {
  perps: JupiterPerps;
  market: string;
  bars: readonly Bar[];
  strategy: Strategy;
  /** Starting balances (synthetic). Default `{ USDC: 10_000 }`. */
  initial?: Readonly<Record<string, number>>;
  /** Close an open position after the last bar so all PnL is realised. Default true. */
  closeAtEnd?: boolean;
}

export interface TradeEvent {
  index: number;
  t: number;
  type: 'open' | 'close' | 'liquidation';
  price: number;
  side: 'long' | 'short';
  sizeUsd: number;
  /** Collateral posted, in USD at the oracle price when posted. */
  costUsd?: number;
  /** Proceeds returned to the wallet, in USD at the oracle price when received. */
  receivedUsd?: number;
}

export interface BacktestResult {
  market: string;
  bars: number;
  events: TradeEvent[];
  trades: number;
  liquidations: number;
  /** Proceeds received minus collateral posted, over all trades. A liquidation returns nothing. */
  realisedPnlUsd: number;
  /** Wallet value at the first and last bar's oracle prices (exact balances, excluding the rent float). */
  startValueUsd: number;
  endValueUsd: number;
  /** The starting balances, untouched, at the last bar's oracle prices: the do-nothing baseline. */
  holdValueUsd: number;
  /** ESTIMATE per bar: wallet + collateral + linear unrealised PnL, fees excluded. */
  equityEstimateUsd: number[];
  /** Largest fall of `equityEstimateUsd` from its peak, as a fraction. Includes the price moves of idle capital. */
  maxDrawdownEstimate: number;
  /**
   * ESTIMATE: largest fall, in USD, of (equity estimate - holding the starting balances) from its
   * peak, starting at 0 before the first bar. Only what the strategy did counts; a strategy that
   * never trades has 0.
   */
  maxDrawdownVsHoldUsd: number;
  /** What is and is not real about this result. */
  notes: string[];
}

/**
 * Replay a price path against a forked pool with a strategy. Every open, close and liquidation is
 * executed by the original Jupiter Perps program, so fees, borrow interest and liquidation
 * thresholds are the program's own. Prices come from `bars` (synthetic inputs); the rest of the
 * pool (utilisation, other markets) stays as it was at the fork, moved only by these trades.
 */
export async function runBacktest(options: BacktestOptions): Promise<BacktestResult> {
  const { perps, market, bars, strategy } = options;
  const first = bars[0];
  if (!first) throw new FutraError('a backtest needs at least one bar');
  const trader = perps.createTrader('backtest', options.initial ?? { USDC: 10_000 });
  const events: TradeEvent[] = [];
  const equity: number[] = [];
  const vsHold: number[] = [];
  let address: PublicKey | null = null;

  // SOL longs pay out unwrapped lamports, and account rent is paid from (and refunded to) the
  // trader's lamports, so lamports count, measured against the rent float the trader starts with.
  const lamports = () => perps.fork.getAccount(trader.publicKey)?.lamports ?? 0n;
  const rentFloat = lamports();
  const valueUsd = (balance: (symbol: string) => number, extraLamports: bigint) => {
    let value = (Number(extraLamports) / 1e9) * perps.price('SOL');
    for (const c of perps.custodies()) value += balance(c.symbol) * (c.isStable ? 1 : perps.price(c.symbol));
    return value;
  };
  const walletUsd = () => valueUsd((symbol) => perps.balance(trader, symbol), lamports() - rentFloat);
  const initialBalances = new Map(perps.custodies().map((c) => [c.symbol, perps.balance(trader, c.symbol)]));
  const holdUsd = () => valueUsd((symbol) => initialBalances.get(symbol) ?? 0, 0n);
  const current = (): Position | null => {
    if (!address) return null;
    const p = perps.position(address);
    return p.open ? p : null;
  };
  const close = (index: number, bar: Bar) => {
    const p = current();
    if (!p) return;
    const r = perps.closePosition(trader, p.address);
    const px = perps.custody(r.receivedToken).isStable ? 1 : perps.price(r.receivedToken);
    events.push({
      index,
      t: bar.t,
      type: 'close',
      price: bar.close,
      side: p.side,
      sizeUsd: p.sizeUsd,
      receivedUsd: r.received * px,
    });
    address = null;
  };

  perps.setPrice(market, first.close);
  const startValueUsd = walletUsd();

  for (const [index, bar] of bars.entries()) {
    const previous = bars[index - 1];
    if (previous) perps.advance(Math.max(1, bar.t - previous.t));

    // Adverse extreme first: a keeper liquidates there even if the bar recovers by its close.
    const open = current();
    if (open) {
      const adverse = open.side === 'long' ? bar.low : bar.high;
      if (adverse !== undefined) perps.setPrice(market, adverse);
      if (perps.isLiquidatable(open.address) && perps.liquidate(open.address).ok) {
        events.push({
          index,
          t: bar.t,
          type: 'liquidation',
          price: perps.price(market),
          side: open.side,
          sizeUsd: open.sizeUsd,
        });
        address = null;
      }
    }
    perps.setPrice(market, bar.close);

    await strategy({
      bar,
      index,
      price: bar.close,
      position: current(),
      trader,
      perps,
      open: (params) => {
        const result = perps.openPosition(trader, { ...params, market });
        address = result.position;
        const collateralPrice = params.side === 'long' ? perps.price(market) : 1;
        events.push({
          index,
          t: bar.t,
          type: 'open',
          price: perps.position(result.position).entryPrice,
          side: params.side,
          sizeUsd: params.sizeUsd,
          costUsd: params.collateral * collateralPrice,
        });
      },
      close: () => close(index, bar),
    });

    const p = current();
    const unrealised = p ? p.sizeUsd * (bar.close / p.entryPrice - 1) * (p.side === 'long' ? 1 : -1) : 0;
    const value = walletUsd() + (p ? p.collateralUsd + unrealised : 0);
    equity.push(value);
    vsHold.push(value - holdUsd());
  }

  const last = bars[bars.length - 1] as Bar;
  if (options.closeAtEnd ?? true) close(bars.length - 1, last);

  return {
    market,
    bars: bars.length,
    events,
    trades: events.filter((e) => e.type === 'open').length,
    liquidations: events.filter((e) => e.type === 'liquidation').length,
    realisedPnlUsd: events.reduce((sum, e) => sum + (e.receivedUsd ?? 0) - (e.costUsd ?? 0), 0),
    startValueUsd,
    endValueUsd: walletUsd(),
    holdValueUsd: holdUsd(),
    equityEstimateUsd: equity,
    maxDrawdownEstimate: maxDrawdown(equity),
    maxDrawdownVsHoldUsd: maxFallUsd([0, ...vsHold]),
    notes: [
      'Opens, closes and liquidations were executed by the original Jupiter Perps program.',
      "Oracle prices come from the supplied bars (synthetic inputs), not from Jupiter's oracle history.",
      "Pool state other than this backtest's own trades is frozen at the fork slot.",
      'Liquidation is checked once per bar, at the adverse extreme when high/low are given.',
      'Wallet values for non-stable tokens are marked at the current oracle price.',
    ],
  };
}

function maxDrawdown(series: readonly number[]): number {
  let peak = Number.NEGATIVE_INFINITY;
  let worst = 0;
  for (const value of series) {
    peak = Math.max(peak, value);
    if (peak > 0) worst = Math.max(worst, (peak - value) / peak);
  }
  return worst;
}

/** Largest fall of `series` from a previous peak, in the series' own units. */
export function maxFallUsd(series: readonly number[]): number {
  let peak = Number.NEGATIVE_INFINITY;
  let worst = 0;
  for (const value of series) {
    peak = Math.max(peak, value);
    worst = Math.max(worst, peak - value);
  }
  return worst;
}
