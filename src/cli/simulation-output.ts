import type { ScenarioReport, StepReport } from '../scenario/runner.js';
import type { CrowdSummary, PathReport, Tick } from '../simulation/perps.js';
import type { MakerExposure, WorldCrowdSummary, WorldPathReport, WorldTick } from '../simulation/world.js';
import type { CliContext } from './context.js';
import {
  formatNumber,
  formatPercent,
  formatPrice,
  formatSeconds,
  formatSignedUsd,
  formatUsd,
  formatUsdBrief,
  table,
} from './output.js';

/**
 * How `futra run` shows simulated markets: one line per crowd and path step, then each path's
 * timeline and the crowds. `--json` carries everything; this is the human summary.
 */

/** A one-line summary for crowd and path steps, whose details are too large to print raw. */
export function simulationLine(protocol: string, s: StepReport): string | undefined {
  return protocol === 'world' ? worldLine(s) : protocol === 'jupiter-perps' ? perpsLine(s) : undefined;
}

export function printSimulation(cli: CliContext, report: ScenarioReport): void {
  if (report.protocol === 'world') printWorld(cli, report);
  else if (report.protocol === 'jupiter-perps') printPerps(cli, report);
}

// ------------------------------------------------------------------ Jupiter Perps

function perpsLine(s: StepReport): string | undefined {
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
function printPerps(cli: CliContext, report: ScenarioReport): void {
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
        { header: 'TIME', value: (t) => `+${elapsed(t.offset)}` },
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
          { header: 'TIME', value: (l) => `+${elapsed((Date.parse(l.time) - start) / 1000)}` },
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

/** Time since a path started: h:mm up to two days, then days and hours. */
function elapsed(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
  const hours = Math.round(minutes / 60);
  const rest = hours % 24;
  return `${Math.floor(hours / 24)}d${rest ? ` ${rest}h` : ''}`;
}

// ------------------------------------------------------------------ World

function worldLine(s: StepReport): string | undefined {
  const d = s.detail;
  if (s.do === 'crowd') {
    const refused = sum(d.refused as Record<string, number>);
    return [
      `"${d.crowd}": ${d.traders} ${d.side} buyers`,
      `${d.entered} bought`,
      `${d.waiting} waiting`,
      ...(refused ? [`${refused} refused (${reasons(d.refused as Record<string, number>)})`] : []),
    ].join(' · ');
  }
  if (s.do === 'path') {
    const maker = d.maker as MakerExposure;
    return [
      `${d.recordedAs}: YES ${formatProbability(d.from as number)} → ${formatProbability(d.to as number)} over ${formatSeconds(d.seconds as number)} (${d.ticks} ticks)`,
      `${d.entered} bought · ${d.sold} sold · ${d.refused} refused`,
      `maker ${formatSignedUsd(maker.pnlIfYes)} if YES, ${formatSignedUsd(maker.pnlIfNo)} if NO`,
    ].join(' · ');
  }
  return undefined;
}

function printWorld(cli: CliContext, report: ScenarioReport): void {
  for (const step of report.steps) {
    const name = step.do === 'path' && step.ok ? (step.detail.recordedAs as string) : undefined;
    const path = name ? (report.values[name] as WorldPathReport | undefined) : undefined;
    if (!path) continue;
    const [first, ...rest] = path.ticks;
    const busy = rest.filter((t) => t.entered || t.sold || t.refused || t.exitRefused);
    const last = rest[rest.length - 1];
    const rows = [first, ...busy.slice(0, MAX_TIMELINE_ROWS)].filter((t): t is WorldTick => t !== undefined);
    if (last && !rows.includes(last)) rows.push(last);
    cli.print(
      `\n${cli.style('bold', name as string)}  YES ${formatProbability(path.from)} → ${formatProbability(path.to)} over ${formatSeconds(path.seconds)}`,
    );
    cli.print(
      table(rows, [
        { header: 'TIME', value: (t) => `+${elapsed(t.offset)}` },
        { header: 'FAIR YES', value: (t) => formatProbability(t.fairPrice), align: 'right' },
        { header: 'ASK', value: (t) => quote(t.askYes), align: 'right' },
        { header: 'BID', value: (t) => quote(t.bidYes), align: 'right' },
        { header: 'YES SUPPLY', value: (t) => formatNumber(t.yesSupply, 0), align: 'right' },
        { header: 'VAULT', value: (t) => formatUsdBrief(t.vaultCash), align: 'right' },
        { header: 'MAKER NO', value: (t) => formatNumber(t.makerNo, 0), align: 'right' },
        { header: 'BOUGHT', value: (t) => count(t.entered), align: 'right' },
        { header: 'SOLD', value: (t) => count(t.sold), align: 'right' },
        { header: 'REFUSED', value: (t) => count(t.refused + t.exitRefused), align: 'right' },
      ]),
    );
    const hidden = busy.length - MAX_TIMELINE_ROWS;
    if (hidden > 0) cli.print(cli.style('dim', `  … ${hidden} more ticks with activity in --json`));
  }

  const crowds = report.state.crowds as WorldCrowdSummary[] | undefined;
  if (crowds?.length) {
    cli.print(`\n${cli.style('bold', 'crowds')}`);
    cli.print(
      table(crowds, [
        { header: 'CROWD', value: (c) => c.name },
        { header: 'SIDE', value: (c) => c.side },
        { header: 'TRADERS', value: (c) => String(c.traders), align: 'right' },
        { header: 'BOUGHT', value: (c) => String(c.entered), align: 'right' },
        { header: 'HOLDING', value: (c) => String(c.holding), align: 'right' },
        { header: 'TOOK PROFIT', value: (c) => count(c.sold.takeProfit), align: 'right' },
        { header: 'STOPPED OUT', value: (c) => count(c.sold.stopLoss), align: 'right' },
        { header: 'TIMED OUT', value: (c) => count(c.sold.time), align: 'right' },
        { header: 'REFUSED', value: (c) => reasons(c.refused) },
        { header: 'EXIT REFUSED', value: (c) => reasons(c.exitRefused) },
        { header: 'STAKED', value: (c) => formatUsd(c.stakedUsd), align: 'right' },
        { header: 'PNL', value: (c) => formatSignedUsd(c.pnlUsd), align: 'right' },
      ]),
    );
    const resolved = report.state.resolved === true;
    cli.print(
      cli.style(
        'dim',
        resolved
          ? '  PNL: CASH now (payouts included) minus stakes'
          : '  PNL: CASH now, plus what selling held tokens to the maker pays now (program-computed; nothing if it refuses), minus stakes',
      ),
    );
  }

  const maker = report.state.maker as MakerExposure | undefined;
  if (maker) {
    cli.print(
      `\nmarket maker in this market: CASH ${formatSignedUsd(maker.cashChange)}, YES ${signed(maker.yesChange)}, NO ${signed(maker.noChange)}` +
        ` · makes ${formatSignedUsd(maker.pnlIfYes)} if YES wins, ${formatSignedUsd(maker.pnlIfNo)} if NO wins`,
    );
  }
}

function formatProbability(p: number): string {
  return `${(p * 100).toFixed(p < 0.01 ? 2 : 1)}%`;
}

function quote(price: number | null): string {
  return price === null ? 'refused' : formatProbability(price);
}

function signed(n: number): string {
  return `${n >= 0 ? '+' : ''}${formatNumber(n, 2)}`;
}

function sum(record: Record<string, number>): number {
  return Object.values(record).reduce((a, b) => a + b, 0);
}

function reasons(record: Record<string, number>): string {
  return Object.entries(record)
    .map(([reason, n]) => `${n} ${reason}`)
    .join(', ');
}
