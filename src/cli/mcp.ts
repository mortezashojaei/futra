import { createInterface } from 'node:readline';
import { z } from 'zod';
import { VERSION } from '../version.js';
import type { Io } from './output.js';

/**
 * `futra mcp`: a Model Context Protocol server on stdio (newline-delimited JSON-RPC 2.0).
 * Each tool is a CLI command run in-process with `--json`; its stdout is the tool result.
 */

/** Runs the CLI with `argv` and returns its exit code (`main`, injected to avoid an import cycle). */
export type CliRunner = (argv: string[], io: Io) => Promise<number>;

interface Tool<S extends z.ZodObject = z.ZodObject> {
  description: string;
  input: S;
  argv: (args: z.infer<S>) => string[];
}

const address = z.string().min(32).max(44);
const sort = z
  .enum(['size', 'distance', 'fees'])
  .optional()
  .describe('size: largest first; distance: closest to liquidation first; fees: soonest fee liquidation first');
const prices = z
  .array(z.string())
  .optional()
  .describe(
    'oracle prices to use instead of mainnet\'s, each "TOKEN=PRICE" or "TOKEN=±PERCENT%", e.g. ["SOL=-5%"]; liquidation prices stay at mainnet prices',
  );
const repeat = (name: string, values: string[] | undefined) => (values ?? []).flatMap((v) => [name, v]);
const flag = (name: string, on: boolean | undefined) => (on ? [name] : []);
const option = (name: string, value: string | number | undefined) => (value === undefined ? [] : [name, String(value)]);

function tool<S extends z.ZodObject>(t: Tool<S>): Tool {
  return t as unknown as Tool;
}

export const TOOLS: Record<string, Tool> = {
  perps_markets: tool({
    description: 'Jupiter Perps pool tokens and their oracle prices, read from mainnet.',
    input: z.object({}),
    argv: () => ['perps', 'markets'],
  }),
  perps_recent: tool({
    description:
      'Open Jupiter Perps positions found in the latest pool transactions, each with the liquidation price the program computes and how long borrow fees take to make it liquidatable.',
    input: z.object({
      transactions: z
        .number()
        .int()
        .min(1)
        .max(1000)
        .optional()
        .describe('recent pool transactions to scan (default 20)'),
      sort,
      all: z.boolean().optional().describe('include closed position accounts'),
      prices,
    }),
    argv: (a) => [
      'perps',
      'recent',
      ...option('-t', a.transactions),
      ...option('--sort', a.sort),
      ...flag('--all', a.all),
      ...repeat('--price', a.prices),
    ],
  }),
  perps_position: tool({
    description:
      'One Jupiter Perps position: size, collateral, entry, oracle, the liquidation price the program computes, what closing it now would pay the owner (program-computed, in a sandbox), and optionally the liquidation price after some borrow-fee accrual.',
    input: z.object({
      address: address.describe('position account'),
      after: z.string().optional().describe('borrow-fee accrual to project, up to 30d, e.g. "7d" or "12h"'),
      prices,
    }),
    argv: (a) => ['perps', 'position', a.address, ...option('--after', a.after), ...repeat('--price', a.prices)],
  }),
  perps_positions: tool({
    description:
      "A wallet's Jupiter Perps positions with their program-computed liquidation prices. Needs an RPC that serves getProgramAccounts.",
    input: z.object({
      owner: address.describe('wallet address'),
      sort,
      all: z.boolean().optional().describe('include closed position accounts'),
      prices,
    }),
    argv: (a) => [
      'perps',
      'positions',
      a.owner,
      ...option('--sort', a.sort),
      ...flag('--all', a.all),
      ...repeat('--price', a.prices),
    ],
  }),
  world_markets: tool({
    description:
      'Live World prediction markets with the most outstanding YES tokens, each with its title (the YES token name). With settle, also resolves each market YES and NO on a local fork and pushes every payout: per outcome, solvency, wallets paid, and the wallets and CASH the program refuses to pay by error (about 4 s per market). Needs an RPC that serves getProgramAccounts.',
    input: z.object({
      limit: z.number().int().min(1).optional().describe('how many (default 15)'),
      search: z
        .string()
        .regex(/\S/)
        .optional()
        .describe('only markets whose title contains every word of this (any case), e.g. "verstappen"'),
      settle: z.boolean().optional().describe('settle each market both ways and report refused payouts'),
      createCashAccounts: z
        .boolean()
        .optional()
        .describe(
          'with settle: create the missing CASH account of each refused winner and pay again; reports how many and their rent',
        ),
    }),
    argv: (a) => [
      'world',
      'markets',
      ...option('-n', a.limit),
      ...option('--search', a.search),
      ...flag('--settle', a.settle),
      ...flag('--create-cash-accounts', a.createCashAccounts),
    ],
  }),
  world_settle: tool({
    description:
      'Resolve a live World market on a local fork and push every payout through the program: solvency, amounts paid, and the wallets the program refuses to pay with its error. Nothing is sent to mainnet. Needs an RPC that serves getProgramAccounts.',
    input: z.object({
      market: address.describe('market account'),
      outcome: z
        .enum(['YES', 'NO', 'both'])
        .optional()
        .describe('outcome to settle (default both, each from the same state)'),
      refused: z.boolean().optional().describe('list each wallet the program refuses to pay'),
      createCashAccounts: z
        .boolean()
        .optional()
        .describe('create the missing CASH account of each refused winner and pay again'),
      fixTransactions: address
        .optional()
        .describe(
          'payer wallet: also return unsigned mainnet transactions (base64, v0) that create those CASH accounts, fee and rent paid by this wallet, each simulated on mainnet; implies createCashAccounts. The blockhash expires in about a minute.',
        ),
    }),
    argv: (a) => [
      'world',
      'settle',
      a.market,
      ...option('--outcome', a.outcome),
      ...flag('--refused', a.refused),
      ...flag('--create-cash-accounts', a.createCashAccounts || a.fixTransactions !== undefined),
      ...option('--fix-transactions', a.fixTransactions),
    ],
  }),
  run_scenario: tool({
    description:
      'Run a Futra scenario (JSON, see scenario_schema) against the original programs and return every step result, recorded values and the state hash. Scenarios can script single trades, or simulate a market: crowds of traders with entry and exit rules, price paths during which the keeper liquidates what the program accepts, and real mainnet positions; path reports give the pool value, utilisation and liquidations per tick. World scenarios simulate trading before resolution through the real World market maker: crowds buy and sell YES or NO as its fair price moves, and the report gives fills, refusals and the maker PnL if YES or NO wins. Give either `scenario` or `path`.',
    input: z
      .object({
        scenario: z.record(z.string(), z.unknown()).optional().describe('the scenario itself'),
        path: z.string().min(1).optional().describe('scenario file path, relative to the server working directory'),
      })
      .refine((a) => (a.scenario === undefined) !== (a.path === undefined), {
        message: 'give either scenario or path',
      }),
    argv: (a) => (a.scenario ? ['run', '--inline', JSON.stringify(a.scenario)] : ['run', a.path ?? '']),
  }),
  scenario_schema: tool({
    description: 'The JSON Schema that scenario files are validated against.',
    input: z.object({}),
    argv: () => ['schema'],
  }),
};

interface Request {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

export class McpServer {
  /** Tool calls run one at a time: each may fork mainnet. */
  private queue: Promise<unknown> = Promise.resolve();

  /**
   * @param run the CLI
   * @param globals global CLI options passed to every tool call (e.g. `--snapshot`, `--rpc`)
   */
  constructor(
    private readonly run: CliRunner,
    private readonly globals: string[] = [],
  ) {}

  /** Handle one message; returns the response, or `undefined` for notifications. */
  async handle(line: string): Promise<object | undefined> {
    let request: Request;
    try {
      request = JSON.parse(line) as Request;
    } catch {
      return { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } };
    }
    const { id, method } = request;
    if (id === undefined) return undefined;
    try {
      return { jsonrpc: '2.0', id, result: await this.dispatch(method, request.params ?? {}) };
    } catch (error) {
      const { code, message } = error instanceof RpcError ? error : { code: -32603, message: String(error) };
      return { jsonrpc: '2.0', id, error: { code, message } };
    }
  }

  private async dispatch(method: string, params: Record<string, unknown>): Promise<unknown> {
    switch (method) {
      case 'initialize': {
        const requested = params.protocolVersion;
        const version =
          typeof requested === 'string' && PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0];
        return {
          protocolVersion: version,
          capabilities: { tools: {} },
          serverInfo: { name: 'futra', version: VERSION },
        };
      }
      case 'ping':
        return {};
      case 'tools/list':
        return {
          tools: Object.entries(TOOLS).map(([name, t]) => ({
            name,
            description: t.description,
            inputSchema: z.toJSONSchema(t.input, { io: 'input' }),
          })),
        };
      case 'tools/call': {
        const name = String(params.name);
        const t = TOOLS[name];
        if (!t) throw new RpcError(-32602, `unknown tool: ${name}`);
        const parsed = t.input.safeParse(params.arguments ?? {});
        if (!parsed.success) {
          return { content: [{ type: 'text', text: z.prettifyError(parsed.error) }], isError: true };
        }
        const call = this.queue.then(() => this.call(t.argv(parsed.data)));
        this.queue = call.catch(() => undefined);
        return call;
      }
      default:
        throw new RpcError(-32601, `method not found: ${method}`);
    }
  }

  private async call(argv: string[]) {
    const out: string[] = [];
    const err: string[] = [];
    const io: Io = { color: false, stdout: (t) => out.push(t), stderr: (t) => err.push(t) };
    const code = await this.run([...this.globals, '--json', ...argv], io);
    if (code === 0) return { content: [{ type: 'text', text: out.join('\n') }] };
    // Usage errors (exit 2) are followed by the command's help text; the first line says what is wrong.
    const message = code === 2 ? err.slice(0, 1) : [...err, ...out];
    return { content: [{ type: 'text', text: message.join('\n') || `exit code ${code}` }], isError: true };
  }

  /** Serve on stdin/stdout until stdin closes. */
  async serve(
    input: NodeJS.ReadableStream = process.stdin,
    write: (s: string) => void = (s) => process.stdout.write(s),
  ) {
    const pending: Promise<void>[] = [];
    for await (const line of createInterface({ input, crlfDelay: Number.POSITIVE_INFINITY })) {
      if (!line.trim()) continue;
      pending.push(
        this.handle(line).then((response) => {
          if (response) write(`${JSON.stringify(response)}\n`);
        }),
      );
    }
    await Promise.all(pending);
  }
}

class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}
