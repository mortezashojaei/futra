/**
 * A seeded uniform random source in [0, 1): the same seed always gives the same sequence, so
 * synthetic inputs (price paths, crowds) reproduce bit for bit. Not for anything secret.
 */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}

/** A 32-bit seed derived from text (FNV-1a), for seeding by name. */
export function seedFrom(text: string): number {
  let hash = 0x811c9dc5;
  for (const char of text) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}
