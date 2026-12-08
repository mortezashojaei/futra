import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { McpServer, TOOLS } from '../../src/cli/mcp.js';
import type { Io } from '../../src/cli/output.js';

const POSITION = 'Gbv4HxDjCiEBVpEQmtmtrjjjkjsUPvVhAHMhdZyJJNK8';

interface Response {
  result: {
    protocolVersion: string;
    tools: { name: string; inputSchema: { required?: string[] } }[];
    content: unknown;
    isError?: boolean;
  };
  error: { code: number };
}

/** A server whose CLI records its argv and answers with `reply`. */
function server(reply: (argv: string[], io: Io) => number = () => 0) {
  const calls: string[][] = [];
  const mcp = new McpServer(
    async (argv, io) => {
      calls.push(argv);
      return reply(argv, io);
    },
    ['--snapshot', 'jlp.fsnap'],
  );
  const request = (method: string, params?: object, id = 1) =>
    mcp.handle(JSON.stringify({ jsonrpc: '2.0', id, method, params })) as Promise<Response>;
  return { mcp, calls, request };
}

describe('futra mcp', () => {
  it('negotiates the protocol version', async () => {
    const { request } = server();
    expect((await request('initialize', { protocolVersion: '2024-11-05' })).result.protocolVersion).toBe('2024-11-05');
    expect((await request('initialize', { protocolVersion: '1999-01-01' })).result.protocolVersion).toBe('2025-06-18');
  });

  it('lists every tool with a JSON Schema for its input', async () => {
    const { request } = server();
    const { tools } = (await request('tools/list')).result;
    expect(tools.map((t) => t.name)).toEqual(Object.keys(TOOLS));
    const position = tools.find((t) => t.name === 'perps_position');
    expect(position?.inputSchema.required).toEqual(['address']);
  });

  it('runs a tool as the CLI command with --json and the global options', async () => {
    const { request, calls } = server((_, io) => {
      io.stdout('{"slot":1}');
      return 0;
    });
    const response = await request('tools/call', {
      name: 'perps_position',
      arguments: { address: POSITION, after: '3d' },
    });
    expect(calls).toEqual([['--snapshot', 'jlp.fsnap', '--json', 'perps', 'position', POSITION, '--after', '3d']]);
    expect(response.result).toEqual({ content: [{ type: 'text', text: '{"slot":1}' }] });

    await request('tools/call', {
      name: 'perps_recent',
      arguments: { transactions: 50, sort: 'fees', all: true, prices: ['SOL=-5%', 'BTC=40000'] },
    });
    expect(calls[1]?.slice(3)).toEqual([
      'perps',
      'recent',
      '-t',
      '50',
      '--sort',
      'fees',
      '--all',
      '--price',
      'SOL=-5%',
      '--price',
      'BTC=40000',
    ]);
    await request('tools/call', { name: 'world_settle', arguments: { market: POSITION, createCashAccounts: true } });
    expect(calls[2]?.slice(3)).toEqual(['world', 'settle', POSITION, '--create-cash-accounts']);
    await request('tools/call', { name: 'world_markets', arguments: { limit: 5, settle: true } });
    expect(calls[3]?.slice(3)).toEqual(['world', 'markets', '-n', '5', '--settle']);
    await request('tools/call', {
      name: 'world_markets',
      arguments: { limit: 5, settle: true, createCashAccounts: true },
    });
    expect(calls[4]?.slice(3)).toEqual(['world', 'markets', '-n', '5', '--settle', '--create-cash-accounts']);
    await request('tools/call', { name: 'world_settle', arguments: { market: POSITION, fixTransactions: POSITION } });
    expect(calls[5]?.slice(3)).toEqual([
      'world',
      'settle',
      POSITION,
      '--create-cash-accounts',
      '--fix-transactions',
      POSITION,
    ]);
  });

  it('reports invalid arguments and failed commands as tool errors', async () => {
    const { request, calls } = server((_, io) => {
      io.stderr("error: option '--after <duration>' argument '40d' is invalid.");
      io.stderr('Usage: futra perps position [options] <address>');
      return 2;
    });
    const invalid = await request('tools/call', { name: 'perps_recent', arguments: { sort: 'pnl' } });
    expect(invalid.result.isError).toBe(true);
    expect(calls).toHaveLength(0);

    const failed = await request('tools/call', {
      name: 'perps_position',
      arguments: { address: POSITION, after: '40d' },
    });
    expect(failed.result).toEqual({
      content: [{ type: 'text', text: "error: option '--after <duration>' argument '40d' is invalid." }],
      isError: true,
    });
  });

  it('passes an inline scenario to run --inline and requires exactly one of scenario or path', async () => {
    const { request, calls } = server();
    const scenario = { name: 'x', protocol: 'jupiter-perps', steps: [] };
    await request('tools/call', { name: 'run_scenario', arguments: { scenario } });
    expect(calls[0]?.slice(3)).toEqual(['run', '--inline', JSON.stringify(scenario)]);
    await request('tools/call', { name: 'run_scenario', arguments: { path: 'a.json' } });
    expect(calls[1]?.slice(3)).toEqual(['run', 'a.json']);
    for (const args of [{}, { scenario, path: 'a.json' }]) {
      const response = await request('tools/call', { name: 'run_scenario', arguments: args });
      expect(response.result.isError).toBe(true);
    }
    expect(calls).toHaveLength(2);
  });

  it('answers protocol errors and ignores notifications', async () => {
    const { mcp, request } = server();
    expect((await request('tools/call', { name: 'nope' })).error.code).toBe(-32602);
    expect((await request('resources/list')).error.code).toBe(-32601);
    expect((await mcp.handle('{not json')) as Response).toMatchObject({ error: { code: -32700 } });
    expect(await mcp.handle('{"jsonrpc":"2.0","method":"notifications/initialized"}')).toBeUndefined();
  });

  it('serves newline-delimited JSON-RPC on a stream', async () => {
    const { mcp } = server();
    const input = new PassThrough();
    const written: string[] = [];
    const done = mcp.serve(input, (s) => {
      written.push(s);
    });
    input.end('{"jsonrpc":"2.0","id":7,"method":"ping"}\n\n{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    await done;
    expect(written).toEqual(['{"jsonrpc":"2.0","id":7,"result":{}}\n']);
  });
});
