import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { createPotluck } from '../server.mjs';
import { readEvents } from '../public/potluck.mjs';
import { newKey } from '../public/seal.mjs';

export const CLI = fileURLToPath(new URL('../public/potluck.mjs', import.meta.url));
export const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' });

export async function setup(t, { encrypted = false } = {}) {
  const key = encrypted ? newKey() : '';
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'potluck-test-')));
  const options = { dataDir: join(dir, 'data') };
  let app = createPotluck(options);
  const listen = (port) => new Promise((r) => app.server.listen(port, '127.0.0.1', r));
  await listen(0);
  const { port } = app.server.address();
  const base = `http://127.0.0.1:${port}`;
  const children = []; // stopped first: one left running, by a failed test too, keeps its folder in use and the whole run alive
  t.after(async () => { for (const c of children) c.kill(); await app.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });
  const api = async (method, path, body, token, expected = 200) => {
    const res = await fetch(base + path, { method, body: body && JSON.stringify(body), headers: { Authorization: `Bearer ${token}`, Connection: 'close' } });
    const value = await res.json();
    assert.equal(res.status, expected, `${method} ${path}: ${JSON.stringify(value).slice(0, 300)}`);
    return value;
  };
  const snap = async (token) => {
    const abort = new AbortController();
    const res = await fetch(`${base}/api/events`, { headers: { Authorization: `Bearer ${token}` }, signal: abort.signal });
    for await (const e of readEvents(res.body)) { abort.abort(); return e; }
  };
  const ana = await api('POST', '/api/rooms', { name: 'Hack', memberName: 'Ana', goal: 'Ship it', encrypted });
  const ben = await api('POST', `/api/rooms/${ana.code}/join`, { memberName: 'Ben' });
  const cy = await api('POST', `/api/rooms/${ana.code}/join`, { memberName: 'Cy' });
  return { children, dir, base, key, api, snap, ana, ben, cy, restart: async () => { await app.close(); app = createPotluck(options); await listen(port); } };
}
/** One person's laptop: own checkout, own config folders. */
export function laptop(s, name) {
  const root = join(s.dir, name);
  const project = join(root, 'app');
  mkdirSync(project, { recursive: true });
  git(project, 'init', '-q', '-b', 'main');
  const env = { ...process.env, POTLUCK_HOME: join(root, 'home'), CLAUDE_CONFIG_DIR: join(root, 'claude'), CODEX_HOME: join(root, 'codex'), GEMINI_CLI_HOME: root, COPILOT_HOME: join(root, 'copilot'), POTLUCK_POLL_MS: '100' };
  const run = (...args) => new Promise((done) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd: project, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', (status) => done({ status, out }));
  });
  const join_ = async (who, ...flags) => { const r = await run('join', s.base, (await s.api('POST', '/api/pair', {}, who.token)).pair + (s.key && `.${s.key}`), ...flags); assert.equal(r.status, 0, r.out); };
  return { root, project, env, run, join: join_, children: s.children };
}
export const jsonl = (rows) => rows.map((r) => JSON.stringify(r)).join('\n');
export function claudeLog(pc) {
  const folder = join(pc.root, 'claude', 'projects', pc.project.replace(/[^A-Za-z0-9]/g, '-'));
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'a.jsonl'), jsonl([
    { type: 'user', message: { role: 'user', content: 'Build the login page' } },
    { type: 'user', isMeta: true, message: { role: 'user', content: 'HIDDEN META' } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Using sessions, not JWT, because of logout. key sk-ant-abcdefghijklmnop1234567890' }, { type: 'tool_use', name: 'Edit', input: { file_path: join(pc.project, 'login.js') } }, { type: 'tool_use', name: 'TodoWrite', input: { todos: [{ content: 'Wire the form', status: 'in_progress' }] } }] } },
    { type: 'attachment', attachment: { type: 'queued_command', commandMode: 'prompt', prompt: 'Actually, make it blue' } },
    { type: 'attachment', attachment: { type: 'queued_command', commandMode: 'task-notification', prompt: 'HIDDEN META' } },
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: 'RAW TOOL OUTPUT' }] } },
  ]) + '\n{broken');
}
