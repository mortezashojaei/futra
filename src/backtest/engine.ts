import type { PublicKey } from '@solana/web3.js';
import type { JupiterPerps, OpenPositionParams, PositionState, Trader } from '../protocols/jupiter-perps/index.js';

/** One price observation. `high`/`low` are optional; when present they are tested for liquidation. */
export interface Bar {
  t: number; // unix seconds
  close: number;
  high?: number;
  low?: number;
}

export interface StrategyContext {
  bar: Bar;
  index: number;
  price: number;
  position: PositionState | null;
  trader: Trader;
  jup: JupiterPerps;
  open(p: Omit<OpenPositionParams, 'market'>): Promise<void>;
  close(): Promise<void>;
}

export type Strategy = (ctx: StrategyContext) => void | Promise<void>;

export interface BacktestOptions {
  jup: JupiterPerps;
  market: string;
  bars: Bar[];
  strategy: Strategy;
  /** Starting synthetic balances. Default `{ USDC: 10_000 }`. */
  initial?: Record<string, number>;
  /** Close any open position after the last bar so the result is fully realised. Default true. */
  closeAtEnd?: boolean;
}

export interface TradeEvent {
  index: number;
  t: number;
  type: 'open' | 'close' | 'liquidated';
  price: number;
  side?: string;
  sizeUsd?: number;
  /** Collateral posted, valued at the oracle price when posted. */
  costUsd?: number;
  /** Proceeds returned to the wallet, valued at the oracle price when received. */
  receivedUsd?: number;
}

export interface BacktestResult {
  market: string;
  bars: number;
  events: TradeEvent[];
  liquidations: number;
  /** Wallet value in USD at the first and last bar's oracle prices (exact token balances). */
  startValueUsd: number;
  endValueUsd: number;
  /** Sum over trades of proceeds received minus collateral posted (a liquidation returns nothing). */
  realisedPnlUsd: number;
  /** Mark-to-market equity per bar. ESTIMATE: wallet + collateral + linear PnL, fees excluded. */
  equityEstimateUsd: number[];
  maxDrawdownEstimate: number;
  notes: string[];
}

/**
 * Replays a price path against a forked JLP pool. Every open, close and liquidation is executed
 * by the original Jupiter Perps program, so fees, borrow interest and liquidation thresholds are
 * the program's own. What is NOT historical: the rest of the pool state (utilisation, other
 * markets, open interest) stays as it was at the fork, only moved by the backtest's own trades.
 */
export async function runBacktest(o: BacktestOptions): Promise<BacktestResult> {
  const { jup, market, bars } = o;
  if (bars.length === 0) throw new Error('no bars');
  const trader = jup.createTrader('backtest', o.initial ?? { USDC: 10_000 });
  const events: TradeEvent[] = [];
  const equity: number[] = [];
  let position: PublicKey | null = null;
  let liquidations = 0;

  // Native SOL counts: closing a SOL long pays out unwrapped lamports, and request/position
  // account rent is paid from (and refunded to) the trader's lamports.
  const walletUsd = () => {
    let v = (Number(jup.fork.getAccount(trader.publicKey)?.lamports ?? 0n) / 1e9) * jup.price('SOL');
    for (const c of jup.custodies.values()) {
      const b = jup.balance(trader, c.symbol);
      if (b) v += b * (c.isStable ? 1 : jup.price(c.symbol));
    }
    return v;
  };
  const current = () => {
    if (!position) return null;
    const s = jup.getPosition(position);
    return s.open ? s : null;
  };

  jup.setPrice(market, bars[0].close);
  const startValueUsd = walletUsd();

  for (const [index, bar] of bars.entries()) {
    if (index > 0) jup.advance(Math.max(1, bar.t - bars[index - 1].t));

    // Adverse intrabar extreme first: a keeper would liquidate there even if the bar recovers.
    const open = current();
    if (open) {
      const adverse = open.side === 'long' ? bar.low : bar.high;
      if (adverse !== undefined) jup.setPrice(market, adverse);
      if (await jup.isLiquidatable(open.address)) {
        const r = await jup.liquidate(open.address);
        if (r.ok) {
          liquidations++;
          events.push({ index, t: bar.t, type: 'liquidated', price: jup.price(market), side: open.side, sizeUsd: open.sizeUsd });
          position = null;
        }
      }
    }
    jup.setPrice(market, bar.close);

    const ctx: StrategyContext = {
      bar,
      index,
      price: bar.close,
      position: current(),
      trader,
      jup,
      open: async (p) => {
        const r = await jup.openPosition(trader, { ...p, market });
        position = r.position;
        const collateralPx = p.side === 'long' ? jup.price(market) : 1;
        events.push({ index, t: bar.t, type: 'open', price: jup.getPosition(r.position).entryPrice, side: p.side, sizeUsd: p.sizeUsd, costUsd: p.collateral * collateralPx });
      },
      close: async () => {
        const s = current();
        if (!s) return;
        const r = await jup.closePosition(trader, s.address);
        const px = jup.custody(r.receivedToken).isStable ? 1 : jup.price(r.receivedToken);
        events.push({ index, t: bar.t, type: 'close', price: bar.close, side: s.side, sizeUsd: s.sizeUsd, receivedUsd: r.received * px });
        position = null;
      },
    };
    await o.strategy(ctx);

    const s = current();
    const unrealised = s ? s.sizeUsd * (bar.close / s.entryPrice - 1) * (s.side === 'long' ? 1 : -1) : 0;
    equity.push(walletUsd() + (s ? s.collateralUsd + unrealised : 0));
  }

  if ((o.closeAtEnd ?? true) && current()) {
    const s = current()!;
    const r = await jup.closePosition(trader, s.address);
    const px = jup.custody(r.receivedToken).isStable ? 1 : jup.price(r.receivedToken);
    events.push({ index: bars.length - 1, t: bars[bars.length - 1].t, type: 'close', price: bars[bars.length - 1].close, side: s.side, sizeUsd: s.sizeUsd, receivedUsd: r.received * px });
  }

  const endValueUsd = walletUsd();
  let peak = -Infinity;
  let maxDd = 0;
  for (const e of equity) {
    peak = Math.max(peak, e);
    maxDd = Math.max(maxDd, (peak - e) / peak);
  }
  return {
    market,
    bars: bars.length,
    events,
    liquidations,
    startValueUsd,
    endValueUsd,
    realisedPnlUsd: events.reduce((a, e) => a + (e.receivedUsd ?? 0) - (e.costUsd ?? 0), 0),
    equityEstimateUsd: equity,
    maxDrawdownEstimate: maxDd,
    notes: [
      'Opens, closes and liquidations were executed by the original Jupiter Perps program.',
      'Oracle prices come from the supplied bars (synthetic input), not from Jupiter\'s historical oracle.',
      'Pool state other than this backtest\'s own trades is frozen at the fork slot.',
      'Liquidation is checked once per bar at the adverse extreme (high/low when provided).',
      'Wallet values for non-stable tokens are marked at the current oracle price.',
    ],
  };
}
