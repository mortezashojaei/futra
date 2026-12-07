import { defineConfig } from 'vitest/config';
import { existsSync } from 'node:fs';

if (existsSync('.env')) process.loadEnvFile('.env');
export default defineConfig({ test: { testTimeout: 120_000, hookTimeout: 180_000, include: ['test/**/*.test.ts'] } });
