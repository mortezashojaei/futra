export const PUBLIC_MAINNET_RPC = 'https://api.mainnet-beta.solana.com';

/** RPC endpoint resolution: explicit option, then `FUTRA_RPC_URL`, then the public endpoint. */
export function resolveRpcUrl(explicit?: string): string {
  return explicit || process.env.FUTRA_RPC_URL || PUBLIC_MAINNET_RPC;
}

/** Hide API keys and credentials when an RPC URL has to appear in a message. */
export function redactRpcUrl(url: string): string {
  try {
    const u = new URL(url);
    for (const key of [...u.searchParams.keys()]) u.searchParams.set(key, '***');
    if (u.username || u.password) {
      u.username = '***';
      u.password = '';
    }
    return u.toString().replaceAll('%2A', '*');
  } catch {
    return '<invalid url>';
  }
}

/** Retry transient RPC failures (rate limits, 5xx, network) with exponential backoff. */
export async function withRetry<T>(operation: () => Promise<T>, { attempts = 5, baseDelayMs = 500 } = {}): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (!isTransient(error) || attempt === attempts - 1) break;
      await new Promise((resolve) => setTimeout(resolve, baseDelayMs * 2 ** attempt));
    }
  }
  throw lastError;
}

function isTransient(error: unknown): boolean {
  const text = String(error instanceof Error ? error.message : error);
  if (/\b(401|403|404)\b|unauthori[sz]ed|forbidden|invalid api key/i.test(text)) return false;
  return true;
}
