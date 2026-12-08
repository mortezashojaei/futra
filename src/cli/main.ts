import { Command, CommanderError } from 'commander';
import { FutraError } from '../core/errors.js';
import { redactRpcUrl, resolveRpcUrl } from '../core/rpc.js';
import { VERSION } from '../version.js';
import { registerBacktest } from './commands/backtest.js';
import { registerPerps } from './commands/perps.js';
import { registerRun } from './commands/run.js';
import { registerSnapshot } from './commands/snapshot.js';
import { registerWorld } from './commands/world.js';
import { CliContext } from './context.js';
import { McpServer } from './mcp.js';
import { type Io, processIo } from './output.js';

/** Build the `futra` command. `io` is injectable so the CLI can be tested in-process. */
export function createCli(io: Io = processIo()): { program: Command; cli: CliContext } {
  const program = new Command()
    .name('futra')
    .description(
      'Fork live Solana markets locally, run their original programs, and simulate the people who trade them.',
    )
    .version(VERSION)
    .option('--rpc <url>', 'mainnet RPC to fork from (default: FUTRA_RPC_URL, then the public endpoint)')
    .option('--snapshot <file>', 'start from a saved snapshot instead of live mainnet')
    .option('--json', 'print machine-readable JSON on stdout')
    .option('--verbose', 'print stack traces and program logs on errors')
    .showHelpAfterError()
    .exitOverride()
    .configureOutput({
      writeOut: (text) => io.stdout(text.trimEnd()),
      writeErr: (text) => io.stderr(text.trimEnd()),
    });
  const cli = new CliContext(io, program);
  registerPerps(program, cli);
  registerWorld(program, cli);
  registerRun(program, cli);
  registerBacktest(program, cli);
  registerSnapshot(program, cli);
  program
    .command('mcp')
    .description('serve the read-only commands as Model Context Protocol tools on stdio, for agents')
    .action(async () => {
      const { rpc, snapshot } = cli.options;
      const globals = [...(rpc ? ['--rpc', rpc] : []), ...(snapshot ? ['--snapshot', snapshot] : [])];
      await new McpServer(main, globals).serve();
    });
  return { program, cli };
}

/**
 * Run the CLI and return its exit code: 0 success, 1 failure, 2 usage error, 3 an alert: a position
 * within `--alert-within` of liquidation, or a World settlement with `--alert` that leaves a winner
 * unpaid.
 */
export async function main(argv: readonly string[], io: Io = processIo()): Promise<number> {
  const { program, cli } = createCli(io);
  try {
    await program.parseAsync(argv, { from: 'user' });
    return cli.exitCode;
  } catch (error) {
    if (error instanceof CommanderError) {
      return error.exitCode === 0 ? 0 : 2;
    }
    const { verbose, rpc } = program.opts<{ verbose?: boolean; rpc?: string }>();
    // Errors from the RPC client can quote the endpoint; never print its API key.
    const rpcUrl = resolveRpcUrl(rpc);
    const redact = (text: string) => text.replaceAll(rpcUrl, redactRpcUrl(rpcUrl));
    io.stderr(redact(`error: ${error instanceof Error ? error.message : String(error)}`));
    if (verbose) {
      if (error instanceof Error && error.stack) io.stderr(redact(error.stack));
      const logs = (error as { result?: { logs?: string[] } }).result?.logs;
      if (logs) io.stderr(logs.join('\n'));
    } else if (!(error instanceof FutraError)) {
      io.stderr('(run with --verbose for details)');
    }
    return 1;
  }
}
