import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { exitQuietlyOnEpipe } from '../../src/cli/output.js';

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
