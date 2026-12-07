import { readFile } from 'node:fs/promises';
import { FutraError } from '../core/errors.js';
import type { Bar } from './engine.js';

/**
 * Bars from a CSV file with a header row. Needs a time column (`t`, `time` or `timestamp`: unix
 * seconds or an ISO date) and a price column (`close` or `price`); `high` and `low` are optional.
 */
export async function barsFromCsv(path: string): Promise<Bar[]> {
  const lines = (await readFile(path, 'utf8')).split(/\r?\n/).filter((l) => l.trim() && !l.startsWith('#'));
  const header = (lines[0] ?? '').split(',').map((h) => h.trim().toLowerCase());
  const column = (...names: string[]) => header.findIndex((h) => names.includes(h));
  const time = column('t', 'time', 'timestamp');
  const close = column('close', 'price');
  const high = column('high');
  const low = column('low');
  if (time < 0 || close < 0)
    throw new FutraError(`${path}: needs a time column (t/time/timestamp) and close (or price)`);
  return lines.slice(1).map((line, i) => {
    const fields = line.split(',').map((f) => f.trim());
    const rawTime = fields[time] ?? '';
    const t = /^\d+$/.test(rawTime) ? Number(rawTime) : Math.floor(Date.parse(rawTime) / 1000);
    const number = (index: number) => (index >= 0 && fields[index] ? Number(fields[index]) : undefined);
    const bar: Bar = { t, close: number(close) ?? Number.NaN, high: number(high), low: number(low) };
    if (!Number.isFinite(bar.t) || !(bar.close > 0)) throw new FutraError(`${path}:${i + 2}: invalid row "${line}"`);
    return bar;
  });
}

/**
 * Candles from Binance's public API, as a PROXY for the oracle path. Jupiter Perps reads Pyth
 * Lazer prices through Doves, and that history has no public API (December 2026).
 */
export async function barsFromBinance(
  symbol: string,
  interval: string,
  { limit = 500, endTimeMs }: { limit?: number; endTimeMs?: number } = {},
): Promise<Bar[]> {
  const url = new URL('https://api.binance.com/api/v3/klines');
  url.searchParams.set('symbol', symbol);
  url.searchParams.set('interval', interval);
  url.searchParams.set('limit', String(Math.min(limit, 1000)));
  if (endTimeMs) url.searchParams.set('endTime', String(endTimeMs));
  const response = await fetch(url);
  if (!response.ok) throw new FutraError(`Binance klines ${response.status}: ${await response.text()}`);
  const rows = (await response.json()) as [number, string, string, string, string][];
  return rows.map(([openTime, , high, low, close]) => ({
    t: Math.floor(openTime / 1000),
    high: Number(high),
    low: Number(low),
    close: Number(close),
  }));
}

export interface SyntheticPathOptions {
  start: number;
  bars: number;
  /** Seconds between bars. Default 3600. */
  stepSeconds?: number;
  /** Per-bar log-return standard deviation. Default 0.01. */
  volatility?: number;
  /** Per-bar log-return mean. Default 0. */
  drift?: number;
  seed?: number;
}

/** A seeded geometric random walk: the same options always give the same path. For stress tests, not history. */
export function syntheticPath({
  start,
  bars,
  stepSeconds = 3_600,
  volatility = 0.01,
  drift = 0,
  seed = 1,
}: SyntheticPathOptions): Bar[] {
  let state = seed >>> 0 || 1;
  const uniform = () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
  const gaussian = () => Math.sqrt(-2 * Math.log(uniform() || 1e-12)) * Math.cos(2 * Math.PI * uniform());
  const path: Bar[] = [];
  let price = start;
  for (let i = 0; i < bars; i++) {
    const next = price * Math.exp(drift + volatility * gaussian());
    path.push({
      t: i * stepSeconds,
      close: next,
      high: Math.max(price, next) * (1 + volatility / 4),
      low: Math.min(price, next) * (1 - volatility / 4),
    });
    price = next;
  }
  return path;
}
