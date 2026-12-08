import type { PublicKey } from '@solana/web3.js';
import { type AddressLike, toPublicKey } from '../core/address.js';
import { FutraError, TransactionFailedError } from '../core/errors.js';
import type { JupiterPerps, Side, Trader } from '../protocols/jupiter-perps/index.js';
import {
  type CrowdSpec,
  type ExitReason,
  entryOpen,
  exitReason,
  type MemberPlan,
  pathTicks,
  planCrowd,
} from './crowd.js';

/**
 * A Jupiter Perps market with people in it. Crowds of traders enter and leave by their rules, a
 * keeper liquidates whatever the program accepts, and the clock and oracle move along price paths.
 * Every open, close and liquidation is a real transaction of the original program, so fees,
 * borrow interest, position limits, liquidation thresholds and the pool's value are its own.
 * The inputs are the crowds' behaviour, the prices, and the traders' synthetic balances.
 */

/** Where a position the keeper watches comes from. */
export type PositionSource = 'crowd' | 'scenario' | 'mainnet';

export type MemberStatus = 'waiting' | 'open' | 'closed' | 'liquidated' | 'refused';

interface Member extends MemberPlan {
  crowd: string;
  status: MemberStatus;
  trader?: Trader;
  position?: PublicKey;
  entryPrice?: number;
  openedAt?: number;
  /** Collateral posted, in USD at the oracle price when posted. */
  costUsd: number;
  /** Proceeds of the close, in USD at the oracle price when received. */
  receivedUsd: number;
  exit?: ExitReason;
  /** The program error that refused the entry. */
  refusal?: string;
}

interface Crowd {
  spec: CrowdSpec;
  members: Member[];
}

interface Watched {
  address: PublicKey;
  source: PositionSource;
  member?: Member;
  liquidated: boolean;
}

export interface CrowdSummary {
  name: string;
  market: string;
  side: Side;
  traders: number;
  waiting: number;
  entered: number;
  open: number;
  closed: Record<ExitReason, number>;
  liquidated: number;
  /** Entries the program refused, by its error name. */
  refused: Record<string, number>;
  /** Size of every position entered, in USD. */
  enteredSizeUsd: number;
  /** Collateral posted, in USD when posted. */
  collateralUsd: number;
  /**
   * Proceeds of closes, plus what closing the positions still open would pay now (computed by the
   * program in a sandbox), minus collateral posted. Liquidated positions return nothing.
   */
  pnlUsd: number;
  /** Open positions the program would not close now, left out of `pnlUsd` (usually 0). */
  unpriced: number;
}

export interface LiquidationEvent {
  time: string;
  address: string;
  source: PositionSource;
  crowd?: string;
  market: string;
  side: Side;
  sizeUsd: number;
  /** Oracle price of the position's market when the keeper liquidated it. */
  price: number;
}

/** What happened in one round of the market: liquidations first, then exits, then entries. */
export interface Activity {
  entered: number;
  refused: number;
  exited: number;
  liquidated: number;
  liquidatedSizeUsd: number;
}

export interface Tick extends Activity {
  time: string;
  /** Seconds since the path started. */
  offset: number;
  price: number;
  /** The pool's value as the program computes it (what JLP is worth in total). */
  poolValueUsd: number;
  /** Fraction of each custody's tokens locked by open positions. */
  utilisation: Record<string, number>;
  /** Watched positions still open, and their combined size. */
  openPositions: number;
  openSizeUsd: number;
}

export interface PathOptions {
  market: string;
  /** Oracle price at the end; the path is a straight line from the current price. */
  to: number;
  /** Duration in seconds. */
  seconds: number;
  /** Seconds between ticks. Default: 24 ticks over the path. */
  every?: number;
}

export interface PathReport {
  market: string;
  from: number;
  to: number;
  seconds: number;
  /** The starting state, then one row per tick. */
  ticks: Tick[];
  entered: number;
  refused: number;
  exited: number;
  liquidated: number;
  liquidatedSizeUsd: number;
  liquidations: LiquidationEvent[];
  /**
   * The pool's value (program-computed) at the start and end. The change mixes the price move of
   * the pool's own tokens with what traders won or lost against it.
   */
  poolValueUsd: { start: number; end: number; change: number };
  peakUtilisation: Record<string, number>;
}

export class PerpsSimulation {
  #crowds = new Map<string, Crowd>();
  #watched = new Map<string, Watched>();
  #liquidations: LiquidationEvent[] = [];

  constructor(readonly perps: JupiterPerps) {}

  /**
   * Remember who holds what, to go back to along with a fork snapshot: the returned function puts
   * the crowds, watched positions and liquidations back as they are now. It can be called again.
   */
  checkpoint(): () => void {
    const saved = copyState({ crowds: this.#crowds, watched: this.#watched, liquidations: this.#liquidations });
    return () => {
      ({ crowds: this.#crowds, watched: this.#watched, liquidations: this.#liquidations } = copyState(saved));
    };
  }

  /**
   * Add a crowd. Traders whose entry is due and whose price condition holds enter now; the rest
   * enter on later rounds (`act`, or the ticks of `path`).
   */
  addCrowd(spec: CrowdSpec): CrowdSummary {
    if (this.#crowds.has(spec.name)) throw new FutraError(`there is already a crowd named "${spec.name}"`);
    const market = this.perps.custody(spec.market);
    if (market.isStable) throw new FutraError(`${market.symbol} is not a perps market`);
    const members = planCrowd(spec, Number(this.perps.fork.now())).map(
      (plan): Member => ({ ...plan, crowd: spec.name, status: 'waiting', costUsd: 0, receivedUsd: 0 }),
    );
    this.#crowds.set(spec.name, { spec: { ...spec, market: market.symbol }, members });
    this.#enter();
    return this.crowd(spec.name, { quote: false });
  }

  /** Let the keeper watch a position (and liquidate it when the program accepts). */
  watch(position: AddressLike, source: PositionSource = 'scenario'): void {
    const address = toPublicKey(position);
    const key = address.toBase58();
    if (!this.#watched.has(key)) this.#watched.set(key, { address, source, liquidated: false });
  }

  /** One round at the current clock and prices: the keeper liquidates, traders exit, then enter. */
  act(): Activity {
    const activity: Activity = { entered: 0, refused: 0, exited: 0, liquidated: 0, liquidatedSizeUsd: 0 };
    for (const event of this.#liquidate()) {
      activity.liquidated++;
      activity.liquidatedSizeUsd += event.sizeUsd;
    }
    activity.exited = this.#exit();
    const { entered, refused } = this.#enter();
    activity.entered = entered;
    activity.refused = refused;
    return activity;
  }

  /**
   * Move one market's oracle price in a straight line over `seconds`, acting at every tick. The
   * clock follows the schedule even though each trade takes a second of fork time.
   */
  path({ market, to, seconds, every = seconds / 24 }: PathOptions): PathReport {
    const perps = this.perps;
    const symbol = perps.custody(market).symbol;
    const from = perps.price(symbol);
    const schedule = pathTicks(from, to, seconds, every);
    const start = Number(perps.fork.now());
    const firstLiquidation = this.#liquidations.length;
    const idle: Activity = { entered: 0, refused: 0, exited: 0, liquidated: 0, liquidatedSizeUsd: 0 };
    const ticks: Tick[] = [this.#tick(symbol, 0, idle)];
    for (const { offset, price } of schedule) {
      const behind = start + offset - Number(perps.fork.now());
      if (behind > 0) perps.advance(behind);
      perps.setPrice(symbol, price);
      ticks.push(this.#tick(symbol, offset, this.act()));
    }

    const sum = (field: keyof Activity) => ticks.reduce((total, t) => total + t[field], 0);
    const peakUtilisation: Record<string, number> = {};
    for (const tick of ticks) {
      for (const [token, value] of Object.entries(tick.utilisation)) {
        peakUtilisation[token] = Math.max(peakUtilisation[token] ?? 0, value);
      }
    }
    const first = ticks[0] as Tick;
    const last = ticks[ticks.length - 1] as Tick;
    return {
      market: symbol,
      from,
      to,
      seconds,
      ticks,
      entered: sum('entered'),
      refused: sum('refused'),
      exited: sum('exited'),
      liquidated: sum('liquidated'),
      liquidatedSizeUsd: sum('liquidatedSizeUsd'),
      liquidations: this.#liquidations.slice(firstLiquidation),
      poolValueUsd: {
        start: first.poolValueUsd,
        end: last.poolValueUsd,
        change: last.poolValueUsd - first.poolValueUsd,
      },
      peakUtilisation,
    };
  }

  crowds(): CrowdSummary[] {
    return [...this.#crowds.keys()].map((name) => this.crowd(name));
  }

  /**
   * A crowd's state. `quote: false` skips pricing open positions (pnlUsd then counts them at
   * their collateral), which costs one sandboxed close per open position.
   */
  crowd(name: string, { quote = true }: { quote?: boolean } = {}): CrowdSummary {
    const crowd = this.#crowds.get(name);
    if (!crowd) throw new FutraError(`no crowd named "${name}"`);
    const { spec, members } = crowd;
    const count = (status: MemberStatus) => members.filter((m) => m.status === status).length;
    const closed: Record<ExitReason, number> = { takeProfit: 0, stopLoss: 0, time: 0 };
    const refused: Record<string, number> = {};
    let enteredSizeUsd = 0;
    let collateralUsd = 0;
    let pnlUsd = 0;
    let unpriced = 0;
    for (const m of members) {
      if (m.exit) closed[m.exit]++;
      if (m.refusal) refused[m.refusal] = (refused[m.refusal] ?? 0) + 1;
      if (m.status === 'waiting' || m.status === 'refused') continue;
      enteredSizeUsd += m.sizeUsd;
      collateralUsd += m.costUsd;
      const valueUsd = m.status === 'open' ? (quote ? this.#closeValue(m) : m.costUsd) : m.receivedUsd;
      if (valueUsd === null) unpriced++;
      else pnlUsd += valueUsd - m.costUsd;
    }
    return {
      name,
      market: spec.market,
      side: spec.side,
      traders: members.length,
      waiting: count('waiting'),
      entered: members.length - count('waiting') - count('refused'),
      open: count('open'),
      closed,
      liquidated: count('liquidated'),
      refused,
      enteredSizeUsd,
      collateralUsd,
      pnlUsd,
      unpriced,
    };
  }

  /** What closing a member's open position would pay now, or null if the program refuses. */
  #closeValue(m: Member): number | null {
    try {
      return this.perps.closeQuote(m.position as PublicKey).receivedUsd;
    } catch (error) {
      if (error instanceof TransactionFailedError) return null;
      throw error;
    }
  }

  /** Every liquidation so far, in order. */
  liquidations(): LiquidationEvent[] {
    return [...this.#liquidations];
  }

  /** Watched positions by source: how many, and how many the keeper liquidated. */
  watched(): Record<PositionSource, { positions: number; liquidated: number }> {
    const result = {
      crowd: { positions: 0, liquidated: 0 },
      scenario: { positions: 0, liquidated: 0 },
      mainnet: { positions: 0, liquidated: 0 },
    };
    for (const w of this.#watched.values()) {
      result[w.source].positions++;
      if (w.liquidated) result[w.source].liquidated++;
    }
    return result;
  }

  /** The pool's value (program-computed) and each custody's utilisation. */
  pool(): { valueUsd: number; utilisation: Record<string, number> } {
    return { valueUsd: this.perps.poolValueUsd(), utilisation: this.#utilisation() };
  }

  // ------------------------------------------------------------------ rounds

  #liquidate(): LiquidationEvent[] {
    const perps = this.perps;
    const events: LiquidationEvent[] = [];
    for (const w of this.#watched.values()) {
      if (w.liquidated) continue;
      const before = perps.position(w.address);
      if (!before.open) continue;
      if (!perps.liquidate(w.address).ok) continue;
      w.liquidated = true;
      if (w.member) w.member.status = 'liquidated';
      const event: LiquidationEvent = {
        time: isoTime(perps.fork.now()),
        address: w.address.toBase58(),
        source: w.source,
        crowd: w.member?.crowd,
        market: before.market,
        side: before.side,
        sizeUsd: before.sizeUsd,
        price: perps.price(before.market),
      };
      events.push(event);
      this.#liquidations.push(event);
    }
    return events;
  }

  #exit(): number {
    const perps = this.perps;
    let exited = 0;
    for (const { spec, members } of this.#crowds.values()) {
      for (const m of members) {
        if (m.status !== 'open' || !m.position || !m.trader) continue;
        const now = Number(perps.fork.now());
        const reason = exitReason(
          spec.exit,
          { side: spec.side, entryPrice: m.entryPrice ?? 0, heldSeconds: now - (m.openedAt ?? now) },
          perps.price(spec.market),
        );
        if (!reason) continue;
        try {
          const { received, receivedToken } = perps.closePosition(m.trader, m.position);
          const custody = perps.custody(receivedToken);
          m.receivedUsd = received * (custody.isStable ? 1 : perps.price(receivedToken));
          m.status = 'closed';
          m.exit = reason;
          exited++;
        } catch (error) {
          // The program refused the close (for example a stale request); the trader keeps holding.
          if (!(error instanceof TransactionFailedError)) throw error;
        }
      }
    }
    return exited;
  }

  #enter(): { entered: number; refused: number } {
    const perps = this.perps;
    let entered = 0;
    let refused = 0;
    for (const { spec, members } of this.#crowds.values()) {
      for (const m of members) {
        if (m.status !== 'waiting' || Number(perps.fork.now()) < m.enterAt) continue;
        const price = perps.price(spec.market);
        if (!entryOpen(spec.enter, price)) continue;
        const long = spec.side === 'long';
        const collateralToken = long ? spec.market : (spec.collateralToken ?? 'USDC');
        const collateralUsd = m.sizeUsd / m.leverage;
        const collateral = long ? collateralUsd / price : collateralUsd;
        m.trader = perps.createTrader(`${spec.name}#${m.index}`, { [collateralToken]: collateral });
        try {
          const { position } = perps.openPosition(m.trader, {
            market: spec.market,
            side: spec.side,
            sizeUsd: m.sizeUsd,
            collateral,
            collateralToken: long ? undefined : collateralToken,
          });
          const state = perps.position(position);
          Object.assign(m, {
            status: 'open',
            position,
            entryPrice: state.entryPrice,
            openedAt: Number(perps.fork.now()),
            costUsd: collateralUsd,
          });
          this.#watched.set(position.toBase58(), { address: position, source: 'crowd', member: m, liquidated: false });
          entered++;
        } catch (error) {
          if (!(error instanceof TransactionFailedError)) throw error;
          m.status = 'refused';
          m.refusal = error.result.error.name ?? 'unknown';
          refused++;
        }
      }
    }
    return { entered, refused };
  }

  #tick(market: string, offset: number, activity: Activity): Tick {
    let openPositions = 0;
    let openSizeUsd = 0;
    for (const w of this.#watched.values()) {
      const p = this.perps.position(w.address);
      if (!p.open) continue;
      openPositions++;
      openSizeUsd += p.sizeUsd;
    }
    return {
      time: isoTime(this.perps.fork.now()),
      offset,
      price: this.perps.price(market),
      ...activity,
      poolValueUsd: this.perps.poolValueUsd(),
      utilisation: this.#utilisation(),
      openPositions,
      openSizeUsd,
    };
  }

  #utilisation(): Record<string, number> {
    const result: Record<string, number> = {};
    for (const c of this.perps.custodies()) result[c.symbol] = this.perps.utilisation(c.symbol);
    return result;
  }
}

interface State {
  crowds: Map<string, Crowd>;
  watched: Map<string, Watched>;
  liquidations: LiquidationEvent[];
}

/** A copy that shares nothing mutable with `state` (traders and addresses are immutable). */
function copyState(state: State): State {
  const copies = new Map<Member, Member>();
  const copy = (m: Member) => {
    const c = { ...m };
    copies.set(m, c);
    return c;
  };
  return {
    crowds: new Map([...state.crowds].map(([name, c]) => [name, { spec: c.spec, members: c.members.map(copy) }])),
    watched: new Map([...state.watched].map(([key, w]) => [key, { ...w, member: w.member && copies.get(w.member) }])),
    liquidations: [...state.liquidations],
  };
}

function isoTime(unixSeconds: bigint): string {
  return new Date(Number(unixSeconds) * 1000).toISOString();
}
