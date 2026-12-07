// Example strategy: go long when price crosses above its 24-bar SMA, short when it crosses below.
// Every open/close is executed by the original Jupiter Perps program inside the fork.
const window = 24;
const closes = [];

export default async function strategy(ctx) {
  closes.push(ctx.price);
  if (closes.length < window) return;
  const sma = closes.slice(-window).reduce((a, b) => a + b, 0) / window;
  const want = ctx.price > sma ? 'long' : 'short';
  if (ctx.position && ctx.position.side === want) return;
  if (ctx.position) await ctx.close();
  if (want === 'long') {
    // longs post the market asset as collateral; buy-side funding comes from the synthetic SOL balance
    await ctx.open({ side: 'long', sizeUsd: 1000, collateral: 250 / ctx.price });
  } else {
    await ctx.open({ side: 'short', sizeUsd: 1000, collateral: 250 });
  }
}
