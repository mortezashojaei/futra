import { describe, expect, it } from 'vitest';
import { Keypair, PublicKey } from '@solana/web3.js';
import { createTransferInstruction, getAssociatedTokenAddressSync, MINT_SIZE, MintLayout, TOKEN_PROGRAM_ID } from '@solana/spl-token';
import { Fork, applyChange, parseDuration, syntheticPath, encodeSnapshot, decodeSnapshot } from '../src/index.js';
import { ErrorRegistry } from '../src/core/errors.js';

// These tests need no network: they use the SPL Token program that LiteSVM ships with.

async function forkWithMint() {
  const fork = await Fork.create();
  const mint = fork.keypair('test-mint').publicKey;
  const data = Buffer.alloc(MINT_SIZE);
  MintLayout.encode({ mintAuthorityOption: 0, mintAuthority: PublicKey.default, supply: 10n ** 12n, decimals: 6, isInitialized: true, freezeAuthorityOption: 0, freezeAuthority: PublicKey.default }, data);
  fork.setAccount(mint, { data, owner: TOKEN_PROGRAM_ID }, 'test mint');
  return { fork, mint };
}

describe('Fork', () => {
  it('derives deterministic keypairs from labels', async () => {
    const fork = await Fork.create();
    expect(fork.keypair('alice').publicKey.equals(fork.keypair('alice').publicKey)).toBe(true);
    expect(fork.keypair('alice').publicKey.equals(fork.keypair('bob').publicKey)).toBe(false);
  });

  it('executes real token transfers and tracks provenance', async () => {
    const { fork, mint } = await forkWithMint();
    const alice = fork.keypair('alice');
    const bob = fork.keypair('bob');
    const a = fork.setTokenBalance(alice.publicKey, mint, 1_000_000n);
    const b = fork.setTokenBalance(bob.publicKey, mint, 0n);
    expect(fork.provenance.get(a.toBase58())).toMatchObject({ kind: 'synthetic' });

    const r = fork.send([createTransferInstruction(a, b, alice.publicKey, 250_000n)], { signers: [alice] });
    expect(r.ok).toBe(true);
    expect(fork.tokenBalance(a)).toBe(750_000n);
    expect(fork.tokenBalance(b)).toBe(250_000n);
    expect(fork.provenance.get(a.toBase58())).toEqual({ kind: 'program' });
    // ...but the synthetic funding stays on the record after a program spent it, and survives snapshots
    expect(fork.syntheticInputs().some((s) => s.key === a.toBase58() && /token balance/.test(s.reason))).toBe(true);
    const f2 = await Fork.create();
    f2.restore(decodeSnapshot(encodeSnapshot(fork.snapshot())));
    expect(f2.syntheticInputs()).toEqual(fork.syntheticInputs());
  });

  it('impersonates a signer without its private key, and the program still checks authority', async () => {
    const { fork, mint } = await forkWithMint();
    const owner = Keypair.generate().publicKey; // no private key used anywhere below
    const src = fork.setTokenBalance(owner, mint, 100n);
    const dst = fork.setTokenBalance(fork.keypair('x').publicKey, mint, 0n);
    expect(fork.send([createTransferInstruction(src, dst, owner, 40n)], { impersonate: [owner] }).ok).toBe(true);
    // Impersonating someone who is not the owner still fails inside the token program.
    const stranger = Keypair.generate().publicKey;
    const r = fork.send([createTransferInstruction(src, dst, stranger, 1n)], { impersonate: [stranger], allowFailure: true });
    expect(r.ok).toBe(false);
    expect(fork.tokenBalance(src)).toBe(60n);
  });

  it('snapshots and restores state exactly, including the clock', async () => {
    const { fork, mint } = await forkWithMint();
    const alice = fork.keypair('alice');
    const a = fork.setTokenBalance(alice.publicKey, mint, 500n);
    fork.setClock({ unixTimestamp: 1_800_000_000n, slot: 100n });
    const snap = fork.snapshot();
    const hash = fork.stateHash();

    fork.setTokenBalance(alice.publicKey, mint, 1n);
    fork.advance(3600);
    expect(fork.stateHash()).not.toBe(hash);

    fork.restore(decodeSnapshot(encodeSnapshot(snap)));
    expect(fork.tokenBalance(a)).toBe(500n);
    expect(fork.now()).toBe(1_800_000_000n);
    expect(fork.stateHash()).toBe(hash);
  });

  it('advances slot together with time', async () => {
    const fork = await Fork.create();
    fork.setClock({ unixTimestamp: 1000n, slot: 10n });
    fork.advance(4);
    expect(fork.now()).toBe(1004n);
    expect(fork.slot()).toBe(20n);
    expect(() => fork.advance(-1)).toThrow();
  });

  it('rolls back what-if changes', async () => {
    const { fork, mint } = await forkWithMint();
    const a = fork.setTokenBalance(fork.keypair('a').publicKey, mint, 7n);
    const seen = fork.withRollback([a], () => {
      fork.setTokenBalance(fork.keypair('a').publicKey, mint, 99n);
      return fork.tokenBalance(a);
    });
    expect(seen).toBe(99n);
    expect(fork.tokenBalance(a)).toBe(7n);
  });
});

describe('helpers', () => {
  it('parses price changes', () => {
    expect(applyChange(100, '+5%')).toBeCloseTo(105);
    expect(applyChange(100, '-12.5%')).toBeCloseTo(87.5);
    expect(applyChange(100, '+3')).toBe(103);
    expect(() => applyChange(100, '5%')).toThrow();
  });

  it('parses durations', () => {
    expect(parseDuration('90s')).toBe(90);
    expect(parseDuration('15m')).toBe(900);
    expect(parseDuration('2d')).toBe(172800);
    expect(parseDuration(42)).toBe(42);
  });

  it('generates the same synthetic path for the same seed', () => {
    const a = syntheticPath({ start: 100, bars: 50, seed: 3 });
    expect(syntheticPath({ start: 100, bars: 50, seed: 3 })).toEqual(a);
    expect(syntheticPath({ start: 100, bars: 50, seed: 4 })).not.toEqual(a);
  });

  it('decodes Anchor errors from logs', () => {
    const reg = new ErrorRegistry();
    const e = reg.decode('InstructionError(1, Custom(6034))', [
      'Program log: AnchorError thrown in programs/perpetuals/src/instructions/increase_position4.rs:132. Error Code: InvalidKeeper. Error Number: 6034. Error Message: Invalid Keeper.',
    ]);
    expect(e).toMatchObject({ code: 6034, name: 'InvalidKeeper' });
    reg.register([{ code: 6009, name: 'InvalidPositionState', msg: 'Invalid position state' }]);
    expect(reg.decode('InstructionError(1, Custom(6009))', [])).toMatchObject({ code: 6009, name: 'InvalidPositionState' });
  });
});
