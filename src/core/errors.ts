import type { FailedTransaction } from './transaction.js';

/** Base class of every error Futra throws on purpose. */
export class FutraError extends Error {
  override name = 'FutraError';
}

/** An account the operation needs is not in the fork (fetch it first, or check the address). */
export class AccountNotFoundError extends FutraError {
  override name = 'AccountNotFoundError';
  constructor(
    readonly address: string,
    hint?: string,
  ) {
    super(`account ${address} is not in the fork${hint ? `: ${hint}` : ''}`);
  }
}

/** A transaction was rejected by the runtime or by a program. */
export class TransactionFailedError extends FutraError {
  override name = 'TransactionFailedError';
  constructor(
    readonly result: FailedTransaction,
    context?: string,
  ) {
    const what = result.error.name ?? result.error.message;
    super(`${context ? `${context}: ` : ''}transaction failed (${what})`);
  }
}

/** A behaviour of the protocol that Futra does not model yet. */
export class UnsupportedError extends FutraError {
  override name = 'UnsupportedError';
}

/** A failure reported by the runtime, decoded to the failing program's error when possible. */
export interface ProgramError {
  /** Program that failed, from the runtime logs. */
  programId?: string;
  /** Custom program error number (Anchor errors start at 6000). */
  code?: number;
  /** Error name, e.g. `InvalidKeeper`, from Anchor's log line or a registered IDL. */
  name?: string;
  message: string;
  /** Index of the failing instruction within the instructions you passed. */
  instruction?: number;
}

export interface IdlErrorEntry {
  code: number;
  name: string;
  msg?: string;
}

const ANCHOR_ERROR = /Error Code: (\w+)\. Error Number: (\d+)\. Error Message: (.*?)\.?$/;
const PROGRAM_FAILED = /^Program (\w{32,44}) failed: /;
const CUSTOM_CODE = /Custom\((\d+)\)/;

/**
 * Turns a raw runtime error plus logs into a `ProgramError`. Error codes are looked up per
 * program, since different programs reuse the same numbers.
 */
export class ProgramErrorDecoder {
  readonly #byProgram = new Map<string, Map<number, IdlErrorEntry>>();

  register(programId: string, errors: readonly IdlErrorEntry[]): void {
    const table = this.#byProgram.get(programId) ?? new Map<number, IdlErrorEntry>();
    for (const e of errors) table.set(e.code, e);
    this.#byProgram.set(programId, table);
  }

  /**
   * @param raw the runtime's error value
   * @param logs transaction logs
   * @param instructionOffset instructions Futra prepended (they are not counted in the result)
   */
  decode(raw: unknown, logs: readonly string[], instructionOffset = 0): ProgramError {
    const { code, instruction, message } = describeRaw(raw);
    const programId = lastMatch(logs, PROGRAM_FAILED)?.[1];
    const index = instruction === undefined ? undefined : instruction - instructionOffset;
    const anchor = lastMatch(logs, ANCHOR_ERROR);
    if (anchor) {
      return { programId, code: Number(anchor[2]), name: anchor[1], message: anchor[3] ?? '', instruction: index };
    }
    if (code !== undefined) {
      const known = programId ? this.#byProgram.get(programId)?.get(code) : undefined;
      return {
        programId,
        code,
        name: known?.name,
        message: known?.msg ?? `custom program error ${code}`,
        instruction: index,
      };
    }
    return { programId, name: runtimeErrorName(message), message, instruction: index };
  }
}

function lastMatch(logs: readonly string[], pattern: RegExp): RegExpExecArray | undefined {
  for (let i = logs.length - 1; i >= 0; i--) {
    const m = pattern.exec(logs[i] ?? '');
    if (m) return m;
  }
  return undefined;
}

/** `TransactionErrorInsufficientFundsForRent { .. }` -> `InsufficientFundsForRent`. */
function runtimeErrorName(message: string): string | undefined {
  return /^(?:TransactionError|InstructionError)?(\w+)/.exec(message)?.[1];
}

/** LiteSVM errors expose `index()`/`err()` on instruction errors; fall back to their string form. */
function describeRaw(raw: unknown): { code?: number; instruction?: number; message: string } {
  const message = String((raw as { toString?: () => string } | null)?.toString?.() ?? raw);
  const e = raw as { index?: number | (() => number); err?: () => unknown } | null;
  let instruction: number | undefined;
  if (typeof e?.index === 'function') instruction = e.index();
  else if (typeof e?.index === 'number') instruction = e.index;
  const inner = typeof e?.err === 'function' ? (e.err() as { code?: unknown }) : undefined;
  let code = typeof inner?.code === 'number' ? inner.code : undefined;
  const parsed = CUSTOM_CODE.exec(message);
  if (code === undefined && parsed) code = Number(parsed[1]);
  if (instruction === undefined) {
    const idx = /InstructionError\((\d+)/.exec(message);
    if (idx) instruction = Number(idx[1]);
  }
  return { code, instruction, message };
}
