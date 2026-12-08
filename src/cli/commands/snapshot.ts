import type { Command } from 'commander';
import { JupiterPerps } from '../../protocols/jupiter-perps/index.js';
import { World } from '../../protocols/world/index.js';
import { type CliContext, parseAddress } from '../context.js';

export function registerSnapshot(program: Command, cli: CliContext): void {
  const snapshot = program
    .command('snapshot')
    .description('fork a market and save it to a file, for offline and reproducible runs (--snapshot <file>)');

  snapshot
    .command('perps')
    .description('the Jupiter Perps JLP pool')
    .requiredOption('-o, --out <file>', 'snapshot file to write, e.g. jlp.fsnap')
    .action(async (options: { out: string }) => {
      const perps = await JupiterPerps.load(await cli.fork());
      await perps.fork.save(options.out);
      report(cli, options.out, perps.fork.forkSlot, perps.fork.snapshot().accounts.length);
    });

  snapshot
    .command('world')
    .description('a World market with all of its holders')
    .argument('<market>', 'market account', parseAddress)
    .requiredOption('-o, --out <file>', 'snapshot file to write, e.g. world.fsnap')
    .option('--no-holders', 'skip fetching holders (they need getProgramAccounts)')
    .action(async (market: string, options: { out: string; holders: boolean }) => {
      const world = await World.load(await cli.fork(), market);
      if (options.holders) {
        cli.note('fetching holders from mainnet…');
        await world.fetchHolders();
      }
      world.fork.setLabel('world:market', market);
      await world.fork.save(options.out);
      report(cli, options.out, world.fork.forkSlot, world.fork.snapshot().accounts.length);
    });
}

function report(cli: CliContext, file: string, slot: number, accounts: number): void {
  cli.output({ file, slot, accounts }, () => cli.print(`saved ${file} · slot ${slot} · ${accounts} accounts`));
}
