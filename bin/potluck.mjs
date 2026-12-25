#!/usr/bin/env node
// The `npx` entry point: `potluck serve` hosts a server, everything else is the command line tool.
import { homedir } from 'node:os';
import path from 'node:path';

if (process.argv[2] === 'serve') {
  // Not beside the code: under npx that is a cache folder which may be cleared.
  process.env.POTLUCK_DATA ??= path.join(homedir(), '.potluck', 'server-data');
  const { start } = await import('../server.mjs');
  if (process.argv.includes('--public')) {
    // Everyone comes through the tunnel, so listen only to it, and believe the visitor address it reports.
    Object.assign(process.env, { HOST: '127.0.0.1', TRUST_PROXY: '1' });
    const { openTunnel } = await import('./tunnel.mjs');
    start(openTunnel);
  } else start();
} else {
  (await import('../public/potluck.mjs')).run();
}
