import { createTransferInstruction, MINT_SIZE, MintLayout, TOKEN_PROGRAM_ID } from '@solana/spl-token';
import { Keypair, PublicKey } from '@solana/web3.js';
import { describe, expect, it } from 'vitest';
import { decodeSnapshot, encodeSnapshot, Fork, TransactionFailedError } from '../../src/index.js';

// Offline: these use the SPL Token and ATA programs that ship with LiteSVM.

function forkWithMint(supply = 0n) {
  const fork = new Fork();
  const mint = fork.wallet('test-mint').publicKey;
  const data = Buffer.alloc(MINT_SIZE);
  MintLayout.encode(
    {
      mintAuthorityOption: 0,
      mintAuthority: PublicKey.default,
      supply,
      decimals: 6,
      isInitialized: true,
      freezeAuthorityOption: 0,
      freezeAuthority: PublicKey.default,
    },
    data,
  );
  fork.setAccount(mint, { data, owner: TOKEN_PROGRAM_ID }, { kind: 'test-mint' });
  return { fork, mint };
}

const supplyOf = (fork: Fork, mint: PublicKey) => fork.requireAccount(mint).data.readBigUInt64LE(36);

describe('Fork', () => {
  it('derives the same wallet from the same label', () => {
    const fork = new Fork();
    expect(fork.wallet('alice').publicKey.equals(fork.wallet('alice').publicKey)).toBe(true);
    expect(fork.wallet('alice').publicKey.equals(fork.wallet('bob').publicKey)).toBe(false);
  });

  it('creates token accounts with the real ATA program and keeps mint supply consistent', () => {
    const { fork, mint } = forkWithMint(1_000n);
    const alice = fork.wallet('alice').publicKey;
    const ata = fork.setTokenBalance(alice, mint, 250n);
    expect(fork.tokenBalance(ata)).toBe(250n);
    expect(supplyOf(fork, mint)).toBe(1_250n);
    fork.setTokenBalance(alice, mint, 100n);
    expect(supplyOf(fork, mint)).toBe(1_100n);
    expect(fork.syntheticWrites().map((w) => w.kind)).toEqual([
      'test-mint',
      'token-balance',
      'mint-supply',
      'token-balance',
      'mint-supply',
    ]);
  });

  it('executes real transfers and records provenance without losing the synthetic log', () => {
    const { fork, mint } = forkWithMint();
    const alice = fork.wallet('alice');
    const a = fork.setTokenBalance(alice.publicKey, mint, 1_000_000n);
    const b = fork.setTokenBalance(fork.wallet('bob').publicKey, mint, 0n);
    expect(fork.provenanceOf(a)).toMatchObject({ kind: 'synthetic' });

    const result = fork.send([createTransferInstruction(a, b, alice.publicKey, 250_000n)], { signers: [alice] });
    expect(result.ok).toBe(true);
    expect(fork.tokenBalance(a)).toBe(750_000n);
    expect(fork.tokenBalance(b)).toBe(250_000n);
    expect(fork.provenanceOf(a)).toEqual({ kind: 'executed' });
    expect(fork.syntheticWrites().some((w) => w.address === a.toBase58() && w.kind === 'token-balance')).toBe(true);
  });

  it('impersonates signers, while programs still enforce their own authority checks', () => {
    const { fork, mint } = forkWithMint();
    const owner = Keypair.generate().publicKey;
    const source = fork.setTokenBalance(owner, mint, 100n);
    const target = fork.setTokenBalance(fork.wallet('x').publicKey, mint, 0n);
    fork.send([createTransferInstruction(source, target, owner, 40n)], { impersonate: [owner] });
    expect(fork.impersonations()).toEqual([{ address: owner.toBase58(), transactions: 1 }]);

    const stranger = Keypair.generate().publicKey;
    const refused = fork.send([createTransferInstruction(source, target, stranger, 1n)], {
      impersonate: [stranger],
      allowFailure: true,
    });
    expect(refused.ok).toBe(false);
    expect(() =>
      fork.send([createTransferInstruction(source, target, stranger, 1n)], { impersonate: [stranger] }),
    ).toThrow(TransactionFailedError);
    expect(fork.tokenBalance(source)).toBe(60n);
    expect(fork.impersonations()).toHaveLength(1);
  });

  it('reports the failing instruction index without the prepended compute-budget instruction', () => {
    const { fork, mint } = forkWithMint();
    const owner = Keypair.generate().publicKey;
    const source = fork.setTokenBalance(owner, mint, 1n);
    const result = fork.send([createTransferInstruction(source, source, owner, 5n)], {
      impersonate: [owner],
      allowFailure: true,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.instruction).toBe(0);
      expect(result.error.programId).toBe(TOKEN_PROGRAM_ID.toBase58());
    }
  });

  it('round-trips snapshots exactly, including clock, logs and labels', () => {
    const { fork, mint } = forkWithMint();
    const ata = fork.setTokenBalance(fork.wallet('alice').publicKey, mint, 500n);
    fork.setClock({ unixTimestamp: 1_800_000_000n, slot: 100n });
    fork.setLabel('market', 'test');
    const snapshot = fork.snapshot();
    const hash = fork.stateHash();

    fork.setTokenBalance(fork.wallet('alice').publicKey, mint, 1n);
    fork.advance(3600);
    expect(fork.stateHash()).not.toBe(hash);

    const restored = Fork.fromSnapshot(decodeSnapshot(encodeSnapshot(snapshot)));
    expect(restored.tokenBalance(ata)).toBe(500n);
    expect(restored.now()).toBe(1_800_000_000n);
    expect(restored.label('market')).toBe('test');
    expect(restored.syntheticWrites()).toEqual(snapshot.synthetic);
    expect(restored.stateHash()).toBe(hash);
    expect(encodeSnapshot(restored.snapshot())).toEqual(encodeSnapshot(snapshot));
  });

  it('advances slot together with time and refuses to go backwards', () => {
    const fork = new Fork();
    fork.setClock({ unixTimestamp: 1000n, slot: 10n });
    fork.advance(4);
    expect(fork.now()).toBe(1004n);
    expect(fork.slot()).toBe(20n);
    expect(() => fork.advance(-1)).toThrow(RangeError);
  });
});

describe('Fork.sandbox / Fork.atomic', () => {
  it('sandbox undoes writes, executed transactions, created accounts, clock and logs', () => {
    const { fork, mint } = forkWithMint();
    const alice = fork.wallet('alice');
    const a = fork.setTokenBalance(alice.publicKey, mint, 10n);
    const before = { hash: fork.stateHash(), writes: fork.syntheticWrites().length };
    const bob = fork.wallet('bob').publicKey;

    const seen = fork.sandbox(() => {
      const b = fork.setTokenBalance(bob, mint, 0n); // creates an account
      fork.send([createTransferInstruction(a, b, alice.publicKey, 4n)], { signers: [alice] });
      fork.advance(60);
      return { a: fork.tokenBalance(a), b: fork.tokenBalance(b) };
    });

    expect(seen).toEqual({ a: 6n, b: 4n });
    expect(fork.stateHash()).toBe(before.hash);
    expect(fork.syntheticWrites()).toHaveLength(before.writes);
    expect(fork.getAccount(fork.wallet('bob').publicKey)).toBeNull();
    expect(fork.findAccounts((key) => key.equals(bob))).toEqual([]);
  });

  it('atomic keeps changes on success and undoes them on error', async () => {
    const { fork, mint } = forkWithMint();
    const owner = fork.wallet('alice').publicKey;
    fork.atomic(() => fork.setTokenBalance(owner, mint, 7n));
    const hash = fork.stateHash();
    await expect(
      fork.atomic(async () => {
        fork.setTokenBalance(owner, mint, 99n);
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(fork.stateHash()).toBe(hash);
  });

  it('nested scopes: an inner commit is still undone by the outer sandbox', () => {
    const { fork, mint } = forkWithMint();
    const owner = fork.wallet('alice').publicKey;
    const hash = fork.stateHash();
    fork.sandbox(() => {
      fork.atomic(() => fork.setTokenBalance(owner, mint, 5n));
      expect(fork.tokenBalance(fork.setTokenBalance(owner, mint, 6n))).toBe(6n);
    });
    expect(fork.stateHash()).toBe(hash);
  });
});
