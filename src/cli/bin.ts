#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { main } from './main.js';

// FUTRA_RPC_URL and friends may live in ./.env. Never commit that file.
if (existsSync('.env')) process.loadEnvFile('.env');

process.exitCode = await main(process.argv.slice(2));
