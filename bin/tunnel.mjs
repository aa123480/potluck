// Gives a server on this computer a public https address through a free Cloudflare quick tunnel. No account needed.
import { spawn } from 'node:child_process';

const INSTALL = {
  win32: 'winget install --id Cloudflare.cloudflared', darwin: 'brew install cloudflared',
}[process.platform] ?? 'see https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/';
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

async function answers(url) {
  // Asking too early makes some networks remember that the address does not exist.
  await pause(4000);
  for (let i = 0; i < 12; i++) {
    try { if ((await fetch(url, { signal: AbortSignal.timeout(4000) })).ok) return true; } catch { /* not yet */ }
    await pause(2000);
  }
  return false;
}
export function openTunnel(port, tries = 0) {
  if (!tries) {
    console.log('\nOpening a public address…');
    if (process.platform === 'darwin') spawn('caffeinate', ['-is', '-w', String(process.pid)], { stdio: 'ignore' }).on('error', () => {}); // stay awake
  }
  const child = spawn('cloudflared', ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  let log = '';
  let url;
  const stop = () => child.kill();
  process.once('exit', stop);
  child.stderr.on('data', async (d) => {
    if (url) return;
    log += d;
    url = log.match(/https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/)?.[0];
    if (!url) return;
    const ok = await answers(url);
    if (child.exitCode !== null) return;
    console.log(`\n  Public address:  ${url}\n`);
    if (!ok) console.log('  It did not answer from here yet. Try it from a phone; if that fails too, restart this command.');
    console.log('Start your team there, not on localhost, so that the invite link works for everyone.\nKeep this window open and the computer awake: the address changes every time this starts, and teams must then be started again.');
  });
  child.on('error', (e) => {
    console.error(e.code === 'ENOENT' ? `\nThis needs Cloudflare's free tunnel program. Install it, then run this again:\n  ${INSTALL}` : `\nThe tunnel could not start: ${e.message}`);
    process.exit(1);
  });
  child.on('exit', (code) => {
    process.off('exit', stop);
    if (tries >= 4) { console.error(`\nThe tunnel keeps closing. Last words:\n${log.split('\n').slice(-6).join('\n')}`); process.exit(1); }
    console.error(`\nThe tunnel closed${code ? ` (${code})` : ''}. Opening a new one; the address will change.`);
    setTimeout(() => openTunnel(port, tries + 1), 3000);
  });
}
