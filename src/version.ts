import { createRequire } from 'node:module';

/** The installed package version, read from package.json so it can never drift. */
export const VERSION: string = (createRequire(import.meta.url)('../package.json') as { version: string }).version;
