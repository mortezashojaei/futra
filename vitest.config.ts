import { existsSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

// Integration tests read FUTRA_RPC_URL from .env on their first (network) run. Never commit .env.
if (existsSync('.env')) process.loadEnvFile('.env');

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    testTimeout: 120_000,
    hookTimeout: 600_000,
  },
});
