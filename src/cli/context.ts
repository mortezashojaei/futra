import { type Command, InvalidArgumentError } from 'commander';
import { isAddress } from '../core/address.js';
import { Fork } from '../core/fork.js';
import { type Io, styler, toJson } from './output.js';

export interface GlobalOptions {
  rpc?: string;
  snapshot?: string;
  json?: boolean;
  verbose?: boolean;
}

/** What every command needs: output, global options, and a fork to work on. */
export class CliContext {
  readonly style: ReturnType<typeof styler>;
  /** Set by commands that complete but report failure (e.g. a failing scenario). */
  exitCode = 0;

  constructor(
    readonly io: Io,
    private readonly program: Command,
  ) {
    this.style = styler(io);
  }

  get options(): GlobalOptions {
    return this.program.opts<GlobalOptions>();
  }

  /** The fork to work on: restored from `--snapshot` when given, otherwise empty (fetches on demand). */
  async fork(): Promise<Fork> {
    const { snapshot, rpc } = this.options;
    return snapshot ? Fork.open(snapshot, { rpcUrl: rpc }) : new Fork({ rpcUrl: rpc });
  }

  /** Print `data` as JSON under `--json`, otherwise run `human`. */
  output(data: unknown, human: () => void): void {
    if (this.options.json) this.io.stdout(toJson(data));
    else human();
  }

  print(text = ''): void {
    this.io.stdout(text);
  }

  /** Progress and notes go to stderr, so stdout stays clean for pipes and `--json`. */
  note(text: string): void {
    if (!this.options.json) this.io.stderr(this.style('dim', text));
  }
}

/** Commander argument parser for an account address (base58, 32 bytes). */
export function parseAddress(value: string): string {
  if (!isAddress(value)) throw new InvalidArgumentError(`expected a base58 Solana address, got "${value}"`);
  return value;
}
