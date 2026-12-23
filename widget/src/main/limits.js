'use strict';

// Your plan's real usage limits: the same percentages Claude shows under Settings → Usage
// (and `/usage` in Claude Code). They're asked from Anthropic with the login that
// `claude auth login` saved on this computer. The widget only reads that login and only sends
// it to api.anthropic.com.
//
// The login expires every few hours, and only Claude Code renews it. If you mostly use the
// Claude app, nothing runs Claude Code, so when the login expires the widget runs one tiny
// `claude -p` (Haiku, no tools, not saved as a session) to let Claude Code renew it. That
// happens at most once every 30 minutes.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, execFileSync, spawn } = require('child_process');
const { net } = require('electron');

const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
const EVERY_MS = 60e3;
const BACKOFF_MS = 5 * 60e3;
const RENEW_EVERY_MS = 30 * 60e3;

function findClaudeCli() {
  try {
    const out = execFileSync(process.platform === 'win32' ? 'where' : 'which', ['claude'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 4000,
    });
    const lines = out.split('\n').map((l) => l.trim()).filter(Boolean);
    const hit = lines.find((l) => /\.exe$/i.test(l)) || lines.find((l) => /\.(cmd|bat)$/i.test(l)) || lines[0];
    if (hit) return hit;
  } catch {
    /* not on PATH */
  }
  const home = os.homedir();
  const candidates =
    process.platform === 'win32'
      ? [path.join(home, '.local', 'bin', 'claude.exe'), path.join(process.env.APPDATA || '', 'npm', 'claude.cmd')]
      : // apps opened from Finder/Dock don't get your shell's PATH, so check the usual spots
        [
          path.join(home, '.local', 'bin', 'claude'),
          path.join(home, '.claude', 'local', 'claude'),
          '/opt/homebrew/bin/claude',
          '/usr/local/bin/claude',
          path.join(home, '.npm-global', 'bin', 'claude'),
          path.join(home, '.bun', 'bin', 'claude'),
        ];
  return candidates.find((p) => p && fs.existsSync(p)) || null;
}

/** Runs a tiny `claude -p` so Claude Code renews its login. Resolves when it finishes. */
function renewLogin(workDir) {
  return new Promise((resolve) => {
    const cli = findClaudeCli();
    if (!cli) return resolve(false);
    fs.mkdirSync(workDir, { recursive: true });
    const args = ['-p', 'Reply with: ok', '--model', 'haiku', '--tools', '', '--strict-mcp-config', '--no-session-persistence'];
    const opts = { cwd: workDir, windowsHide: true, stdio: 'ignore' };
    const child = /\.(cmd|bat)$/i.test(cli)
      ? spawn(`"${cli}" ${args.map((a) => (a === '' ? '""' : /\s/.test(a) ? `"${a}"` : a)).join(' ')}`, { ...opts, shell: true })
      : spawn(cli, args, opts);
    const timer = setTimeout(() => child.kill(), 90e3);
    child.on('error', () => resolve(false));
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve(code === 0);
    });
  });
}

function readFileLogin(claudeDir) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(claudeDir, '.credentials.json'), 'utf8'));
    return j.claudeAiOauth || null;
  } catch {
    return null;
  }
}

// macOS keeps Claude Code's login in the Keychain. The first read shows a Keychain prompt.
function readKeychainLogin() {
  return new Promise((resolve) => {
    execFile(
      '/usr/bin/security',
      ['find-generic-password', '-s', 'Claude Code-credentials', '-w'],
      { timeout: 10e3 },
      (err, out) => {
        if (err) return resolve(null);
        try {
          resolve(JSON.parse(out.trim()).claudeAiOauth || null);
        } catch {
          resolve(null);
        }
      },
    );
  });
}

async function readLogin(claudeDir) {
  const file = readFileLogin(claudeDir);
  if (file || process.platform !== 'darwin') return file;
  return readKeychainLogin();
}

/** One limit as { pct 0–100, resetsAt ms } or null. */
function limit(x) {
  if (!x || typeof x.utilization !== 'number') return null;
  const t = x.resets_at ? Date.parse(x.resets_at) : NaN;
  return { pct: Math.max(0, x.utilization), resetsAt: Number.isFinite(t) ? t : null };
}

class Limits {
  constructor({ getClaudeDir, onChange, workDir }) {
    this.getClaudeDir = getClaudeDir;
    this.onChange = onChange;
    this.workDir = workDir;
    this.lastRenew = 0;
    this.state = { status: 'loading' };
    this.timer = null;
    this.busy = false;
  }

  start() {
    this.stop();
    const loop = async () => {
      const wait = await this.refresh();
      this.timer = setTimeout(loop, wait);
    };
    loop();
  }

  stop() {
    clearTimeout(this.timer);
    this.timer = null;
  }

  disable() {
    this.stop();
    this._set({ status: 'off' });
  }

  _set(state) {
    this.state = state;
    this.onChange(state);
  }

  /** Fetches once; returns how long to wait before the next try. */
  async refresh() {
    if (this.busy) return EVERY_MS;
    this.busy = true;
    try {
      const login = await readLogin(this.getClaudeDir() || path.join(os.homedir(), '.claude'));
      if (!login || !login.accessToken) {
        this._set({ status: 'signed-out' });
        return EVERY_MS;
      }
      // Expired: let Claude Code renew it, then try again right away.
      if (login.expiresAt && login.expiresAt < Date.now()) return this._expired();
      const res = await net.fetch(USAGE_URL, {
        headers: {
          Authorization: `Bearer ${login.accessToken}`,
          'anthropic-beta': 'oauth-2025-04-20',
          'Content-Type': 'application/json',
          'User-Agent': 'potluck-widget',
        },
      });
      if (res.status === 401 || res.status === 403) return this._expired();
      if (!res.ok) {
        this._set({ ...this.state, status: this.state.fiveHour ? 'ok' : 'error', stale: true });
        return res.status === 429 ? BACKOFF_MS : EVERY_MS;
      }
      const j = await res.json();
      this._set({
        status: 'ok',
        plan: login.subscriptionType || '',
        fiveHour: limit(j.five_hour),
        week: limit(j.seven_day),
        weekOpus: limit(j.seven_day_opus),
        weekSonnet: limit(j.seven_day_sonnet),
        fetchedAt: Date.now(),
      });
      return EVERY_MS;
    } catch (e) {
      console.warn('Usage limits fetch failed:', e.message);
      this._set({ ...this.state, status: this.state.fiveHour ? 'ok' : 'error', stale: true });
      return EVERY_MS;
    } finally {
      this.busy = false;
    }
  }

  async _expired() {
    if (Date.now() - this.lastRenew > RENEW_EVERY_MS) {
      this.lastRenew = Date.now();
      this._set({ ...this.state, status: this.state.fiveHour ? 'ok' : 'loading', stale: true });
      if (await renewLogin(this.workDir)) return 1000;
    }
    this._set({ ...this.state, status: 'expired' });
    return EVERY_MS;
  }
}

module.exports = { Limits, renewLogin };
