import type { PublicKey } from '@solana/web3.js';
import { isAddress, toPublicKey } from '../core/address.js';
import { FutraError } from '../core/errors.js';
import type { Fork } from '../core/fork.js';
import type { Impersonation } from '../core/provenance.js';
import type { Snapshot } from '../core/snapshot.js';
import { JupiterPerps, type Trader } from '../protocols/jupiter-perps/index.js';
import { type SettlementReport, World } from '../protocols/world/index.js';
import {
  applyChange,
  type PerpsScenario,
  type PerpsStep,
  parseDuration,
  parseScenario,
  type WorldScenario,
  type WorldStep,
} from './schema.js';

export interface StepReport {
  index: number;
  do: string;
  ok: boolean;
  /** Fork clock when the step started (ISO 8601). */
  time: string;
  detail: Record<string, unknown>;
  error?: string;
}

export interface ScenarioReport {
  name: string;
  protocol: string;
  passed: boolean;
  forkSlot: number;
  steps: StepReport[];
  /** Values recorded by steps (liquidation prices, settlement reports, ...), by name. */
  values: Record<string, unknown>;
  /** Final protocol state: positions for perps, holders for World. */
  state: Record<string, unknown>;
  /** Direct writes made to the fork, grouped by kind. */
  synthetic: { kind: string; writes: number; accounts: number }[];
  impersonations: Impersonation[];
  /** Hash of the final state; equal for every run of the same scenario from the same snapshot. */
  stateHash: string;
}

export interface RunOptions {
  /** Called after each step, e.g. to stream progress. */
  onStep?: (step: StepReport) => void;
}

interface Driver<S> {
  run(step: S): Record<string, unknown>;
  state(): Record<string, unknown>;
}

type CommonStep = Extract<PerpsStep | WorldStep, { do: 'advance' | 'snapshot' | 'restore' }>;

/** Steps every protocol shares: time and named snapshots. */
class Timeline {
  readonly #snapshots = new Map<string, Snapshot>();

  constructor(
    private readonly fork: Fork,
    private readonly advanceBy: (seconds: number) => void,
  ) {}

  run(step: CommonStep): Record<string, unknown> {
    switch (step.do) {
      case 'advance': {
        const seconds = parseDuration(step.by);
        this.advanceBy(seconds);
        return { seconds };
      }
      case 'snapshot':
        this.#snapshots.set(step.name, this.fork.snapshot());
        return {};
      case 'restore': {
        const saved = this.#snapshots.get(step.name);
        if (!saved) throw new FutraError(`no snapshot named "${step.name}"`);
        this.fork.restore(saved);
        return {};
      }
    }
  }
}

/** An assertion in a scenario did not hold. */
export class ExpectationFailed extends FutraError {
  override name = 'ExpectationFailed';
}

/**
 * Validate and run a scenario against `fork`. The protocol adapter is loaded into the fork first
 * (offline when the fork already holds its accounts). Steps run in order; after the first failure
 * the remaining steps are reported as skipped.
 */
export async function runScenario(input: unknown, fork: Fork, options: RunOptions = {}): Promise<ScenarioReport> {
  const scenario = parseScenario(input);
  const values: Record<string, unknown> = {};
  const { steps, state } =
    scenario.protocol === 'jupiter-perps'
      ? runSteps(fork, new PerpsDriver(await JupiterPerps.load(fork), scenario, values), scenario.steps, options)
      : runSteps(fork, await WorldDriver.create(fork, scenario, values), scenario.steps, options);
  return {
    name: scenario.name,
    protocol: scenario.protocol,
    passed: steps.every((s) => s.ok),
    forkSlot: fork.forkSlot,
    steps,
    values,
    state,
    synthetic: summariseSynthetic(fork),
    impersonations: fork.impersonations(),
    stateHash: fork.stateHash(),
  };
}

function runSteps<S extends { do: string }>(fork: Fork, driver: Driver<S>, input: readonly S[], options: RunOptions) {
  const steps: StepReport[] = [];
  let failed = false;
  for (const [index, step] of input.entries()) {
    const report: StepReport = { index, do: step.do, ok: true, time: isoTime(fork.now()), detail: {} };
    steps.push(report);
    if (failed) {
      report.ok = false;
      report.error = 'skipped after an earlier failure';
    } else {
      try {
        report.detail = driver.run(step);
      } catch (error) {
        failed = true;
        report.ok = false;
        report.error = error instanceof Error ? error.message : String(error);
      }
    }
    options.onStep?.(report);
  }
  return { steps, state: driver.state() };
}

class PerpsDriver implements Driver<PerpsStep> {
  readonly #traders = new Map<string, Trader>();
  readonly #positions = new Map<string, PublicKey>();
  readonly #timeline: Timeline;

  constructor(
    private readonly perps: JupiterPerps,
    scenario: PerpsScenario,
    private readonly values: Record<string, unknown>,
  ) {
    this.#timeline = new Timeline(perps.fork, (seconds) => perps.advance(seconds));
    for (const [name, balances] of Object.entries(scenario.traders ?? {})) {
      this.#traders.set(name, perps.createTrader(name, balances));
    }
  }

  run(step: PerpsStep): Record<string, unknown> {
    const perps = this.perps;
    switch (step.do) {
      case 'advance':
      case 'snapshot':
      case 'restore':
        return this.#timeline.run(step);
      case 'open': {
        const { position, fill } = perps.openPosition(this.#trader(step.trader), step);
        this.#positions.set(step.as ?? `${step.trader}:${step.market}:${step.side}`, position);
        const p = perps.position(position);
        return {
          position: position.toBase58(),
          entryPrice: p.entryPrice,
          sizeUsd: p.sizeUsd,
          collateralUsd: p.collateralUsd,
          computeUnits: fill.computeUnits,
        };
      }
      case 'close': {
        const address = this.#position(step.position);
        const owner = perps.position(address).owner;
        const trader = [...this.#traders.values()].find((t) => t.publicKey.equals(owner));
        if (!trader) throw new FutraError(`position "${step.position}" is not owned by a scenario trader`);
        const { received, receivedToken } = perps.closePosition(trader, address, { sizeUsd: step.sizeUsd });
        return { received, token: receivedToken };
      }
      case 'price': {
        const from = perps.price(step.market);
        let to: number;
        if (step.set !== undefined) to = step.set;
        else if (step.change !== undefined) to = applyChange(from, step.change);
        else {
          const ref = step.toLiquidation as string;
          const address = this.#position(ref);
          const threshold = perps.liquidationPrice(address);
          if (threshold === null) throw new FutraError(`position "${ref}" has no liquidation price`);
          to = applyChange(threshold, step.beyond ?? (perps.position(address).side === 'long' ? '-0.01%' : '+0.01%'));
        }
        perps.setPrice(step.market, to);
        return { market: step.market, from, to: perps.price(step.market) };
      }
      case 'liquidate': {
        const result = perps.liquidate(this.#position(step.position));
        const detail = {
          liquidated: result.ok,
          programError: result.ok ? undefined : result.error.name,
          computeUnits: result.computeUnits,
        };
        if (result.ok !== (step.expect === 'success')) {
          throw new ExpectationFailed(
            `expected the program to ${step.expect === 'success' ? 'liquidate' : 'refuse'}, but it ${
              result.ok ? 'liquidated' : `refused (${detail.programError})`
            }`,
          );
        }
        return detail;
      }
      case 'liquidationPrice': {
        const address = this.#position(step.position);
        const liquidationPrice = perps.liquidationPrice(address);
        this.values[step.as ?? `liquidationPrice:${step.position}`] = liquidationPrice;
        return { liquidationPrice, oraclePrice: perps.price(perps.position(address).market) };
      }
      case 'expect': {
        const { open, sizeUsd } = perps.position(this.#position(step.position));
        if (open !== step.open)
          throw new ExpectationFailed(`expected "${step.position}" to be ${step.open ? 'open' : 'closed'}`);
        return { open, sizeUsd };
      }
      case 'expectBalance': {
        const balance = perps.balance(this.#trader(step.trader), step.token);
        assertBounds(`${step.trader}'s ${step.token} balance`, balance, step);
        return { balance };
      }
    }
  }

  state(): Record<string, unknown> {
    const positions: Record<string, unknown> = {};
    for (const [ref, address] of this.#positions) {
      const p = this.perps.position(address);
      positions[ref] = { ...p, address: p.address.toBase58(), owner: p.owner.toBase58() };
    }
    return { positions };
  }

  #trader(name: string): Trader {
    let trader = this.#traders.get(name);
    if (!trader) {
      trader = this.perps.createTrader(name);
      this.#traders.set(name, trader);
    }
    return trader;
  }

  #position(ref: string): PublicKey {
    const address = this.#positions.get(ref) ?? (isAddress(ref) ? toPublicKey(ref) : undefined);
    if (!address) throw new FutraError(`unknown position "${ref}" (name it with "as" when opening)`);
    return address;
  }
}

class WorldDriver implements Driver<WorldStep> {
  readonly #holders = new Map<string, PublicKey>();
  readonly #timeline: Timeline;

  private constructor(
    private readonly world: World,
    private readonly values: Record<string, unknown>,
  ) {
    this.#timeline = new Timeline(world.fork, (seconds) => world.fork.advance(seconds));
  }

  static async create(fork: Fork, scenario: WorldScenario, values: Record<string, unknown>): Promise<WorldDriver> {
    const world = await World.load(fork, scenario.market);
    if (scenario.holders === 'mainnet') await world.fetchHolders();
    return new WorldDriver(world, values);
  }

  run(step: WorldStep): Record<string, unknown> {
    const world = this.world;
    switch (step.do) {
      case 'advance':
      case 'snapshot':
      case 'restore':
        return this.#timeline.run(step);
      case 'holder': {
        const wallet = world.createSyntheticHolder(step.name, step.side, step.amount);
        this.#holders.set(step.name, wallet);
        return { wallet: wallet.toBase58(), side: step.side, amount: step.amount };
      }
      case 'resolve': {
        const result = world.resolve(step.outcome, { signer: step.signer });
        const detail = { resolved: result.ok, programError: result.ok ? undefined : result.error.name };
        if (result.ok !== (step.expect === 'success')) {
          throw new ExpectationFailed(
            `expected resolution to ${step.expect === 'success' ? 'succeed' : 'be refused'}, but the program ${
              result.ok ? 'resolved' : `refused (${detail.programError})`
            }`,
          );
        }
        return detail;
      }
      case 'redeem': {
        const r = world.redeem(this.#holder(step.holder));
        if (r.result && !r.result.ok) throw new FutraError(`the program refused the payout (${r.result.error.name})`);
        return { receiver: r.receiver.toBase58(), burned: r.burned, paid: r.paid, skipped: r.skipped };
      }
      case 'settle': {
        const report = world.settle(step.outcome);
        this.values[step.as ?? `settlement:${step.outcome}`] = report;
        return summariseSettlement(report);
      }
      case 'expectCash': {
        const cash = world.cash(world.payoutReceiver(this.#holder(step.holder)));
        assertBounds(`${step.holder}'s CASH`, cash, step);
        return { cash };
      }
      case 'expectSolvent': {
        const report = world.fork.sandbox(() => world.settle(step.outcome));
        if (report.solvent !== step.solvent) {
          throw new ExpectationFailed(
            `expected the vault to be ${step.solvent ? 'solvent' : 'undercollateralised'} if ${step.outcome} wins: ` +
              `vault ${report.vaultBefore} CASH, owed ${report.owedToWallets} to wallets and ${report.heldByPrograms} to programs`,
          );
        }
        return summariseSettlement(report);
      }
    }
  }

  state(): Record<string, unknown> {
    const s = this.world.state();
    const holders: Record<string, unknown> = {};
    for (const [name, wallet] of this.#holders)
      holders[name] = { wallet: wallet.toBase58(), ...this.world.position(wallet) };
    return {
      market: s.address.toBase58(),
      resolved: s.resolved,
      outcomeBps: s.outcomeBps,
      vaultCash: s.vaultCash,
      yesSupply: s.yesSupply,
      noSupply: s.noSupply,
      holders,
    };
  }

  #holder(ref: string): PublicKey {
    const wallet = this.#holders.get(ref) ?? (isAddress(ref) ? toPublicKey(ref) : undefined);
    if (!wallet) throw new FutraError(`unknown holder "${ref}" (create it with a holder step, or use an address)`);
    return wallet;
  }
}

function summariseSettlement(r: SettlementReport) {
  return {
    outcome: r.outcome,
    resolved: r.resolved,
    solvent: r.solvent,
    vaultBefore: r.vaultBefore,
    owedToWallets: r.owedToWallets,
    heldByPrograms: r.heldByPrograms,
    walletsPaid: r.walletsPaid,
    totalPaid: r.totalPaid,
    refused: r.refused,
  };
}

function assertBounds(what: string, value: number, { min, max }: { min?: number; max?: number }): void {
  if (min !== undefined && value < min) throw new ExpectationFailed(`${what} is ${value}, expected at least ${min}`);
  if (max !== undefined && value > max) throw new ExpectationFailed(`${what} is ${value}, expected at most ${max}`);
}

function summariseSynthetic(fork: Fork): ScenarioReport['synthetic'] {
  const groups = new Map<string, { writes: number; accounts: Set<string> }>();
  for (const write of fork.syntheticWrites()) {
    const group = groups.get(write.kind) ?? { writes: 0, accounts: new Set<string>() };
    group.writes++;
    group.accounts.add(write.address);
    groups.set(write.kind, group);
  }
  return [...groups]
    .map(([kind, g]) => ({ kind, writes: g.writes, accounts: g.accounts.size }))
    .sort((a, b) => a.kind.localeCompare(b.kind));
}

function isoTime(unixSeconds: bigint): string {
  return new Date(Number(unixSeconds) * 1000).toISOString();
}
