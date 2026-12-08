import { FutraError } from '../core/errors.js';
import { makerRefusal, type OutcomeSide, type WorldMaker, type WorldTrader } from '../protocols/world/index.js';
import {
  type CrowdRules,
  type ExitReason,
  entryOpen,
  exitReason,
  type MemberPlan,
  pathTicks,
  planCrowd,
} from './crowd.js';

/**
 * A World prediction market with people in it. Crowds buy YES or NO from World's market maker as
 * the maker's fair price moves, and sell back by their rules. Every trade is a real transaction of
 * the maker's program, which mints or burns complete sets through World's own program: fills, price
 * impact, and the trades the maker refuses are theirs. The inputs are the crowds' behaviour, the
 * fair price, and the traders' synthetic CASH. Resolution and payouts are `World.settle`.
 */

/** A crowd on a World market. Entry conditions and exits refer to the price of the side held. */
export interface WorldCrowdSpec extends Omit<CrowdRules, 'leverage'> {
  side: OutcomeSide;
}

export type WorldMemberStatus = 'waiting' | 'holding' | 'sold' | 'refused';

interface Member extends MemberPlan {
  crowd: string;
  status: WorldMemberStatus;
  trader?: WorldTrader;
  /** Average price paid per token. */
  entryPrice?: number;
  enteredAt?: number;
  /** CASH funded, and so staked. */
  stake: number;
  exit?: ExitReason;
  /** Why the maker refused the entry. */
  refusal?: string;
  /** Why the maker refused the last exit attempt (the trader keeps holding). */
  exitRefusal?: string;
}

interface Crowd {
  spec: WorldCrowdSpec;
  members: Member[];
}

export interface WorldCrowdSummary {
  name: string;
  side: OutcomeSide;
  traders: number;
  waiting: number;
  entered: number;
  holding: number;
  /** Positions sold back to the maker, by the rule that triggered. */
  sold: Record<ExitReason, number>;
  /** Entries the programs refused, by reason. */
  refused: Record<string, number>;
  /** Traders whose exit the programs refused, by reason; they keep holding. */
  exitRefused: Record<string, number>;
  /** CASH staked by traders who entered. */
  stakedUsd: number;
  /** Outcome tokens still held. */
  tokens: number;
  /**
   * CASH now, plus what selling held tokens would pay now (computed by the maker's program in a
   * sandbox; nothing if it refuses, or after resolution, when payouts are already CASH), minus stakes.
   */
  pnlUsd: number;
}

export interface WorldActivity {
  entered: number;
  refused: number;
  sold: number;
  exitRefused: number;
}

export interface WorldTick extends WorldActivity {
  time: string;
  offset: number;
  /** The maker's fair price of YES. */
  fairPrice: number;
  /** What a 1-CASH buy of YES pays per token, and a 1-token sell receives: the program's quotes; null if refused. */
  askYes: number | null;
  bidYes: number | null;
  yesSupply: number;
  noSupply: number;
  vaultCash: number;
  /** The maker's outcome tokens in this market. */
  makerYes: number;
  makerNo: number;
}

export interface MakerExposure {
  /** Change in the maker's CASH since the simulation started (its CASH is shared across markets). */
  cashChange: number;
  yesChange: number;
  noChange: number;
  /** What the maker made in this market if YES wins: CASH change plus its YES (each pays 1), and if NO wins. */
  pnlIfYes: number;
  pnlIfNo: number;
}

export interface WorldPathReport {
  from: number;
  to: number;
  seconds: number;
  ticks: WorldTick[];
  entered: number;
  refused: number;
  sold: number;
  exitRefused: number;
  maker: MakerExposure;
}

export class WorldSimulation {
  #crowds = new Map<string, Crowd>();
  readonly #start: { cash: number; YES: number; NO: number };

  constructor(readonly maker: WorldMaker) {
    this.#start = maker.inventory();
  }

  get fork() {
    return this.maker.fork;
  }

  /**
   * Remember who holds what, to go back to along with a fork snapshot: the returned function puts
   * the crowds back as they are now. It can be called again.
   */
  checkpoint(): () => void {
    const saved = copyCrowds(this.#crowds);
    return () => {
      this.#crowds = copyCrowds(saved);
    };
  }

  /** Add a crowd; traders whose entry is due and whose condition holds buy now. */
  addCrowd(spec: WorldCrowdSpec): WorldCrowdSummary {
    if (this.#crowds.has(spec.name)) throw new FutraError(`there is already a crowd named "${spec.name}"`);
    const members = planCrowd(spec, Number(this.fork.now())).map(
      (plan): Member => ({ ...plan, crowd: spec.name, status: 'waiting', stake: 0 }),
    );
    this.#crowds.set(spec.name, { spec, members });
    this.#enter();
    return this.crowd(spec.name, { quote: false });
  }

  /** One round at the current clock and price: traders sell by their rules, then buy. */
  act(): WorldActivity {
    const { sold, exitRefused } = this.#exit();
    const { entered, refused } = this.#enter();
    return { entered, refused, sold, exitRefused };
  }

  /** Move the maker's fair price of YES in a straight line over `seconds`, acting at every tick. */
  path({ to, seconds, every = seconds / 24 }: { to: number; seconds: number; every?: number }): WorldPathReport {
    const from = this.maker.fairPrice();
    const schedule = pathTicks(from, to, seconds, every);
    const start = Number(this.fork.now());
    const idle: WorldActivity = { entered: 0, refused: 0, sold: 0, exitRefused: 0 };
    const ticks: WorldTick[] = [this.#tick(0, idle)];
    for (const { offset, price } of schedule) {
      const behind = start + offset - Number(this.fork.now());
      if (behind > 0) this.fork.advance(behind);
      this.maker.setFairPrice(price);
      ticks.push(this.#tick(offset, this.act()));
    }
    const sum = (field: keyof WorldActivity) => ticks.reduce((total, t) => total + t[field], 0);
    return {
      from,
      to,
      seconds,
      ticks,
      entered: sum('entered'),
      refused: sum('refused'),
      sold: sum('sold'),
      exitRefused: sum('exitRefused'),
      maker: this.makerExposure(),
    };
  }

  /** The maker's position in this market since the simulation started, and what it makes under each outcome. */
  makerExposure(): MakerExposure {
    const now = this.maker.inventory();
    const cashChange = now.cash - this.#start.cash;
    const yesChange = now.YES - this.#start.YES;
    const noChange = now.NO - this.#start.NO;
    return { cashChange, yesChange, noChange, pnlIfYes: cashChange + yesChange, pnlIfNo: cashChange + noChange };
  }

  crowds(): WorldCrowdSummary[] {
    return [...this.#crowds.keys()].map((name) => this.crowd(name));
  }

  crowd(name: string, { quote = true }: { quote?: boolean } = {}): WorldCrowdSummary {
    const crowd = this.#crowds.get(name);
    if (!crowd) throw new FutraError(`no crowd named "${name}"`);
    const { spec, members } = crowd;
    const resolved = this.maker.world.state().resolved;
    const count = (status: WorldMemberStatus) => members.filter((m) => m.status === status).length;
    const sold: Record<ExitReason, number> = { takeProfit: 0, stopLoss: 0, time: 0 };
    const refused: Record<string, number> = {};
    const exitRefused: Record<string, number> = {};
    let stakedUsd = 0;
    let tokens = 0;
    let pnlUsd = 0;
    for (const m of members) {
      if (m.exit) sold[m.exit]++;
      if (m.refusal) refused[m.refusal] = (refused[m.refusal] ?? 0) + 1;
      if (m.exitRefusal && m.status === 'holding') exitRefused[m.exitRefusal] = (exitRefused[m.exitRefusal] ?? 0) + 1;
      if (!m.trader || m.status === 'waiting' || m.status === 'refused') continue;
      stakedUsd += m.stake;
      const balances = this.maker.balances(m.trader);
      const held = balances[spec.side];
      tokens += held;
      const heldValue = !resolved && quote && held > 0 ? (this.maker.quote(spec.side, 'sell', held) ?? 0) * held : 0;
      pnlUsd += balances.cash + heldValue - m.stake;
    }
    return {
      name,
      side: spec.side,
      traders: members.length,
      waiting: count('waiting'),
      entered: members.length - count('waiting') - count('refused'),
      holding: count('holding'),
      sold,
      refused,
      exitRefused,
      stakedUsd,
      tokens,
      pnlUsd,
    };
  }

  // ------------------------------------------------------------------ rounds

  /** The fair price of the side a crowd holds. */
  #price(side: OutcomeSide): number {
    const yes = this.maker.fairPrice();
    return side === 'YES' ? yes : 1 - yes;
  }

  #exit(): { sold: number; exitRefused: number } {
    let sold = 0;
    let exitRefused = 0;
    for (const { spec, members } of this.#crowds.values()) {
      for (const m of members) {
        if (m.status !== 'holding' || !m.trader) continue;
        const now = Number(this.fork.now());
        const reason = exitReason(
          spec.exit,
          { side: 'long', entryPrice: m.entryPrice ?? 0, heldSeconds: now - (m.enteredAt ?? now) },
          this.#price(spec.side),
        );
        if (!reason) continue;
        const held = this.maker.balances(m.trader)[spec.side];
        if (held <= 0) continue; // paid out at resolution
        const trade = this.maker.sell(m.trader, spec.side, held);
        const refusal = makerRefusal(trade.result);
        if (refusal) {
          if (!m.exitRefusal) exitRefused++;
          m.exitRefusal = refusal;
          continue;
        }
        m.status = 'sold';
        m.exit = reason;
        m.exitRefusal = undefined;
        sold++;
      }
    }
    return { sold, exitRefused };
  }

  #enter(): { entered: number; refused: number } {
    let entered = 0;
    let refused = 0;
    for (const { spec, members } of this.#crowds.values()) {
      for (const m of members) {
        if (m.status !== 'waiting' || Number(this.fork.now()) < m.enterAt) continue;
        if (!entryOpen(spec.enter, this.#price(spec.side))) continue;
        m.trader = this.maker.createTrader(`${spec.name}#${m.index}`, m.sizeUsd);
        m.stake = m.sizeUsd;
        const trade = this.maker.buy(m.trader, spec.side, m.sizeUsd);
        const refusal = makerRefusal(trade.result) ?? (trade.tokens > 0 ? null : 'nothing filled');
        if (refusal) {
          m.status = 'refused';
          m.refusal = refusal;
          refused++;
          continue;
        }
        m.status = 'holding';
        m.entryPrice = Math.abs(trade.cash / trade.tokens);
        m.enteredAt = Number(this.fork.now());
        entered++;
      }
    }
    return { entered, refused };
  }

  #tick(offset: number, activity: WorldActivity): WorldTick {
    const state = this.maker.world.state();
    const inventory = this.maker.inventory();
    return {
      time: new Date(Number(this.fork.now()) * 1000).toISOString(),
      offset,
      fairPrice: this.maker.fairPrice(),
      askYes: this.maker.quote('YES', 'buy', 1),
      bidYes: this.maker.quote('YES', 'sell', 1),
      ...activity,
      yesSupply: state.yesSupply,
      noSupply: state.noSupply,
      vaultCash: state.vaultCash,
      makerYes: inventory.YES,
      makerNo: inventory.NO,
    };
  }
}

/** A copy that shares nothing mutable with `crowds` (traders are immutable). */
function copyCrowds(crowds: Map<string, Crowd>): Map<string, Crowd> {
  return new Map([...crowds].map(([name, c]) => [name, { spec: c.spec, members: c.members.map((m) => ({ ...m })) }]));
}
