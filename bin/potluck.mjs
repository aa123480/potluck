#!/usr/bin/env node
// The `npx` entry point: `potluck serve` hosts a server, everything else is the command line tool.
import { homedir } from 'node:os';
import path from 'node:path';

if (process.argv[2] === 'serve') {
  // Not beside the code: under npx that is a cache folder which may be cleared.
  process.env.POTLUCK_DATA ??= path.join(homedir(), '.potluck', 'server-data');
  (await import('../server.mjs')).start();
} else {
  (await import('../public/potluck.mjs')).run();
}
