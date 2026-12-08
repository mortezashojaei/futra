import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { type Command, InvalidArgumentError } from 'commander';
import { barsFromBinance, barsFromCsv, syntheticPath } from '../../backtest/data.js';
import { type Bar, runBacktest, type Strategy } from '../../backtest/engine.js';
import { FutraError } from '../../core/errors.js';
import { JupiterPerps } from '../../protocols/jupiter-perps/index.js';
import type { CliContext } from '../context.js';
import { formatPercent, formatPrice, formatUsd } from '../output.js';

interface BacktestFlags {
  market: string;
  csv?: string;
  binance?: string;
  volatility: number;
  bars: number;
  seed: number;
  capital: number;
}

export function registerBacktest(program: Command, cli: CliContext): void {
  program
    .command('backtest')
    .description('replay a price path through the original Jupiter Perps program with your strategy')
    .argument('<strategy>', 'ES module whose default export is the strategy function')
    .option('-m, --market <symbol>', 'market to trade', 'SOL')
    .option('--csv <file>', 'bars from a CSV file (t, close[, high, low])')
    .option('--binance <interval>', 'bars from Binance klines, a CEX proxy for the oracle (e.g. 1h)')
    .option(
      '--volatility <fraction>',
      'per-bar volatility of the seeded synthetic path (default source)',
      parseNumber,
      0.01,
    )
    .option('--bars <count>', 'number of bars (synthetic and Binance)', parseNumber, 168)
    .option('--seed <n>', 'seed of the synthetic path', parseNumber, 1)
    .option('--capital <usd>', 'starting capital, split evenly between USDC and the market asset', parseNumber, 20_000)
    .action(async (strategyPath: string, flags: BacktestFlags) => {
      const strategy = await loadStrategy(strategyPath);
      const perps = await JupiterPerps.load(await cli.fork());
      const bars = await loadBars(flags, perps.price(flags.market));
      const firstPrice = bars[0]?.close ?? perps.price(flags.market);
      const result = await runBacktest({
        perps,
        market: flags.market,
        bars,
        strategy,
        initial: { USDC: flags.capital / 2, [flags.market]: flags.capital / 2 / firstPrice },
      });
      cli.output(result, () => {
        cli.print(
          `${result.market} · ${result.bars} bars · ${result.trades} trades · ${result.liquidations} liquidations\n`,
        );
        for (const e of result.events) {
          const value =
            e.receivedUsd !== undefined
              ? ` → ${formatUsd(e.receivedUsd)}`
              : e.costUsd !== undefined
                ? ` (${formatUsd(e.costUsd)} collateral)`
                : '';
          cli.print(
            `  #${String(e.index).padEnd(4)} ${e.type.padEnd(11)} ${e.side.padEnd(5)} ${formatUsd(e.sizeUsd).padStart(11)} @ ${formatPrice(e.price)}${value}`,
          );
        }
        const pnl = result.realisedPnlUsd;
        cli.print(
          `\nrealised PnL ${cli.style(pnl >= 0 ? 'green' : 'red', formatUsd(pnl))} · max drawdown (estimate) ${formatPercent(-result.maxDrawdownEstimate)}`,
        );
        const vsHold = result.endValueUsd - result.holdValueUsd;
        cli.print(
          `wallet ${formatUsd(result.startValueUsd)} → ${formatUsd(result.endValueUsd)}; holding the starting balances: ${formatUsd(result.holdValueUsd)}`,
        );
        cli.print(
          `strategy vs holding ${cli.style(vsHold >= 0 ? 'green' : 'red', `${vsHold >= 0 ? '+' : ''}${formatUsd(vsHold)}`)}`,
        );
        for (const note of result.notes) cli.print(cli.style('dim', `note: ${note}`));
      });
    });
}

async function loadStrategy(path: string): Promise<Strategy> {
  const module = (await import(pathToFileURL(resolve(path)).href)) as { default?: unknown };
  if (typeof module.default !== 'function') throw new FutraError(`${path} must export a strategy function as default`);
  return module.default as Strategy;
}

async function loadBars(flags: BacktestFlags, start: number): Promise<Bar[]> {
  if (flags.csv) return barsFromCsv(flags.csv);
  if (flags.binance) return barsFromBinance(`${flags.market}USDT`, flags.binance, { limit: flags.bars });
  return syntheticPath({ start, bars: flags.bars, volatility: flags.volatility, seed: flags.seed });
}

function parseNumber(value: string): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw new InvalidArgumentError(`expected a non-negative number, got "${value}"`);
  return n;
}
