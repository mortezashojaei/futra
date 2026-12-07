// Long when the price crosses above its 24-bar simple moving average, short when it crosses below.
// Every open and close is executed by the original Jupiter Perps program inside the fork.
//
//   futra backtest examples/strategies/sma-crossover.mjs --market SOL --bars 336 --volatility 0.02

/** @typedef {import('futra').StrategyContext} StrategyContext */

const WINDOW = 24;
const closes = [];

/** @param {StrategyContext} ctx */
export default function smaCrossover(ctx) {
  closes.push(ctx.price);
  if (closes.length < WINDOW) return;
  const sma = closes.slice(-WINDOW).reduce((sum, price) => sum + price, 0) / WINDOW;
  const side = ctx.price > sma ? 'long' : 'short';
  if (ctx.position?.side === side) return;
  if (ctx.position) ctx.close();
  // Longs post the market asset as collateral, shorts post USDC: $250 of margin, 4x leverage.
  const collateral = side === 'long' ? 250 / ctx.price : 250;
  ctx.open({ side, sizeUsd: 1000, collateral });
}
