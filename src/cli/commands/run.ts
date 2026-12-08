import { readFile } from 'node:fs/promises';
import type { Command } from 'commander';
import { FutraError } from '../../core/errors.js';
import { runScenario, type StepReport } from '../../scenario/runner.js';
import { scenarioJsonSchema } from '../../scenario/schema.js';
import type { CliContext } from '../context.js';
import { toJson } from '../output.js';
import { printSimulation, simulationLine } from '../simulation-output.js';

export function registerRun(program: Command, cli: CliContext): void {
  const run = program
    .command('run')
    .description(
      'run a JSON scenario (trades, crowds, price paths, assertions) against the fork; exits 1 if any step fails',
    )
    .argument('[scenario]', 'scenario file (.json)')
    .option('--inline <json>', 'the scenario as a JSON string instead of a file')
    .option('--save <file>', 'save the final state as a snapshot');
  run.action(async (file: string | undefined, options: { inline?: string; save?: string }) => {
    if ((file === undefined) === (options.inline === undefined)) {
      run.error('error: give a scenario file or --inline <json>, not both');
    }
    const scenario = file === undefined ? parseJson(options.inline ?? '', '--inline') : await readJson(file);
    const fork = await cli.fork();
    const report = await runScenario(scenario, fork, {
      onStep: cli.options.json ? undefined : (s) => cli.print(line(cli, protocolOf(scenario), s)),
    });
    if (options.save) await fork.save(options.save);
    cli.output(report, () => {
      printSimulation(cli, report);
      const verdict = report.passed ? cli.style('green', 'PASS') : cli.style('red', 'FAIL');
      cli.print(`\n${verdict}  ${report.name}`);
      cli.print(cli.style('dim', `fork slot ${report.forkSlot} · state ${report.stateHash.slice(0, 16)}`));
      const synthetic = report.synthetic.map((s) => `${s.kind} ×${s.writes}`).join(', ');
      if (synthetic) cli.print(cli.style('dim', `synthetic inputs: ${synthetic}`));
      const impersonated = report.impersonations.map((i) => `${i.address} ×${i.transactions}`).join(', ');
      if (impersonated) cli.print(cli.style('dim', `impersonated: ${impersonated}`));
      if (options.save) cli.print(cli.style('dim', `saved ${options.save}`));
    });
    if (!report.passed) cli.exitCode = 1;
  });

  program
    .command('schema')
    .description('print the JSON Schema for scenario files')
    .action(() => cli.print(toJson(scenarioJsonSchema())));
}

function protocolOf(scenario: unknown): string {
  const protocol = (scenario as { protocol?: unknown } | null)?.protocol;
  return typeof protocol === 'string' ? protocol : '';
}

function line(cli: CliContext, protocol: string, s: StepReport): string {
  const mark = s.ok ? cli.style('green', '✓') : cli.style('red', '✗');
  const summary = s.ok ? simulationLine(protocol, s) : undefined;
  const detail =
    summary ??
    Object.entries(s.detail)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v, round) : String(round(k, v))}`)
      .join(' ');
  const error = s.error ? `  ${cli.style('red', s.error)}` : '';
  return `${mark} ${String(s.index).padStart(2)} ${s.do.padEnd(16)} ${cli.style('dim', detail)}${error}`;
}

/** Trim floating-point noise for display. */
function round(_: string, value: unknown): unknown {
  return typeof value === 'number' && !Number.isInteger(value) ? Number(value.toPrecision(10)) : value;
}

async function readJson(file: string): Promise<unknown> {
  return parseJson(await readFile(file, 'utf8'), file);
}

function parseJson(text: string, source: string): unknown {
  try {
    return JSON.parse(text);
  } catch (cause) {
    throw new FutraError(`${source} is not valid JSON`, { cause });
  }
}
