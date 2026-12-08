import { readFile } from 'node:fs/promises';
import type { Command } from 'commander';
import { FutraError } from '../../core/errors.js';
import { runScenario, type ScenarioReport, type StepReport } from '../../scenario/runner.js';
import { scenarioJsonSchema } from '../../scenario/schema.js';
import type { CrowdSummary, PathReport, Tick } from '../../simulation/perps.js';
import type { CliContext } from '../context.js';
import {
  formatPercent,
  formatPrice,
  formatSeconds,
  formatSignedUsd,
  formatUsdBrief,
  table,
  toJson,
} from '../output.js';

export function registerRun(program: Command, cli: CliContext): void {
  const run = program
    .command('run')
    .description('run a JSON scenario against the fork; exits 1 if any step fails')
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
      onStep: cli.options.json ? undefined : (s) => cli.print(line(cli, s)),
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

function line(cli: CliContext, s: StepReport): string {
  const mark = s.ok ? cli.style('green', '✓') : cli.style('red', '✗');
  const summary = s.ok ? simulationLine(s) : undefined;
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

/** One-line summaries for crowd and path steps, whose details are too large to print raw. */
function simulationLine(s: StepReport): string | undefined {
  const d = s.detail;
  if (s.do === 'crowd') {
    const refused = Object.values(d.refused as Record<string, number>).reduce((a, b) => a + b, 0);
    return [
      `"${d.crowd}": ${d.traders} ${d.market} ${d.side}s`,
      `${d.entered} entered`,
      `${d.waiting} waiting`,
      ...(refused ? [`${refused} refused by the program`] : []),
    ].join(' · ');
  }
  if (s.do === 'path') {
    const pool = d.poolValueUsd as PathReport['poolValueUsd'];
    return [
      `${d.recordedAs}: ${d.market} ${formatPrice(d.from as number)} → ${formatPrice(d.to as number)} over ${formatSeconds(d.seconds as number)} (${d.ticks} ticks)`,
      `${d.entered} entered · ${d.exited} exited · ${d.liquidated} liquidated (${formatUsdBrief(d.liquidatedSizeUsd as number)})`,
      `pool ${formatUsdBrief(pool.start)} → ${formatUsdBrief(pool.end)}`,
    ].join(' · ');
  }
  return undefined;
}

const MAX_TIMELINE_ROWS = 20;

/** Each path's timeline (ticks where something happened), then the crowds. */
function printSimulation(cli: CliContext, report: ScenarioReport): void {
  for (const step of report.steps) {
    const name = step.do === 'path' && step.ok ? (step.detail.recordedAs as string) : undefined;
    const path = name ? (report.values[name] as PathReport | undefined) : undefined;
    if (!path) continue;
    const [first, ...rest] = path.ticks;
    const busy = rest.filter((t) => t.entered || t.exited || t.liquidated || t.refused);
    const last = rest[rest.length - 1];
    const rows = [first, ...busy.slice(0, MAX_TIMELINE_ROWS)].filter((t): t is Tick => t !== undefined);
    if (last && !rows.includes(last)) rows.push(last);
    cli.print(
      `\n${cli.style('bold', name as string)}  ${path.market} ${formatPercent(path.to / path.from - 1)} over ${formatSeconds(path.seconds)}`,
    );
    cli.print(
      table(rows, [
        { header: 'TIME', value: (t) => `+${clock(t.offset)}` },
        { header: 'PRICE', value: (t) => formatPrice(t.price), align: 'right' },
        { header: 'POOL VALUE', value: (t) => formatUsdBrief(t.poolValueUsd), align: 'right' },
        {
          header: `${path.market} UTIL`,
          value: (t) => `${((t.utilisation[path.market] ?? 0) * 100).toFixed(2)}%`,
          align: 'right',
        },
        { header: 'OPEN', value: (t) => String(t.openPositions), align: 'right' },
        { header: 'ENTERED', value: (t) => count(t.entered), align: 'right' },
        { header: 'REFUSED', value: (t) => count(t.refused), align: 'right' },
        { header: 'EXITED', value: (t) => count(t.exited), align: 'right' },
        {
          header: 'LIQUIDATED',
          value: (t) => (t.liquidated ? `${t.liquidated} · ${formatUsdBrief(t.liquidatedSizeUsd)}` : ''),
          align: 'right',
        },
      ]),
    );
    const hidden = busy.length - MAX_TIMELINE_ROWS;
    if (hidden > 0) cli.print(cli.style('dim', `  … ${hidden} more ticks with activity in --json`));

    // Crowd liquidations are counted above; positions the scenario did not invent are listed one by one.
    const named = path.liquidations.filter((l) => l.source !== 'crowd');
    if (named.length) {
      const start = Date.parse(first?.time ?? '');
      cli.print(`\n  liquidated, in order:`);
      cli.print(
        table(named.slice(0, MAX_TIMELINE_ROWS), [
          { header: 'TIME', value: (l) => `+${clock((Date.parse(l.time) - start) / 1000)}` },
          { header: 'POSITION', value: (l) => l.address },
          { header: 'SOURCE', value: (l) => l.source },
          { header: 'SIDE', value: (l) => `${l.side.toUpperCase()} ${l.market}` },
          { header: 'SIZE', value: (l) => formatUsdBrief(l.sizeUsd), align: 'right' },
          { header: 'AT PRICE', value: (l) => formatPrice(l.price), align: 'right' },
        ]),
      );
      if (named.length > MAX_TIMELINE_ROWS) {
        cli.print(cli.style('dim', `  … ${named.length - MAX_TIMELINE_ROWS} more in --json`));
      }
    }
  }

  const crowds = report.state.crowds as CrowdSummary[] | undefined;
  if (crowds?.length) {
    cli.print(`\n${cli.style('bold', 'crowds')}`);
    cli.print(
      table(crowds, [
        { header: 'CROWD', value: (c) => c.name },
        { header: 'SIDE', value: (c) => `${c.side.toUpperCase()} ${c.market}` },
        { header: 'TRADERS', value: (c) => String(c.traders), align: 'right' },
        { header: 'ENTERED', value: (c) => String(c.entered), align: 'right' },
        { header: 'OPEN', value: (c) => String(c.open), align: 'right' },
        { header: 'TOOK PROFIT', value: (c) => count(c.closed.takeProfit), align: 'right' },
        { header: 'STOPPED OUT', value: (c) => count(c.closed.stopLoss), align: 'right' },
        { header: 'TIMED OUT', value: (c) => count(c.closed.time), align: 'right' },
        { header: 'LIQUIDATED', value: (c) => count(c.liquidated), align: 'right' },
        {
          header: 'REFUSED',
          value: (c) =>
            Object.entries(c.refused)
              .map(([reason, n]) => `${n} ${reason}`)
              .join(', '),
        },
        { header: 'PNL', value: (c) => formatSignedUsd(c.pnlUsd), align: 'right' },
      ]),
    );
    cli.print(
      cli.style(
        'dim',
        '  PNL: closes received, plus what closing open positions pays now (program-computed), minus collateral posted',
      ),
    );
  }

  const watched = report.state.watched as Record<string, { positions: number; liquidated: number }> | undefined;
  const mainnet = watched?.mainnet;
  if (mainnet?.positions) {
    cli.print(`\nreal mainnet positions: ${mainnet.liquidated} of ${mainnet.positions} liquidated by the program`);
  }
}

function count(n: number): string {
  return n ? String(n) : '';
}

/** Seconds as h:mm. */
function clock(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
}
