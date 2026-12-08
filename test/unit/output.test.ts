import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { exitQuietlyOnEpipe, formatUsdBrief } from '../../src/cli/output.js';

const errno = (code: string) => Object.assign(new Error(code), { code });

describe('exitQuietlyOnEpipe', () => {
  it('exits 0 when the reader closes the pipe', () => {
    const stream = new EventEmitter();
    const exits: number[] = [];
    exitQuietlyOnEpipe(stream, (code) => exits.push(code));
    stream.emit('error', errno('EPIPE'));
    expect(exits).toEqual([0]);
  });

  it('rethrows other stream errors', () => {
    const stream = new EventEmitter();
    const exits: number[] = [];
    exitQuietlyOnEpipe(stream, (code) => exits.push(code));
    expect(() => stream.emit('error', errno('EIO'))).toThrow('EIO');
    expect(exits).toEqual([]);
  });
});

describe('brief USD amounts', () => {
  it('scales to k, M and B', () => {
    expect(formatUsdBrief(950)).toBe('$950');
    expect(formatUsdBrief(12_400)).toBe('$12.40k');
    expect(formatUsdBrief(581_125_516)).toBe('$581.13M');
    expect(formatUsdBrief(-3_131_912.97)).toBe('-$3.13M');
    expect(formatUsdBrief(2.5e9)).toBe('$2.50B');
  });
});
