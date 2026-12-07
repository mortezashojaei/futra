import { readFile } from 'node:fs/promises';
import type { Bar } from './engine.js';

/**
 * Read bars from CSV with a header containing `t` (unix seconds or ISO date) and `close`,
 * optionally `high` and `low`. `price` is accepted as an alias for `close`.
 */
export async function barsFromCsv(path: string): Promise<Bar[]> {
  const lines = (await readFile(path, 'utf8')).split(/\r?\n/).filter((l) => l.trim() && !l.startsWith('#'));
  const header = lines[0].split(',').map((h) => h.trim().toLowerCase());
  const col = (n: string) => header.indexOf(n);
  const ti = col('t') >= 0 ? col('t') : col('time') >= 0 ? col('time') : col('timestamp');
  const ci = col('close') >= 0 ? col('close') : col('price');
  if (ti < 0 || ci < 0) throw new Error(`${path}: CSV needs columns t (or time/timestamp) and close (or price)`);
  const hi = col('high');
  const lo = col('low');
  return lines.slice(1).map((l) => {
    const f = l.split(',');
    const raw = f[ti].trim();
    const t = /^\d+$/.test(raw) ? Number(raw) : Math.floor(Date.parse(raw) / 1000);
    return { t, close: Number(f[ci]), high: hi >= 0 ? Number(f[hi]) : undefined, low: lo >= 0 ? Number(f[lo]) : undefined };
  });
}

/**
 * Historical candles from Binance's public API. This is a CEX price, used as a PROXY for the
 * oracle path: Jupiter Perps itself reads Pyth Lazer via Doves, whose history is not served by
 * a public API (Pyth Benchmarks returned 404 and Hermes requires a key as of December 2026).
 */
export async function barsFromBinance(symbol: string, interval: string, limit = 500, endTimeMs?: number): Promise<Bar[]> {
  const url = new URL('https://api.binance.com/api/v3/klines');
  url.searchParams.set('symbol', symbol);
  url.searchParams.set('interval', interval);
  url.searchParams.set('limit', String(Math.min(limit, 1000)));
  if (endTimeMs) url.searchParams.set('endTime', String(endTimeMs));
  const res = await fetch(url);
  if (!res.ok) throw new Error(`binance klines ${res.status}: ${await res.text()}`);
  const rows = (await res.json()) as [number, string, string, string, string][];
  return rows.map((r) => ({ t: Math.floor(r[0] / 1000), high: Number(r[2]), low: Number(r[3]), close: Number(r[4]) }));
}

/** A deterministic synthetic path: geometric random walk from a seed (for stress tests, not history). */
export function syntheticPath({ start, bars, stepSeconds = 3600, volatility = 0.01, drift = 0, seed = 1 }: { start: number; bars: number; stepSeconds?: number; volatility?: number; drift?: number; seed?: number }): Bar[] {
  let s = seed >>> 0 || 1;
  const rand = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const gauss = () => Math.sqrt(-2 * Math.log(rand() || 1e-12)) * Math.cos(2 * Math.PI * rand());
  const out: Bar[] = [];
  let p = start;
  for (let i = 0; i < bars; i++) {
    const next = p * Math.exp(drift + volatility * gauss());
    out.push({ t: i * stepSeconds, close: next, high: Math.max(p, next) * (1 + volatility / 4), low: Math.min(p, next) * (1 - volatility / 4) });
    p = next;
  }
  return out;
}
