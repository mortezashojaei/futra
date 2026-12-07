import { readFile } from 'node:fs/promises';
import type { Command } from 'commander';
import { FutraError } from '../../core/errors.js';
import { runScenario, type StepReport } from '../../scenario/runner.js';
import { scenarioJsonSchema } from '../../scenario/schema.js';
import type { CliContext } from '../context.js';
import { toJson } from '../output.js';

export function registerRun(program: Command, cli: CliContext): void {
  program
    .command('run')
    .description('run a JSON scenario against the fork; exits 1 if any step fails')
    .argument('<scenario>', 'scenario file (.json)')
    .option('--save <file>', 'save the final state as a snapshot')
    .action(async (file: string, options: { save?: string }) => {
      const scenario = await readJson(file);
      const fork = await cli.fork();
      const report = await runScenario(scenario, fork, {
        onStep: cli.options.json ? undefined : (s) => cli.print(line(cli, s)),
      });
      if (options.save) await fork.save(options.save);
      cli.output(report, () => {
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

function line(cli: CliContext, s: StepReport): string {
  const mark = s.ok ? cli.style('green', '✓') : cli.style('red', '✗');
  const detail = Object.entries(s.detail)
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
  const text = await readFile(file, 'utf8');
  try {
    return JSON.parse(text);
  } catch (cause) {
    throw new FutraError(`${file} is not valid JSON`, { cause });
  }
}
