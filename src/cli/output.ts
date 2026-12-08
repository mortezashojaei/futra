import { PublicKey } from '@solana/web3.js';

export interface Io {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  /** Colour output (TTY and no NO_COLOR). */
  color: boolean;
}

export function processIo(): Io {
  const color = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR && process.env.TERM !== 'dumb';
  return {
    stdout: (text) => process.stdout.write(`${text}\n`),
    stderr: (text) => process.stderr.write(`${text}\n`),
    color: color || Boolean(process.env.FORCE_COLOR),
  };
}

/**
 * When the reader of stdout goes away (`futra ... | head`), stop quietly with
 * exit code 0 instead of crashing on an unhandled EPIPE. Other errors rethrow.
 */
export function exitQuietlyOnEpipe(
  stream: Pick<NodeJS.EventEmitter, 'on'>,
  exit: (code: number) => void = (code) => process.exit(code),
): void {
  stream.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'EPIPE') exit(0);
    else throw error;
  });
}

type Style = 'bold' | 'dim' | 'green' | 'red' | 'yellow' | 'cyan';
const CODES: Record<Style, [number, number]> = {
  bold: [1, 22],
  dim: [2, 22],
  green: [32, 39],
  red: [31, 39],
  yellow: [33, 39],
  cyan: [36, 39],
};

export function styler(io: Io) {
  return (style: Style, text: string) =>
    io.color ? `\u001b[${CODES[style][0]}m${text}\u001b[${CODES[style][1]}m` : text;
}

/** JSON with bigints as strings and addresses as base58, for `--json`. */
export function toJson(value: unknown): string {
  return JSON.stringify(
    value,
    (_, v: unknown) => {
      if (typeof v === 'bigint') return v.toString();
      if (v instanceof PublicKey) return v.toBase58();
      return v;
    },
    2,
  );
}

export interface Column<T> {
  header: string;
  value: (row: T) => string;
  align?: 'left' | 'right';
}

/** A plain aligned table; ANSI codes are ignored when measuring width. */
export function table<T>(rows: readonly T[], columns: readonly Column<T>[]): string {
  const cells = rows.map((row) => columns.map((c) => c.value(row)));
  const widths = columns.map((c, i) => Math.max(visible(c.header), ...cells.map((r) => visible(r[i] ?? ''))));
  const line = (values: string[]) =>
    `  ${values
      .map((v, i) => {
        const pad = ' '.repeat((widths[i] ?? 0) - visible(v));
        return columns[i]?.align === 'right' ? pad + v : v + pad;
      })
      .join('   ')
      .trimEnd()}`;
  return [line(columns.map((c) => c.header)), ...cells.map(line)].join('\n');
}

function visible(text: string): number {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: strips ANSI colour codes
  return text.replace(/\u001b\[\d+m/g, '').length;
}

export function formatNumber(value: number, digits = 2): string {
  return value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function formatUsd(value: number): string {
  return `${value < 0 ? '-' : ''}$${formatNumber(Math.abs(value))}`;
}

export function formatSignedUsd(value: number): string {
  return value < 0 ? formatUsd(value) : `+${formatUsd(value)}`;
}

/** Large USD amounts in brief: $581.13M, $3.13M, $12.40k, $950. */
export function formatUsdBrief(value: number): string {
  const abs = Math.abs(value);
  const [scaled, unit] =
    abs >= 1e9 ? [abs / 1e9, 'B'] : abs >= 1e6 ? [abs / 1e6, 'M'] : abs >= 1e3 ? [abs / 1e3, 'k'] : [abs, ''];
  return `${value < 0 ? '-' : ''}$${scaled.toFixed(unit ? 2 : 0)}${unit}`;
}

export function formatSeconds(seconds: number): string {
  const [value, unit] =
    seconds >= 2 * 86_400
      ? [seconds / 86_400, 'days']
      : seconds >= 3_600
        ? [seconds / 3_600, 'hours']
        : [Math.ceil(seconds / 60), 'minutes'];
  return `${Number(value.toFixed(1))} ${unit}`;
}

export function formatPrice(value: number): string {
  const digits = value >= 1000 ? 2 : value >= 1 ? 4 : 6;
  return formatNumber(value, digits);
}

export function formatPercent(fraction: number): string {
  return `${fraction >= 0 ? '+' : ''}${(fraction * 100).toFixed(2)}%`;
}

export function shortAddress(address: string | PublicKey): string {
  const text = typeof address === 'string' ? address : address.toBase58();
  return `${text.slice(0, 4)}…${text.slice(-4)}`;
}
