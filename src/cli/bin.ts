#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { main } from './main.js';
import { exitQuietlyOnEpipe } from './output.js';

// FUTRA_RPC_URL and friends may live in ./.env. Never commit that file.
if (existsSync('.env')) process.loadEnvFile('.env');

exitQuietlyOnEpipe(process.stdout);

process.exitCode = await main(process.argv.slice(2));
